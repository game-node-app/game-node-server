import type { DataSource } from "typeorm";
import type { ReviewCaptureUsageDto } from "./dto/capture.dto";

interface CaptureOwnerRef {
    id: string;
    profileUserId: string;
}

interface ReviewCaptureUsageRow {
    captureId: string | null;
    reviewId: string | null;
    gameId: string | number | null;
    gameName: string | null;
}

/**
 * Owner-only `reviewUsages` metadata keyed by lower-cased capture id. Captures
 * not owned by the viewer are omitted and no query runs when the viewer owns none.
 */
export async function loadCaptureReviewUsages(
    dataSource: Pick<DataSource, "query">,
    captures: readonly CaptureOwnerRef[],
    viewerUserId?: string,
): Promise<Map<string, ReviewCaptureUsageDto[]>> {
    const usages = new Map<string, ReviewCaptureUsageDto[]>();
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

    const rows = await dataSource.query<ReviewCaptureUsageRow[]>(
        `SELECT rc.captureId AS captureId, rc.reviewId AS reviewId,
                r.gameId AS gameId, g.name AS gameName
         FROM review_capture rc
         INNER JOIN capture c ON c.id = rc.captureId
         INNER JOIN review r ON r.id = rc.reviewId AND r.profileUserId = c.profileUserId
         INNER JOIN game g ON g.id = r.gameId
         WHERE rc.captureId IN (?) AND r.profileUserId = ?
         ORDER BY r.updatedAt DESC, r.createdAt DESC, r.id DESC, rc.position ASC`,
        [ownedIds, viewerUserId],
    );

    for (const row of rows ?? []) {
        if (!row?.captureId || !row.reviewId) continue;
        const key = String(row.captureId).toLowerCase();
        const list = usages.get(key);
        if (!list) continue;
        list.push({
            reviewId: String(row.reviewId),
            gameId: Number(row.gameId),
            gameName: String(row.gameName ?? ""),
        });
    }
    return usages;
}
