import {
    BadRequestException,
    ForbiddenException,
    Injectable,
    NotFoundException,
    ServiceUnavailableException,
} from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";
import { DailyPoolService } from "../daily/daily-pool.service";
import { DailyService } from "../daily/daily.service";
import { DailyStatus } from "../daily/daily.constants";
import { lifecycleViewOf } from "../duel/duel-lifecycle";
import { DuelStore } from "../duel/duel-store";
import {
    createMatch,
    currentRound,
    DAILY_DUEL_ROUNDS,
    DAILY_DUEL_TIME_MS,
    newPlayer,
    play,
    solvedBy,
    tick,
} from "./daily-duel-rules";
import type {
    DailyDuelGame,
    DailyDuelMatch,
    DailyDuelMode,
    DailyDuelPlayer,
} from "./daily-duel-rules";
import type {
    DailyDuelDto,
    DailyDuelGuessRequestDto,
    DailyDuelHistoryItemDto,
} from "./dto/daily-duel.dto";
import { DailyDuel } from "./entity/daily-duel.entity";

@Injectable()
export class DailyDuelService extends DuelStore<
    DailyDuelPlayer,
    DailyDuelMatch,
    DailyDuelDto,
    DailyDuel
> {
    protected readonly entity = DailyDuel;

    constructor(
        dataSource: DataSource,
        private readonly pool: DailyPoolService,
        private readonly dailyService: DailyService,
    ) {
        super(dataSource);
    }

    async create(userId: string, mode: DailyDuelMode): Promise<DailyDuelDto> {
        const games = await this.drawGames(mode);
        return this.open(userId, (now) =>
            createMatch(userId, mode, games, now),
        );
    }

    async history(userId: string): Promise<DailyDuelHistoryItemDto[]> {
        const duels = await this.ended(userId);
        return duels.map((entry) => ({
            id: entry.id,
            mode: entry.row.mode,
            opponentId: entry.opponentId,
            winnerId: entry.winnerId,
            reason: entry.reason as DailyDuelHistoryItemDto["reason"],
            solved: entry.score,
            opponentSolved: entry.opponentScore,
            finishedAt: entry.finishedAt.toISOString(),
        }));
    }

    /** A guess, a skip or a hint on the game the player is on. */
    async guess(
        id: string,
        userId: string,
        dto: DailyDuelGuessRequestDto,
    ): Promise<DailyDuelDto> {
        // Evaluating reads games, so it happens before the row is locked.
        const duel = await this.dataSource
            .getRepository(DailyDuel)
            .findOneBy({ id });
        if (!duel) throw new NotFoundException("Duel not found");
        const { match } = duel;
        const player = match.players.find((item) => item.userId === userId);
        if (!player) throw new ForbiddenException("not-a-player");
        // Nobody may learn anything about a game before the match starts.
        if (match.startsAt === null || Date.now() < match.startsAt)
            throw new BadRequestException("not-started");
        const seen = currentRound(match, player);
        if (!seen || seen.index !== dto.round)
            throw new BadRequestException("stale");

        const { guesses, evaluation } = seen.round;
        if (dto.hint && !evaluation.hintAvailable)
            throw new BadRequestException("no-hint");
        const next = dto.hint
            ? { guesses, hintAt: guesses.length }
            : {
                  guesses: [...guesses, dto.gameId ?? null],
                  hintAt: seen.round.hintAt,
              };
        const { gameId, meta } = match.games[seen.index];
        const evaluated = await this.dailyService.evaluate(
            { mode: match.mode, gameId, meta },
            next.guesses,
            next.hintAt,
        );
        return this.change(id, userId, (current, now) =>
            play(
                current,
                userId,
                seen,
                { ...next, evaluation: evaluated },
                now,
            ),
        );
    }

    @Cron("25 4 * * *")
    async removeOld(now = Date.now()) {
        return super.removeOld(now);
    }

    protected tick(
        match: DailyDuelMatch,
        viewerId: string | null,
        now: number,
    ) {
        tick(match, viewerId, now);
    }

    protected timeLimit(match: DailyDuelMatch) {
        return DAILY_DUEL_TIME_MS[match.mode];
    }

    protected scoreOf(player: DailyDuelPlayer) {
        return solvedBy(player);
    }

    protected extraRowColumns(match: DailyDuelMatch): Partial<DailyDuel> {
        return { mode: match.mode };
    }

    protected extraHistorySelect(): (keyof DailyDuel)[] {
        return ["mode"];
    }

    protected newPlayer(_match: DailyDuelMatch, userId: string, now: number) {
        return newPlayer(userId, now);
    }

    protected view(
        id: string,
        match: DailyDuelMatch,
        userId: string,
        now: number,
    ): DailyDuelDto {
        const lifecycle = lifecycleViewOf(
            match,
            userId,
            now,
            DAILY_DUEL_TIME_MS[match.mode],
        );
        const opponent = match.players.find((item) => item.userId !== userId);
        return {
            id,
            mode: match.mode,
            ...lifecycle,
            opponent: lifecycle.opponent && {
                ...lifecycle.opponent,
                results: opponent!.rounds
                    .map((round) => round.evaluation.status)
                    .filter((status) => status !== DailyStatus.IN_PROGRESS),
            },
            total: match.games.length,
            rounds: this.roundsOf(id, match, userId, now),
        };
    }

    private roundsOf(
        id: string,
        match: DailyDuelMatch,
        userId: string,
        now: number,
    ) {
        const player = match.players.find((item) => item.userId === userId);
        if (!player || match.startsAt === null || now < match.startsAt)
            return [];
        const over = match.status === "finished";
        const current = currentRound(match, player);
        const count = over
            ? match.games.length
            : current
              ? current.index + 1
              : match.games.length;
        return match.games.slice(0, count).map((game, index) => {
            const round = player.rounds[index];
            const state = this.dailyService.buildPlayState(
                { mode: match.mode, gameId: game.gameId, meta: game.meta },
                round?.evaluation ?? game.opening,
                round?.hintAt ?? null,
                { p: `${id}.${index}`, s: "d" },
            );
            // Once the match is over, every answer is told.
            return over ? { ...state, answer: game.answer } : state;
        });
    }

    private async drawGames(mode: DailyDuelMode): Promise<DailyDuelGame[]> {
        const picked = await this.pool.pickPracticeSet(
            mode,
            DAILY_DUEL_ROUNDS[mode],
        );
        if (!picked)
            throw new ServiceUnavailableException("No games available");
        return Promise.all(
            picked.map(async ({ gameId, meta }) => {
                const source = { mode, gameId, meta };
                const [opening, solved] = await Promise.all([
                    this.dailyService.evaluate(source, [], null),
                    // Solving it is how the evaluator describes the answer.
                    this.dailyService.evaluate(source, [gameId], null),
                ]);
                return { gameId, meta, opening, answer: solved.answer! };
            }),
        );
    }
}
