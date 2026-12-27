import {
    BadRequestException,
    ConflictException,
    Injectable,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import {
    addDays,
    dailyNextResetAt,
    dailyToday,
} from "../daily/daily.constants";
import cards from "./cards.json";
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
    cards.prompts.flatMap((p) => p.answers).map((card) => [card.id, card]),
);
const answer = (id: number): DailyCardDto => answers.get(id) as DailyCardDto;
// Picked field by field so the prompt never carries the whole answer list to the client.
const prompt = (date: string): DailyCardDto => {
    const { id, en, pt, gameId } = roundOf(date) as DailyCardDto;
    return { id, en, pt, gameId };
};
const handOf = (date: string, userId: string) =>
    dealHand(
        date,
        userId,
        roundOf(date).answers.map((card) => card.id),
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
    ) {}

    async findToday(userId?: string): Promise<DailyCardsResponseDto> {
        const date = dailyToday();
        const played = userId
            ? await this.playRepository.findOneBy({ date, userId })
            : null;
        return {
            date,
            nextResetAt: dailyNextResetAt(date),
            prompt: prompt(date),
            hand: userId ? handOf(date, userId).map(answer) : [],
            playedCard: played ? answer(played.cardId) : null,
            yesterday: await this.findRound(addDays(date, -1), userId),
        };
    }

    async play(userId: string, cardId: number) {
        const date = dailyToday();
        if (!handOf(date, userId).includes(cardId)) {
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
        const [plays, votes] = await Promise.all([
            this.playRepository.findBy({ date }),
            this.voteRepository.findBy({ date, userId }),
        ]);
        const own = plays.find((play) => play.userId === userId)?.cardId;
        const open = new Set(plays.map((play) => play.cardId));
        open.delete(own as number);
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

    private async findRound(
        date: string,
        userId?: string,
    ): Promise<DailyCardsYesterdayDto> {
        const plays = await this.playRepository.find({
            where: { date },
            order: { createdAt: "ASC" },
        });
        const mine = userId
            ? plays.find((play) => play.userId === userId)
            : undefined;
        const votes = userId
            ? await this.voteRepository.findBy({ date, userId })
            : [];
        const votesLeft = userId
            ? Math.max(0, DAILY_CARDS_MAX_VOTES - votes.length)
            : 0;
        const pair = votesLeft
            ? nextPair(
                  [...new Set(plays.map((play) => play.cardId))].filter(
                      (id) => id !== mine?.cardId,
                  ),
                  new Set(votes.map((v) => pairKey(v.lowCardId, v.highCardId))),
              )
            : null;
        return {
            prompt: prompt(date),
            playedCard: mine ? answer(mine.cardId) : null,
            pair: pair && pair.map(answer),
            votesLeft,
            results: pair ? null : await this.standings(date, plays),
        };
    }

    private async standings(
        date: string,
        plays: DailyCardPlay[],
    ): Promise<DailyCardResultDto[]> {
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
            if (result.userIds.length < CREDITED_PLAYERS) {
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
        return [...results.values()]
            .sort((a, b) => score(b) - score(a) || b.players - a.players)
            .slice(0, RESULTS_LIMIT);
    }
}
