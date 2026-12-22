import { EMPTY_FEED_CURSOR } from "./feed-cursor.util";
import { mergeFeedSources } from "./feed-merge.util";

const post = (id: string, createdAt: string) => ({
    id,
    createdAtCursor: createdAt,
});

const group = (id: string, createdAt: string, tailCreatedAt = createdAt) => ({
    head: { id, createdAtCursor: createdAt },
    tail: { id: `${id}-tail`, createdAtCursor: tailCreatedAt },
});

describe("mergeFeedSources", () => {
    it("merges newest first and tie-breaks identical createdAt by id", () => {
        const result = mergeFeedSources({
            limit: 10,
            cursor: EMPTY_FEED_CURSOR,
            posts: [
                post("b", "2026-01-01 12:00:00.000000"),
                post("a", "2026-01-01 10:00:00.000000"),
            ],
            captureGroups: [
                group("c", "2026-01-01 12:00:00.000000"),
                group("z", "2026-01-01 11:00:00.000000"),
            ],
            captureScanExhausted: true,
            captureScannedThrough: null,
        });

        expect(result.items.map((item) => item.type)).toEqual([
            "captures",
            "post",
            "captures",
            "post",
        ]);
        expect(result.items.map((item) => item.type === "post" ? item.post.id : item.group.head.id)).toEqual([
            "c",
            "b",
            "z",
            "a",
        ]);
        expect(result.hasNextPage).toBe(false);
        expect(result.cursor).toEqual({
            version: 1,
            posts: { createdAt: "2026-01-01 10:00:00.000000", id: "a" },
            captures: { createdAt: "2026-01-01 11:00:00.000000", id: "z-tail" },
        });
    });

    it("keeps independent cursors and only advances past emitted items", () => {
        const result = mergeFeedSources({
            limit: 2,
            cursor: EMPTY_FEED_CURSOR,
            posts: [
                post("p1", "2026-01-03 00:00:00.000000"),
                post("p3", "2026-01-01 00:00:00.000000"),
            ],
            captureGroups: [
                group("c2", "2026-01-02 00:00:00.000000", "2026-01-01 23:00:00.000000"),
                group("c4", "2025-12-31 00:00:00.000000"),
            ],
            captureScanExhausted: true,
            captureScannedThrough: null,
        });

        expect(result.items).toHaveLength(2);
        expect(result.hasNextPage).toBe(true);
        expect(result.cursor.posts).toEqual({
            createdAt: "2026-01-03 00:00:00.000000",
            id: "p1",
        });
        expect(result.cursor.captures).toEqual({
            createdAt: "2026-01-01 23:00:00.000000",
            id: "c2-tail",
        });
    });

    it("does not emit older posts past an unread capture region", () => {
        const result = mergeFeedSources({
            limit: 5,
            cursor: EMPTY_FEED_CURSOR,
            posts: [
                post("newer-post", "2026-01-05 00:00:00.000000"),
                post("older-post", "2026-01-01 00:00:00.000000"),
            ],
            captureGroups: [group("giant", "2026-01-04 00:00:00.000000", "2026-01-03 00:00:00.000000")],
            captureScanExhausted: false,
            captureScannedThrough: {
                createdAt: "2026-01-03 00:00:00.000000",
                id: "giant-tail",
            },
        });

        expect(result.items.map((item) => item.type === "post" ? item.post.id : item.group.head.id)).toEqual([
            "newer-post",
            "giant",
        ]);
        expect(result.hasNextPage).toBe(true);
        expect(result.cursor.posts).toEqual({
            createdAt: "2026-01-05 00:00:00.000000",
            id: "newer-post",
        });
        expect(result.cursor.captures).toEqual({
            createdAt: "2026-01-03 00:00:00.000000",
            id: "giant-tail",
        });
    });

    it("never moves a source cursor newer when a group tail is older than a later page boundary", () => {
        const result = mergeFeedSources({
            limit: 1,
            cursor: {
                version: 1,
                posts: { createdAt: "2026-01-01 00:00:00.000000", id: "p-old" },
                captures: {
                    createdAt: "2026-01-01 00:00:00.000000",
                    id: "group-tail",
                },
            },
            posts: [post("p-mid", "2026-01-02 00:00:00.000000")],
            captureGroups: [],
            captureScanExhausted: true,
            captureScannedThrough: null,
        });
        expect(result.items).toHaveLength(1);
        expect(result.cursor.captures).toEqual({
            createdAt: "2026-01-01 00:00:00.000000",
            id: "group-tail",
        });
        expect(result.cursor.posts).toEqual({
            createdAt: "2026-01-02 00:00:00.000000",
            id: "p-mid",
        });
    });

    it("pins a post first without moving the source cursor", () => {
        const result = mergeFeedSources({
            limit: 1,
            cursor: EMPTY_FEED_CURSOR,
            posts: [post("p1", "2026-01-03 00:00:00.000000")],
            captureGroups: [],
            captureScanExhausted: true,
            captureScannedThrough: null,
            pinnedPost: post("pinned", "2020-01-01 00:00:00.000000"),
        });

        expect(result.items).toHaveLength(1);
        expect(result.items[0].type).toBe("post");
        expect((result.items[0] as any).post.id).toBe("pinned");
        expect(result.hasNextPage).toBe(true);
        expect(result.cursor).toEqual(EMPTY_FEED_CURSOR);
    });
});
