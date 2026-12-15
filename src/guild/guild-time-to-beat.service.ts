import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import type { IGDBTimeToBeatPlaytime } from "../sync/igdb/igdb.types";
import { IgdbPlaytimeSyncService } from "../sync/igdb/playtime/igdb-playtime-sync.service";
import { GameTimeToBeat } from "./entities/game-time-to-beat.entity";
import { DAY_MS } from "./guild.constants";
import { Game } from "../game/game-repository/entities/game.entity";

/** Days a cached positive IGDB time-to-beat row stays fresh. */
export const GUILD_TTB_TTL_DAYS = 7;

/** Days a cached "IGDB has no TTB" row stays fresh. */
export const GUILD_TTB_NEGATIVE_TTL_DAYS = 1;

/** Most uncached or stale game IDs fetched from IGDB per call (design 4). */
export const GUILD_TTB_MAX_BATCH = 40;

/** Max game IDs coalesced into one background IGDB `/v4/game_time_to_beats` batch. */
export const TTB_WARM_BATCH_SIZE = 500;

// shortcut: per-process warm queue drops overflow above 5,000 IDs and returns 404 on first-ever uncached read until the 2s batch fills; upgrade to a scheduled IGDB game_time_to_beats catalog sync if first-visit TTB hits on uncached games are required.
export const TTB_WARM_MAX_QUEUE = 5_000;

/** Coalescing window before flushing background TTB refreshes to IGDB. */
export const TTB_WARM_FLUSH_DELAY_MS = 2_000;

/** A row with no TTB seconds means IGDB had no time-to-beat for the game. */
export function isNegativeTtbRow(
    row: Pick<
        GameTimeToBeat,
        "hastilySeconds" | "normallySeconds" | "completelySeconds"
    >,
): boolean {
    return (
        row.hastilySeconds == null &&
        row.normallySeconds == null &&
        row.completelySeconds == null
    );
}

/** Negative hits expire sooner so newly submitted IGDB times show up within a day. */
export function isTtbCacheRowFresh(row: GameTimeToBeat, now: Date): boolean {
    const ttlDays = isNegativeTtbRow(row)
        ? GUILD_TTB_NEGATIVE_TTL_DAYS
        : GUILD_TTB_TTL_DAYS;
    return row.fetchedAt.getTime() >= now.getTime() - ttlDays * DAY_MS;
}

export interface TimeToBeatCacheOptions {
    /** Max uncached or stale IDs fetched from IGDB in one call; defaults to the guild batch cap. */
    maxBatch?: number;
    /** Return cached rows instead of throwing when IGDB fails. */
    fallbackOnError?: boolean;
}

/** `normallySeconds` with `hastilySeconds` fallback, as the board templates expect. */
export function getEffectiveTtbSeconds(
    row:
        | Pick<GameTimeToBeat, "normallySeconds" | "hastilySeconds">
        | null
        | undefined,
): number | null {
    return row?.normallySeconds ?? row?.hastilySeconds ?? null;
}

/**
 * Shared `game_time_to_beat` read-through cache used by the playtime API and
 * guild boards. Reads MySQL first, fills only missing or stale IDs from IGDB,
 * and persists both positive and negative results.
 */
@Injectable()
export class GuildTimeToBeatService implements OnModuleDestroy {
    private readonly logger = new Logger(GuildTimeToBeatService.name);
    private readonly warmQueue = new Set<number>();
    private readonly warming = new Set<number>();
    private warmTimer: ReturnType<typeof setTimeout> | null = null;
    private activeWarmFlush: Promise<void> | null = null;
    private destroyed = false;

    constructor(
        @InjectRepository(GameTimeToBeat)
        private readonly repository: Repository<GameTimeToBeat>,
        private readonly igdbPlaytimeSyncService: IgdbPlaytimeSyncService,
    ) {}

    onModuleDestroy() {
        this.destroyed = true;
        this.clearWarmTimer();
        this.warmQueue.clear();
    }

    /**
     * Serves locally cached TTB rows immediately without waiting on IGDB, and
     * queues missing or stale IDs for a coalesced background batch refresh.
     */
    public async getCachedForGameIds(
        gameIds: number[],
        now: Date = new Date(),
    ): Promise<Map<number, GameTimeToBeat>> {
        const ids = [
            ...new Set(gameIds.filter((id) => Number.isInteger(id) && id > 0)),
        ];
        const cached = new Map<number, GameTimeToBeat>();
        if (ids.length === 0) return cached;

        const rows = await this.repository.find({
            where: { gameId: In(ids) },
        });
        for (const row of rows) cached.set(row.gameId, row);

        const staleOrMissing = ids.filter((id) => {
            const row = cached.get(id);
            return !row || !isTtbCacheRowFresh(row, now);
        });
        if (staleOrMissing.length > 0) this.queueWarm(staleOrMissing);

        return cached;
    }

    /** Drains one batch of queued background TTB lookups (also used by tests). */
    public flushWarmQueue(): Promise<void> {
        this.clearWarmTimer();
        if (this.activeWarmFlush) return this.activeWarmFlush;
        if (this.destroyed || this.warmQueue.size === 0)
            return Promise.resolve();

        const batch: number[] = [];
        for (const id of this.warmQueue) {
            this.warmQueue.delete(id);
            this.warming.add(id);
            batch.push(id);
            if (batch.length >= TTB_WARM_BATCH_SIZE) break;
        }

        const run = this.warmBatch(batch)
            .catch((error: unknown) => {
                this.logger.warn(
                    `Background TTB warm failed for ${batch.length} game(s): ${
                        error instanceof Error ? error.message : String(error)
                    }`,
                );
            })
            .finally(() => {
                for (const id of batch) this.warming.delete(id);
                this.activeWarmFlush = null;
                if (!this.destroyed && this.warmQueue.size > 0) {
                    if (this.warmQueue.size >= TTB_WARM_BATCH_SIZE) {
                        void this.flushWarmQueue();
                    } else {
                        this.scheduleWarmFlush();
                    }
                }
            });

        this.activeWarmFlush = run;
        return run;
    }

    private queueWarm(gameIds: number[]) {
        if (this.destroyed) return;
        let added = false;
        for (const id of gameIds) {
            if (this.warmQueue.size >= TTB_WARM_MAX_QUEUE) break;
            if (this.warming.has(id) || this.warmQueue.has(id)) continue;
            this.warmQueue.add(id);
            added = true;
        }
        if (!added) return;
        if (this.warmQueue.size >= TTB_WARM_BATCH_SIZE) {
            void this.flushWarmQueue();
        } else if (!this.activeWarmFlush) {
            this.scheduleWarmFlush();
        }
    }

    private scheduleWarmFlush() {
        if (this.warmTimer || this.destroyed) return;
        this.warmTimer = setTimeout(() => {
            this.warmTimer = null;
            void this.flushWarmQueue();
        }, TTB_WARM_FLUSH_DELAY_MS);
        this.warmTimer.unref?.();
    }

    private clearWarmTimer() {
        if (!this.warmTimer) return;
        clearTimeout(this.warmTimer);
        this.warmTimer = null;
    }

    private async warmBatch(batch: number[]) {
        const existingGames = await this.repository.manager
            .getRepository(Game)
            .find({
                where: { id: In(batch) },
                select: { id: true },
            });
        // Sort by PK so concurrent multi-row upserts across replicas lock in the same order.
        const existingIds = existingGames
            .map(({ id }) => Number(id))
            .sort((a, b) => a - b);
        if (existingIds.length === 0) return;

        const fetched =
            await this.igdbPlaytimeSyncService.getTimesToBeat(existingIds);
        const fetchedByGameId = new Map<number, IGDBTimeToBeatPlaytime>();
        for (const row of fetched) fetchedByGameId.set(row.game_id, row);

        const now = new Date();
        const fetchedRows = existingIds.map((gameId) =>
            this.toCacheRow(gameId, fetchedByGameId.get(gameId), now),
        );
        await this.repository.upsert(fetchedRows, ["gameId"]);
    }

    public async getForGameIds(
        gameIds: number[],
        now: Date = new Date(),
        options: TimeToBeatCacheOptions = {},
    ): Promise<Map<number, GameTimeToBeat>> {
        const { maxBatch = GUILD_TTB_MAX_BATCH, fallbackOnError = true } =
            options;
        const ids = [
            ...new Set(gameIds.filter((id) => Number.isInteger(id) && id > 0)),
        ];
        const cached = new Map<number, GameTimeToBeat>();
        if (ids.length === 0) return cached;

        const rows = await this.repository.find({
            where: { gameId: In(ids) },
        });
        for (const row of rows) cached.set(row.gameId, row);

        // shortcut: board generation inspects at most the 40 most recently added/oldest planned games for TTB cache misses per user; upgrade to a background IGDB TTB catalog sync job if short-game matching needs full-library coverage for 1,000+ game backlogs.
        const idsToFetch = ids
            .filter((id) => {
                const row = cached.get(id);
                return !row || !isTtbCacheRowFresh(row, now);
            })
            .slice(0, maxBatch);
        if (idsToFetch.length === 0) return cached;

        let fetched: IGDBTimeToBeatPlaytime[];
        try {
            fetched =
                await this.igdbPlaytimeSyncService.getTimesToBeat(idsToFetch);
        } catch (error) {
            if (!fallbackOnError) throw error;
            this.logger.warn(
                `IGDB time-to-beat lookup failed for ${idsToFetch.length} game(s); returning locally cached rows: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
            return cached;
        }

        const fetchedByGameId = new Map<number, IGDBTimeToBeatPlaytime>();
        for (const row of fetched) fetchedByGameId.set(row.game_id, row);

        // Missing IGDB rows are negative-cached with null seconds so they are not refetched for a day.
        const fetchedRows = idsToFetch.map((gameId) =>
            this.toCacheRow(gameId, fetchedByGameId.get(gameId), now),
        );

        try {
            const existingGames = await this.repository.manager
                .getRepository(Game)
                .find({
                    where: { id: In(idsToFetch) },
                    select: { id: true },
                });
            const existingIds = new Set(
                existingGames.map(({ id }) => Number(id)),
            );
            const upserts = fetchedRows
                .filter((row) => existingIds.has(Number(row.gameId)))
                .sort((a, b) => Number(a.gameId) - Number(b.gameId));
            if (upserts.length > 0) {
                await this.repository.upsert(upserts, ["gameId"]);
            }
        } catch (error) {
            this.logger.warn(
                `Failed to persist TTB cache entries: ${error instanceof Error ? error.message : String(error)}`,
            );
        }

        for (const row of fetchedRows) cached.set(row.gameId, row);
        return cached;
    }

    private toCacheRow(
        gameId: number,
        source: IGDBTimeToBeatPlaytime | undefined,
        now: Date,
    ): GameTimeToBeat {
        return this.repository.create({
            gameId,
            igdbId: source?.id ?? null,
            hastilySeconds: source?.hastily ?? null,
            normallySeconds: source?.normally ?? null,
            completelySeconds: source?.completely ?? null,
            submitCount: source?.count ?? 0,
            igdbCreatedAt:
                source?.created_at != null
                    ? new Date(source.created_at * 1000)
                    : null,
            igdbUpdatedAt:
                source?.updated_at != null
                    ? new Date(source.updated_at * 1000)
                    : null,
            fetchedAt: now,
        });
    }
}
