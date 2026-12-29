import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
    ServiceUnavailableException,
} from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { randomUUID } from "node:crypto";
import { DataSource, In, LessThan } from "typeorm";
import type { EntityManager } from "typeorm";
import { DailyPoolService } from "../daily/daily-pool.service";
import { wordSearchLetters } from "../daily/daily-word-search";
import { GameCover } from "../game/game-repository/entities/game-cover.entity";
import { igdbImageUrl } from "../guild/guild.constants";
import { buildDuelBoard, DUEL_DEFAULT_SIZE } from "./duel-board";
import type { DuelOptions } from "./duel-board";
import {
    createMatch,
    discard,
    DuelError,
    join,
    leave,
    ready,
    select,
    tick,
    timeLimitOf,
    usePower,
    viewOf,
} from "./duel-rules";
import type { DuelCard, DuelMatch } from "./duel-rules";
import type {
    WordSearchDuelDto,
    WordSearchDuelHistoryItemDto,
} from "./dto/word-search-duel.dto";
import { WordSearchDuel } from "./entity/word-search-duel.entity";

/** How many matches the history goes back. */
const HISTORY_SIZE = 30;

/** How long an invite that never became a match is kept. */
const UNPLAYED_RETENTION_MS = 24 * 60 * 60 * 1000;
/** How long a match stays in the history. */
const RETENTION_MS = 90 * UNPLAYED_RETENTION_MS;
const CLEANUP_BATCH = 500;
const DEADLOCK_RETRIES = 3;

const isDeadlock = (error: any) =>
    error?.code === "ER_LOCK_DEADLOCK" ||
    error?.errno === 1213 ||
    !!error?.message?.includes("Deadlock");

const toHttp = (error: unknown) => {
    if (!(error instanceof DuelError)) return error;
    if (error.code === "not-a-player")
        return new ForbiddenException(error.code);
    if (error.code === "full" || error.code === "closed")
        return new ConflictException(error.code);
    return new BadRequestException(error.code);
};

@Injectable()
export class WordSearchDuelService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly pool: DailyPoolService,
    ) {}

    /** Opens an invite; the player's earlier unanswered one is withdrawn. */
    async create(
        userId: string,
        options: DuelOptions = {},
    ): Promise<WordSearchDuelDto> {
        const board = await this.drawBoard(options);
        return this.transaction(async (manager) => {
            await this.lockProfile(manager, userId);
            await this.leaveOpenDuels(manager, userId);
            const now = Date.now();
            const { theme, ...grid } = board;
            const match = createMatch(
                userId,
                grid,
                theme,
                now,
                Math.random,
                options.difficulty,
            );
            const id = randomUUID();
            await manager.getRepository(WordSearchDuel).insert({
                id,
                hostId: userId,
                guestId: null,
                status: match.status,
                match: match as never,
            });
            return { id, ...viewOf(match, userId, now) };
        });
    }

    /** The player's ended matches, newest first. Nothing is written. */
    async history(userId: string): Promise<WordSearchDuelHistoryItemDto[]> {
        // A match nobody read after its clock ran out is still "active".
        const status = In(["finished", "active"]);
        const duels = await this.dataSource.getRepository(WordSearchDuel).find({
            where: [
                { hostId: userId, status },
                { guestId: userId, status },
            ],
            order: { createdAt: "DESC" },
            take: HISTORY_SIZE,
        });
        const now = Date.now();
        return duels.flatMap(({ id, match }) => {
            tick(match, null, now, Math.random);
            const you = match.players.find((p) => p.userId === userId);
            const opponent = match.players.find((p) => p.userId !== userId);
            if (match.status !== "finished" || !you || !opponent) return [];
            const finishedAt = Math.min(
                match.finishedAt!,
                match.startsAt! + timeLimitOf(match),
            );
            return [
                {
                    id,
                    opponentId: opponent.userId,
                    winnerId: match.winnerId,
                    reason: match.reason!,
                    found: you.found.length,
                    opponentFound: opponent.found.length,
                    theme: match.theme,
                    finishedAt: new Date(finishedAt).toISOString(),
                },
            ];
        });
    }

    /** Reading is also what keeps a player present, so clients poll it. */
    async find(id: string, userId: string) {
        return this.change(id, userId, () => {});
    }

    async join(id: string, userId: string) {
        return this.transaction(async (manager) => {
            await this.lockProfile(manager, userId);
            await this.leaveOpenDuels(manager, userId, id);
            const result = await this.apply(manager, id, userId, (match, now) =>
                join(match, userId, now),
            );
            // Rolling back keeps the player's own invite when the join fails.
            if ("error" in result) throw result.error;
            return result.view;
        });
    }

    async ready(id: string, userId: string) {
        return this.change(id, userId, (match, now) =>
            ready(match, userId, now),
        );
    }

    async leave(id: string, userId: string) {
        return this.change(id, userId, (match, now) =>
            leave(match, userId, now),
        );
    }

    async select(id: string, userId: string, path: number[]) {
        return this.change(id, userId, (match, now) =>
            select(match, userId, path, now),
        );
    }

    async usePower(id: string, userId: string, card: DuelCard) {
        return this.change(id, userId, (match, now) =>
            usePower(match, userId, card, now, Math.random),
        );
    }

    async discard(id: string, userId: string, card: DuelCard) {
        return this.change(id, userId, (match) => discard(match, userId, card));
    }

    private async change(
        id: string,
        userId: string,
        action: (match: DuelMatch, now: number) => unknown,
    ) {
        const result = await this.transaction((manager) =>
            this.apply(manager, id, userId, action),
        );
        // Thrown after the commit: what the clock decided must stay.
        if ("error" in result) throw result.error;
        return result.view;
    }

    /** Runs again when MySQL picks this transaction as a deadlock victim. */
    private async transaction<T>(
        work: (manager: EntityManager) => Promise<T>,
    ): Promise<T> {
        for (let retries = 0; ; retries++) {
            try {
                return await this.dataSource.transaction(work);
            } catch (error) {
                if (!isDeadlock(error) || retries >= DEADLOCK_RETRIES)
                    throw error;
                await new Promise((resolve) =>
                    setTimeout(resolve, 20 * (retries + 1)),
                );
            }
        }
    }

    /**
     * Runs `action` on the locked row, so both players' moves happen in order.
     * A refused action still saves what `tick` changed.
     */
    private async apply(
        manager: EntityManager,
        id: string,
        userId: string,
        action: (match: DuelMatch, now: number) => unknown,
    ): Promise<{ view: WordSearchDuelDto } | { error: unknown }> {
        const repository = manager.getRepository(WordSearchDuel);
        const duel = await repository.findOne({
            where: { id },
            lock: { mode: "pessimistic_write" },
        });
        if (!duel) throw new NotFoundException("Duel not found");
        let { match } = duel;
        const before = JSON.stringify(match);
        const now = Date.now();
        let failure: { error: unknown } | undefined;
        tick(match, userId, now, Math.random);
        const ticked = structuredClone(match);
        try {
            action(match, now);
        } catch (error) {
            failure = { error: toHttp(error) };
            match = ticked;
        }
        if (JSON.stringify(match) !== before) {
            duel.match = match;
            duel.status = match.status;
            duel.guestId = match.players[1]?.userId ?? null;
            await repository.save(duel);
        }
        return failure ?? { view: { id, ...viewOf(match, userId, now) } };
    }

    private async lockProfile(manager: EntityManager, userId: string) {
        await manager.query(
            "SELECT userId FROM profile WHERE userId = ? FOR UPDATE",
            [userId],
        );
    }

    /**
     * A player has one invite or match at a time: an invite gives way, a match
     * doesn't. `keepId` is the duel about to be joined, locked here too so that
     * every transaction takes its rows in the same order.
     */
    private async leaveOpenDuels(
        manager: EntityManager,
        userId: string,
        keepId?: string,
    ) {
        const repository = manager.getRepository(WordSearchDuel);
        const status = In(["waiting", "active"]);
        // No lock on the search: locking the index gaps deadlocks concurrent
        // inserts, and the profile lock already stops this player's own.
        const open = await repository.find({
            where: [
                { hostId: userId, status },
                { guestId: userId, status },
            ],
            select: { id: true },
        });
        const ids = new Set(open.map((duel) => duel.id));
        if (keepId) ids.add(keepId);
        for (const id of [...ids].sort()) {
            const duel = await repository.findOne({
                where: { id },
                lock: { mode: "pessimistic_write" },
            });
            if (!duel || id === keepId) continue;
            if (duel.status !== "waiting" && duel.status !== "active") continue;
            const { match } = duel;
            const now = Date.now();
            // No viewer: only the clock applies to a match left behind.
            tick(match, null, now, Math.random);
            if (match.status === "active")
                throw new ConflictException("in-another-duel");
            if (match.status === "waiting") leave(match, userId, now);
            duel.status = match.status;
            await repository.save(duel);
        }
    }

    /** Drops invites nobody played, and matches past the history window. */
    @Cron("20 4 * * *")
    async removeOld(now = Date.now()) {
        const repository = this.dataSource.getRepository(WordSearchDuel);
        const unplayed = LessThan(new Date(now - UNPLAYED_RETENTION_MS));
        const where = [
            { status: In(["waiting", "cancelled"]), createdAt: unplayed },
            { createdAt: LessThan(new Date(now - RETENTION_MS)) },
        ];
        // By primary key and in batches, so live matches are never locked.
        for (;;) {
            const old = await repository.find({
                where,
                select: { id: true },
                take: CLEANUP_BATCH,
            });
            if (old.length) await repository.delete(old.map((duel) => duel.id));
            if (old.length < CLEANUP_BATCH) return;
        }
    }

    private async drawBoard(options: DuelOptions) {
        const size = options.size ?? DUEL_DEFAULT_SIZE;
        const titles = (await this.pool.wordSearchCandidates()).flatMap(
            (game) => {
                const letters = wordSearchLetters(game.name, size);
                return letters ? [{ ...game, letters }] : [];
            },
        );
        // One entry per title: a genre join repeats games.
        const board = buildDuelBoard(titles, Math.random, options);
        if (!board) throw new ServiceUnavailableException("No board available");
        const ids = board.words.map((word) => word.gameId!);
        const covers = await this.dataSource.getRepository(GameCover).find({
            where: { game: { id: In(ids) } },
            relations: { game: true },
            select: { id: true, url: true, game: { id: true } },
        });
        return {
            ...board,
            words: board.words.map((word, index) => ({
                ...word,
                coverUrl:
                    igdbImageUrl(
                        covers.find(
                            (cover) => Number(cover.game.id) === ids[index],
                        )?.url,
                        "t_cover_big",
                    ) ?? undefined,
            })),
        };
    }
}
