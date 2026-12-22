import type { DataSource } from "typeorm";
import type { PostCaptureUsageDto } from "./dto/capture.dto";

interface CaptureOwnerRef {
    id: string;
    profileUserId: string;
}

interface PostCaptureUsageRow {
    captureId: string | null;
    postId: string | null;
    gameId: string | number | null;
    gameName: string | null;
}

/**
 * Owner-only `postUsages` metadata keyed by lower-cased capture id. Captures
 * not owned by the viewer are omitted and no query runs when the viewer owns none.
 */
export async function loadCapturePostUsages(
    dataSource: Pick<DataSource, "query">,
    captures: readonly CaptureOwnerRef[],
    viewerUserId?: string,
): Promise<Map<string, PostCaptureUsageDto[]>> {
    const usages = new Map<string, PostCaptureUsageDto[]>();
    if (!viewerUserId) return usages;

    const ownedIds: string[] = [];
    const seen = new Set<string>();
    for (const capture of captures) {
        if (capture.profileUserId !== viewerUserId) continue;
        const key = capture.id.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        ownedIds.push(capture.id);
        usages.set(key, []);
    }
    if (ownedIds.length === 0) return usages;

    const rows = await dataSource.query<PostCaptureUsageRow[]>(
        `SELECT pc.captureId AS captureId, pc.postId AS postId,
                p.gameId AS gameId, g.name AS gameName
         FROM post_capture pc
         INNER JOIN capture c ON c.id = pc.captureId
         INNER JOIN post p ON p.id = pc.postId AND p.profileUserId = c.profileUserId AND p.deletedAt IS NULL
         INNER JOIN game g ON g.id = p.gameId
         WHERE pc.captureId IN (?) AND p.profileUserId = ?
         ORDER BY p.createdAt DESC, p.id DESC, pc.position ASC`,
        [ownedIds, viewerUserId],
    );

    for (const row of rows ?? []) {
        if (!row?.captureId || !row.postId) continue;
        const key = String(row.captureId).toLowerCase();
        const list = usages.get(key);
        if (!list) continue;
        list.push({
            postId: String(row.postId),
            gameId: Number(row.gameId),
            gameName: String(row.gameName ?? ""),
        });
    }
    return usages;
}
