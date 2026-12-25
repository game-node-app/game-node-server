import { UserPlaytimeSource } from "./playtime.constants";

/**
 * GameNode Desktop and RetroAchievements both measure an emulated game. For one
 * user, game and platform only the larger of the two counts; both stay stored,
 * because the larger one can change. RetroAchievements counts when they are equal.
 */
const TWIN_SOURCES = [
    UserPlaytimeSource.DESKTOP,
    UserPlaytimeSource.RETROACHIEVEMENTS,
] as const;

interface PlaytimeRow {
    profileUserId?: string;
    gameId?: number | string;
    platformId: number | string;
    source: UserPlaytimeSource;
    totalPlaytimeSeconds?: number | string;
}

/**
 * The rows that count, by their total or by the seconds of `secondsOf`, such as
 * those of one period. Rows of one user and one game may omit both ids.
 */
export function countedPlaytimes<T extends PlaytimeRow>(
    rows: T[],
    secondsOf: (row: T) => unknown = (row) => row.totalPlaytimeSeconds,
): T[] {
    const keyOf = (row: T, source: UserPlaytimeSource) =>
        `${row.profileUserId}:${row.gameId}:${row.platformId}:${source}`;
    const totals = new Map(
        rows.map((row) => [
            keyOf(row, row.source),
            Number(secondsOf(row) ?? 0),
        ]),
    );
    const totalOf = (row: T, source: UserPlaytimeSource) =>
        totals.get(keyOf(row, source)) ?? -1;
    return rows.filter((row) => {
        const own = Number(secondsOf(row) ?? 0);
        if (row.source === UserPlaytimeSource.DESKTOP)
            return own > totalOf(row, UserPlaytimeSource.RETROACHIEVEMENTS);
        if (row.source === UserPlaytimeSource.RETROACHIEVEMENTS)
            return own >= totalOf(row, UserPlaytimeSource.DESKTOP);
        return true;
    });
}

/** The same rule as an SQL condition on the `user_playtime` row named `alias`. */
export function countedPlaytimeSql(alias: string): string {
    const [desktop, retro] = TWIN_SOURCES;
    return `(${alias}.source NOT IN ('${desktop}', '${retro}') OR NOT EXISTS (
        SELECT 1 FROM user_playtime twin
        WHERE twin.profileUserId = ${alias}.profileUserId
          AND twin.gameId = ${alias}.gameId
          AND twin.platformId = ${alias}.platformId
          AND ((${alias}.source = '${desktop}' AND twin.source = '${retro}'
                AND twin.totalPlaytimeSeconds >= ${alias}.totalPlaytimeSeconds)
            OR (${alias}.source = '${retro}' AND twin.source = '${desktop}'
                AND twin.totalPlaytimeSeconds > ${alias}.totalPlaytimeSeconds))
    ))`;
}
