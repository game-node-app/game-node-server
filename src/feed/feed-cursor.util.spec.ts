import { BadRequestException } from "@nestjs/common";
import {
    EMPTY_FEED_CURSOR,
    decodeFeedCursor,
    encodeFeedCursor,
} from "./feed-cursor.util";

describe("feed cursor", () => {
    const cursor = {
        version: 1 as const,
        posts: { createdAt: "2026-03-01 12:00:00.123456", id: "post-id" },
        captures: { createdAt: "2026-03-01 11:00:00.000001", id: "cap-id" },
    };

    it("round-trips an independent position per source", () => {
        const encoded = encodeFeedCursor(cursor);
        expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(decodeFeedCursor(encoded)).toEqual(cursor);
    });

    it("round-trips empty positions", () => {
        expect(decodeFeedCursor(encodeFeedCursor(EMPTY_FEED_CURSOR))).toEqual(
            EMPTY_FEED_CURSOR,
        );
    });

    it("accepts real leap-day dates", () => {
        const leap = {
            ...cursor,
            posts: { createdAt: "2024-02-29 23:59:59.999999", id: "post-id" },
        };
        expect(decodeFeedCursor(encodeFeedCursor(leap))).toEqual(leap);
    });

    it.each([
        ["impossible calendar day", "2026-02-30 12:00:00.000000"],
        ["non-leap day", "2025-02-29 12:00:00.000000"],
        ["non-leap century day", "1900-02-29 12:00:00.000000"],
        ["impossible month day", "2026-04-31 12:00:00.000000"],
        ["impossible hour", "2026-01-01 24:00:00.000000"],
        ["impossible minute", "2026-01-01 12:60:00.000000"],
        ["impossible second", "2026-01-01 12:00:60.000000"],
        ["year below mysql range", "0000-01-01 00:00:00.000000"],
    ])("rejects %s with 400", (_label, createdAt) => {
        const raw = Buffer.from(
            JSON.stringify({
                ...cursor,
                posts: { createdAt, id: "post-id" },
            }),
        ).toString("base64url");
        expect(() => decodeFeedCursor(raw)).toThrow(BadRequestException);
    });

    it.each([
        ["empty", ""],
        ["not base64url", "not a cursor!"],
        ["bad padding", "abc="],
        ["plain text", Buffer.from("hello", "utf8").toString("base64url")],
        ["json array", Buffer.from("[]", "utf8").toString("base64url")],
        ["wrong version", Buffer.from(JSON.stringify({ ...cursor, version: 2 })).toString("base64url")],
        [
            "extra key",
            Buffer.from(JSON.stringify({ ...cursor, extra: true })).toString(
                "base64url",
            ),
        ],
        [
            "missing captures key",
            Buffer.from(
                JSON.stringify({ version: 1, posts: cursor.posts }),
            ).toString("base64url"),
        ],
        [
            "sql-ish timestamp",
            Buffer.from(
                JSON.stringify({
                    ...cursor,
                    posts: {
                        createdAt: "2026-01-01'; DROP TABLE post; --",
                        id: "post-id",
                    },
                }),
            ).toString("base64url"),
        ],
        [
            "sql-ish id",
            Buffer.from(
                JSON.stringify({
                    ...cursor,
                    captures: { createdAt: cursor.captures.createdAt, id: "' OR 1=1 --" },
                }),
            ).toString("base64url"),
        ],
        [
            "invalid date",
            Buffer.from(
                JSON.stringify({
                    ...cursor,
                    posts: { createdAt: "2026-99-99 99:99:99.000000", id: "x" },
                }),
            ).toString("base64url"),
        ],
        ["overlong", "a".repeat(2000)],
    ])("rejects %s with 400", (_label, raw) => {
        expect(() => decodeFeedCursor(raw)).toThrow(BadRequestException);
    });
});
