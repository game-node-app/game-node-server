import type { EntityManager } from "typeorm";

const LIKERS_PER_ITEM = 2;

const SOURCES = {
    post: { table: "engagement_state", id: "targetId", likedAt: "likedAt" },
    capture: { table: "capture_like", id: "captureId", likedAt: "createdAt" },
} as const;

/** The latest people the viewer follows who liked each item, by statistics target or capture id. */
export async function findLikedByFollowing(
    manager: EntityManager,
    source: keyof typeof SOURCES,
    ids: Array<string | number>,
    viewerUserId?: string,
): Promise<Map<string, string[]>> {
    const likers = new Map<string, string[]>();
    if (!viewerUserId || ids.length === 0) return likers;
    const { table, id, likedAt } = SOURCES[source];
    const rows: Array<{ itemId: string | number; userId: string }> =
        await manager.query(
            `SELECT itemId, userId FROM (
                SELECT l.${id} AS itemId, l.profileUserId AS userId,
                    ROW_NUMBER() OVER (PARTITION BY l.${id} ORDER BY l.${likedAt} DESC, l.profileUserId) AS position
                FROM ${table} l
                INNER JOIN user_follow f ON f.followedUserId = l.profileUserId AND f.followerUserId = ?
                WHERE l.${id} IN (?) AND l.${likedAt} IS NOT NULL
            ) ranked WHERE position <= ? ORDER BY itemId, position`,
            [viewerUserId, ids, LIKERS_PER_ITEM],
        );
    for (const row of rows) {
        // A like keeps the capture id as the client spelled it.
        const key = String(row.itemId).toLowerCase();
        likers.set(key, [...(likers.get(key) ?? []), row.userId]);
    }
    return likers;
}
