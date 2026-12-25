import { ActivityType } from "../activities-queue/activities-queue.constants";
import type { ActivityScanRow } from "../activities-repository/activities-repository.service";

/** Members loaded for one group; `totalCount` still counts the others. */
export const ACTIVITY_GROUP_PREVIEW_SIZE = 20;

export interface ActivityLightGroup {
    key: string;
    day: string;
    /** Newest first. */
    rows: ActivityScanRow[];
}

/** Only these types merge: reviews and posts have their own content. */
function getMergeKey(row: ActivityScanRow): string {
    switch (row.type) {
        case ActivityType.OBTAINED_GAME_ACHIEVEMENT:
            return row.gameId == null ? row.id : `game:${row.gameId}`;
        case ActivityType.COLLECTION_ENTRY:
        case ActivityType.ACHIEVEMENT_UNLOCKED:
        case ActivityType.FOLLOW:
            return "all";
        default:
            return row.id;
    }
}

export function createDayFormatter(timeZone: string) {
    const format = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    });
    return (row: ActivityScanRow) =>
        format.format(new Date(`${row.createdAtCursor.replace(" ", "T")}Z`));
}

/**
 * Appends rows (newest first) to the groups. Consecutive activities of one person and kind on
 * one day are one group. Returns false, leaving the row out, when it would open group `limit + 1`.
 */
export function appendToGroups(
    groups: ActivityLightGroup[],
    row: ActivityScanRow,
    day: string,
    limit: number,
): boolean {
    const key = `${day}|${row.profileUserId}|${row.type}|${getMergeKey(row)}`;
    const last = groups.at(-1);
    if (last?.key === key) {
        last.rows.push(row);
        return true;
    }
    if (groups.length >= limit) return false;
    groups.push({ key, day, rows: [row] });
    return true;
}

/** The activities to load and how many things the whole group holds. */
export function summarizeGroup({ rows }: ActivityLightGroup) {
    if (rows[0].type === ActivityType.COLLECTION_ENTRY) {
        const byGame = new Map<number | string, ActivityScanRow>();
        for (const row of rows) {
            const game = row.gameId ?? row.id;
            if (!byGame.has(game)) byGame.set(game, row);
        }
        return {
            previewIds: [...byGame.values()]
                .slice(0, ACTIVITY_GROUP_PREVIEW_SIZE)
                .map((row) => row.id),
            totalCount: byGame.size,
        };
    }
    return {
        previewIds: rows
            .slice(0, ACTIVITY_GROUP_PREVIEW_SIZE)
            .map((row) => row.id),
        totalCount:
            rows[0].type === ActivityType.OBTAINED_GAME_ACHIEVEMENT
                ? rows.reduce((total, row) => total + (row.obtained || 1), 0)
                : rows.length,
    };
}
