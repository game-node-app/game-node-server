import { Injectable, Logger } from "@nestjs/common";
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
export class GuildTimeToBeatService {
    private readonly logger = new Logger(GuildTimeToBeatService.name);

    constructor(
        @InjectRepository(GameTimeToBeat)
        private readonly repository: Repository<GameTimeToBeat>,
        private readonly igdbPlaytimeSyncService: IgdbPlaytimeSyncService,
    ) {}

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
            const upserts = fetchedRows.filter((row) =>
                existingIds.has(Number(row.gameId)),
            );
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
