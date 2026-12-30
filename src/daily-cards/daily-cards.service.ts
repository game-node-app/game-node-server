import {
    BadRequestException,
    ConflictException,
    Injectable,
} from "@nestjs/common";
import { minutes } from "@nestjs/throttler";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AuthService } from "../auth/auth.service";
import { Cacheable } from "../utils/cacheable";
import {
    addDays,
    dailyNextResetAt,
    dailyToday,
} from "../daily/daily.constants";
import cards from "./cards.json";
import retired from "./retired-cards.json";
import {
    DAILY_CARDS_MAX_VOTES,
    dealHand,
    nextPair,
    pairKey,
    roundOf,
} from "./daily-cards";
import { DailyCardPlay } from "./entity/daily-card-play.entity";
import { DailyCardVote } from "./entity/daily-card-vote.entity";
import type {
    DailyCardDto,
    DailyCardResultDto,
    DailyCardsResponseDto,
    DailyCardsYesterdayDto,
} from "./dto/daily-cards.dto";

const RESULTS_LIMIT = 10;
const CREDITED_PLAYERS = 3;

const answers = new Map(
    [...retired.prompts, ...cards.prompts]
        .flatMap((p) => p.answers)
        .map((card) => [card.id, card]),
);
const answer = (id: number): DailyCardDto => answers.get(id) as DailyCardDto;
// Picked field by field so the prompt never carries the whole answer list to the client.
const promptOf = (round: ReturnType<typeof roundOf>): DailyCardDto => {
    const { id, en, pt, gameId } = round as DailyCardDto;
    return { id, en, pt, gameId };
};
const handOf = (
    date: string,
    userId: string,
    round: ReturnType<typeof roundOf>,
) =>
    dealHand(
        date,
        userId,
        round.answers.map((card) => card.id),
    );

const isDuplicate = (error: unknown) =>
    (error as { driverError?: { code?: string } }).driverError?.code ===
    "ER_DUP_ENTRY";

@Injectable()
export class DailyCardsService {
    constructor(
        @InjectRepository(DailyCardPlay)
        private readonly playRepository: Repository<DailyCardPlay>,
        @InjectRepository(DailyCardVote)
        private readonly voteRepository: Repository<DailyCardVote>,
        private readonly authService: AuthService,
    ) {}

    async findToday(userId?: string): Promise<DailyCardsResponseDto> {
        const date = dailyToday();
        const played = userId
            ? await this.playRepository.findOneBy({ date, userId })
            : null;
        const round = await this.openRound(date, played);
        return {
            date,
            nextResetAt: dailyNextResetAt(date),
            prompt: promptOf(round),
            hand: userId ? handOf(date, userId, round).map(answer) : [],
            playedCard: played ? answer(played.cardId) : null,
            yesterday: await this.findRound(addDays(date, -1), userId),
        };
    }

    async play(userId: string, cardId: number) {
        const date = dailyToday();
        const round = await this.openRound(date);
        if (!handOf(date, userId, round).includes(cardId)) {
            throw new BadRequestException("This card is not in your hand");
        }
        try {
            await this.playRepository.insert({ date, userId, cardId });
        } catch (error) {
            if (!isDuplicate(error)) throw error;
            throw new ConflictException("You already played today");
        }
        return this.findToday(userId);
    }

    /** Judges one duel of yesterday's round. */
    async vote(userId: string, winnerId: number, loserId: number) {
        const date = addDays(dailyToday(), -1);
        const [round, mine, votes] = await Promise.all([
            this.roundSummary(date),
            this.playRepository.findOneBy({ date, userId }),
            this.voteRepository.findBy({ date, userId }),
        ]);
        const open = new Set(round.cardIds);
        open.delete(mine?.cardId as number);
        if (winnerId === loserId || !open.has(winnerId) || !open.has(loserId)) {
            throw new BadRequestException("These cards cannot be judged");
        }
        // shortcut: concurrent requests can exceed the limit by a few votes; lock per voter if this gets ranked.
        if (votes.length >= DAILY_CARDS_MAX_VOTES) {
            throw new ConflictException("No votes left for this round");
        }
        try {
            await this.voteRepository.insert({
                date,
                userId,
                lowCardId: Math.min(winnerId, loserId),
                highCardId: Math.max(winnerId, loserId),
                winnerCardId: winnerId,
            });
        } catch (error) {
            if (!isDuplicate(error)) throw error;
            throw new ConflictException("You already judged this duel");
        }
        return this.findToday(userId);
    }

    /** Today's round, set by the viewer's own card or else by the first card played. */
    private async openRound(date: string, played?: DailyCardPlay | null) {
        const first =
            played ??
            (await this.playRepository.findOne({
                where: { date },
                order: { createdAt: "ASC" },
            }));
        return roundOf(date, first?.cardId);
    }

    private async findRound(
        date: string,
        userId?: string,
    ): Promise<DailyCardsYesterdayDto> {
        const [round, mine, votes] = await Promise.all([
            this.roundSummary(date),
            userId ? this.playRepository.findOneBy({ date, userId }) : null,
            userId ? this.voteRepository.findBy({ date, userId }) : [],
        ]);
        const votesLeft = userId
            ? Math.max(0, DAILY_CARDS_MAX_VOTES - votes.length)
            : 0;
        const pair = votesLeft
            ? nextPair(
                  round.cardIds.filter((id) => id !== mine?.cardId),
                  new Set(votes.map((v) => pairKey(v.lowCardId, v.highCardId))),
              )
            : null;
        return {
            // The cards come in the order they were played.
            prompt: promptOf(roundOf(date, round.cardIds[0])),
            playedCard: mine ? answer(mine.cardId) : null,
            pair: pair && pair.map(answer),
            votesLeft,
            results: pair ? null : round.standings,
        };
    }

    /**
     * The part of a closed round every viewer shares. Cached: it reads all of the round's
     * plays and votes, and the public home and feed ask for it on each visit.
     */
    @Cacheable(DailyCardsService.name, minutes(1))
    private async roundSummary(
        date: string,
    ): Promise<{ cardIds: number[]; standings: DailyCardResultDto[] }> {
        const [plays, locked] = await Promise.all([
            this.playRepository.find({
                where: { date },
                order: { createdAt: "ASC" },
            }),
            this.authService.getLockedUserIds(),
        ]);
        const lockedIds = new Set(locked);
        const results = new Map<number, DailyCardResultDto>();
        for (const { cardId, userId } of plays) {
            const result = results.get(cardId) ?? {
                card: answer(cardId),
                players: 0,
                wins: 0,
                duels: 0,
                userIds: [],
            };
            result.players++;
            if (
                result.userIds.length < CREDITED_PLAYERS &&
                !lockedIds.has(userId)
            ) {
                result.userIds.push(userId);
            }
            results.set(cardId, result);
        }
        // shortcut: counts every vote of the round in memory; aggregate in SQL once a round has thousands.
        for (const vote of await this.voteRepository.findBy({ date })) {
            for (const id of [vote.lowCardId, vote.highCardId]) {
                const result = results.get(id);
                if (!result) continue;
                result.duels++;
                if (id === vote.winnerCardId) result.wins++;
            }
        }
        // Smoothed win rate, so one lucky duel does not beat a card that won most of many.
        const score = (r: DailyCardResultDto) => (r.wins + 1) / (r.duels + 2);
        return {
            cardIds: [...results.keys()],
            standings: [...results.values()]
                .sort((a, b) => score(b) - score(a) || b.players - a.players)
                .slice(0, RESULTS_LIMIT),
        };
    }
}
