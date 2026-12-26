import { Injectable } from "@nestjs/common";
import { GameTimeToBeat } from "../playtime/entity/game-time-to-beat.entity";
import {
    TTB_NEGATIVE_TTL_DAYS,
    TTB_TTL_DAYS,
    TimeToBeatService,
    type TimeToBeatCacheOptions,
} from "../playtime/time-to-beat/time-to-beat.service";

/** Days a cached positive IGDB time-to-beat row stays fresh. */
export const GUILD_TTB_TTL_DAYS = TTB_TTL_DAYS;

/** Days a cached "IGDB has no TTB" row stays fresh. */
export const GUILD_TTB_NEGATIVE_TTL_DAYS = TTB_NEGATIVE_TTL_DAYS;

/** Most uncached or stale game IDs fetched from IGDB per Guild call (design 4). */
export const GUILD_TTB_MAX_BATCH = 40;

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
 * Guild facade over `TimeToBeatService` applying Guild's synchronous batch cap
 * and best-effort error fallback during board and contract evaluation.
 */
@Injectable()
export class GuildTimeToBeatService {
    constructor(private readonly timeToBeatService: TimeToBeatService) {}

    public getForGameIds(
        gameIds: number[],
        now: Date = new Date(),
        options: TimeToBeatCacheOptions = {},
    ): Promise<Map<number, GameTimeToBeat>> {
        // shortcut: board generation inspects at most the 40 most recently added/oldest planned games for TTB cache misses per user; upgrade to a background IGDB TTB catalog sync job if short-game matching needs full-library coverage for 1,000+ game backlogs.
        return this.timeToBeatService.getForGameIds(gameIds, now, {
            maxBatch: GUILD_TTB_MAX_BATCH,
            fallbackOnError: true,
            ...options,
        });
    }

    /** Serves stored MySQL TTB rows immediately and queues missing or stale IDs for background IGDB warming. */
    public getCachedForGameIds(
        gameIds: number[],
        now: Date = new Date(),
    ): Promise<Map<number, GameTimeToBeat>> {
        return this.timeToBeatService.getCachedForGameIds(gameIds, now);
    }
}
