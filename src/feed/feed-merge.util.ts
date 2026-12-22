import type {
    FeedCursor,
    FeedCursorPosition,
} from "./feed-cursor.util";

interface FeedPostLightLike {
    id: string;
    createdAtCursor: string;
}

interface FeedCaptureGroupLike {
    head: { id: string; createdAtCursor: string };
    tail: { id: string; createdAtCursor: string };
}

type MergedFeedItem<G extends FeedCaptureGroupLike = FeedCaptureGroupLike> =
    | { type: "post"; post: FeedPostLightLike; pinned: boolean }
    | { type: "captures"; group: G };

interface MergeFeedSourcesOptions<G extends FeedCaptureGroupLike> {
    limit: number;
    cursor: FeedCursor;
    posts: FeedPostLightLike[];
    captureGroups: G[];
    captureScanExhausted: boolean;
    captureScannedThrough: FeedCursorPosition | null;
    pinnedPost?: FeedPostLightLike | null;
}

interface MergeFeedSourcesResult<G extends FeedCaptureGroupLike> {
    items: MergedFeedItem<G>[];
    hasNextPage: boolean;
    cursor: FeedCursor;
}

/** Positive when `left` is newer and sorts before `right`. */
function compareFeedPositions(
    left: FeedCursorPosition,
    right: FeedCursorPosition,
): number {
    if (left.createdAt !== right.createdAt) {
        return left.createdAt > right.createdAt ? 1 : -1;
    }
    if (left.id !== right.id) return left.id > right.id ? 1 : -1;
    return 0;
}

export function mergeFeedSources<G extends FeedCaptureGroupLike>({
    limit,
    cursor,
    posts,
    captureGroups,
    captureScanExhausted,
    captureScannedThrough,
    pinnedPost,
}: MergeFeedSourcesOptions<G>): MergeFeedSourcesResult<G> {
    const candidates: MergedFeedItem<G>[] = [];
    if (pinnedPost) {
        candidates.push({ type: "post", post: pinnedPost, pinned: true });
    }

    const hasUnreadCaptureRegion =
        !captureScanExhausted && captureScannedThrough !== null;
    const postKey = (row: FeedPostLightLike): FeedCursorPosition => ({
        createdAt: row.createdAtCursor,
        id: row.id,
    });
    const groupKey = (group: G): FeedCursorPosition => ({
        createdAt: group.head.createdAtCursor,
        id: group.head.id,
    });
    const postAllowed = (row: FeedPostLightLike): boolean =>
        !hasUnreadCaptureRegion ||
        compareFeedPositions(postKey(row), captureScannedThrough!) > 0;

    let postIndex = 0;
    let groupIndex = 0;
    while (candidates.length < limit + 1) {
        const nextPost = posts[postIndex];
        const nextGroup = captureGroups[groupIndex];
        if (!nextPost && !nextGroup) break;

        const canTakePost = nextPost !== undefined && postAllowed(nextPost);
        let takePost: boolean;
        if (!nextGroup) {
            if (!canTakePost) break;
            takePost = true;
        } else if (!canTakePost) {
            takePost = false;
        } else {
            const comparison = compareFeedPositions(
                postKey(nextPost!),
                groupKey(nextGroup),
            );
            // On exact key ties, posts sort before capture groups.
            takePost = comparison >= 0;
        }

        if (takePost) {
            candidates.push({ type: "post", post: nextPost!, pinned: false });
            postIndex++;
        } else {
            candidates.push({ type: "captures", group: nextGroup });
            groupIndex++;
        }
    }

    const items = candidates.slice(0, limit);
    const nextCursor: FeedCursor = {
        version: 1,
        posts: cursor.posts,
        captures: cursor.captures,
    };
    let emittedPost = false;
    let emittedCapture = false;
    let lastScannedKey: FeedCursorPosition | null = null;
    for (const item of items) {
        if (item.type === "post") {
            if (item.pinned) continue;
            emittedPost = true;
            const position = {
                createdAt: item.post.createdAtCursor,
                id: item.post.id,
            };
            nextCursor.posts = position;
            lastScannedKey = position;
        } else {
            emittedCapture = true;
            nextCursor.captures = {
                createdAt: item.group.tail.createdAtCursor,
                id: item.group.tail.id,
            };
            lastScannedKey = {
                createdAt: item.group.head.createdAtCursor,
                id: item.group.head.id,
            };
        }
    }
    // A source that emitted nothing on this page still advances to the page
    // boundary, so a newly inserted row cannot surface on a later page. Never
    // move a cursor newer: keyset scans read rows older than the cursor.
    const advanceToBoundary = (
        current: FeedCursorPosition | null,
        boundary: FeedCursorPosition,
    ): FeedCursorPosition =>
        !current || compareFeedPositions(boundary, current) < 0
            ? boundary
            : current;
    if (lastScannedKey) {
        if (!emittedPost) {
            nextCursor.posts = advanceToBoundary(
                nextCursor.posts,
                lastScannedKey,
            );
        }
        if (!emittedCapture) {
            nextCursor.captures = advanceToBoundary(
                nextCursor.captures,
                lastScannedKey,
            );
        }
    }

    return {
        items,
        hasNextPage: candidates.length > limit || !captureScanExhausted,
        cursor: nextCursor,
    };
}
