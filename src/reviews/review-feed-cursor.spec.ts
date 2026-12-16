import { BadRequestException } from "@nestjs/common";
import {
    decodeReviewFeedCursor,
    decodeReviewRatingCursor,
    encodeReviewFeedCursor,
    encodeReviewRatingCursor,
} from "./review-feed-cursor";

describe("review feed cursor", () => {
    it("round-trips a microsecond MySQL timestamp and review id", () => {
        const cursor = {
            createdAt: "2026-12-15 12:34:56.123456",
            id: "ff3198e3-bf29-4690-8672-1ccfc71d4554",
        };

        const encoded = encodeReviewFeedCursor(cursor);

        expect(decodeReviewFeedCursor(encoded)).toEqual(cursor);
    });

    it.each([
        "",
        "not a cursor",
        Buffer.from("missing-separator").toString("base64url"),
        Buffer.from("2026-12-15 12:34:56|bad id!").toString("base64url"),
        Buffer.from("not-a-date|ff3198e3-bf29-4690-8672-1ccfc71d4554").toString(
            "base64url",
        ),
        "a".repeat(257),
    ])("rejects a malformed cursor: %p", (raw) => {
        expect(() => decodeReviewFeedCursor(raw)).toThrow(BadRequestException);
    });
});

describe("review rating cursor", () => {
    it("round-trips rating, timestamp and review id", () => {
        const cursor = {
            rating: 4.5,
            createdAt: "2026-12-15 12:34:56.123456",
            id: "ff3198e3-bf29-4690-8672-1ccfc71d4554",
        };

        const encoded = encodeReviewRatingCursor(cursor);

        expect(decodeReviewRatingCursor(encoded)).toEqual(cursor);
    });

    it.each([0, 1, 5])("round-trips boundary rating %p", (rating) => {
        const cursor = {
            rating,
            createdAt: "2026-12-15 12:34:56.000000",
            id: "review-1",
        };

        expect(
            decodeReviewRatingCursor(encodeReviewRatingCursor(cursor)),
        ).toEqual(cursor);
    });

    it.each([
        "",
        "not a cursor",
        Buffer.from("4.5|2026-12-15 12:34:56").toString("base64url"),
        Buffer.from(
            "4.5|2026-12-15 12:34:56|review-1|extra",
        ).toString("base64url"),
        Buffer.from("|2026-12-15 12:34:56|review-1").toString("base64url"),
        Buffer.from("abc|2026-12-15 12:34:56|review-1").toString("base64url"),
        Buffer.from("-1|2026-12-15 12:34:56|review-1").toString("base64url"),
        Buffer.from("5.5|2026-12-15 12:34:56|review-1").toString("base64url"),
        Buffer.from("Infinity|2026-12-15 12:34:56|review-1").toString(
            "base64url",
        ),
        Buffer.from("NaN|2026-12-15 12:34:56|review-1").toString("base64url"),
        Buffer.from("4.5|not-a-date|review-1").toString("base64url"),
        Buffer.from("4.5|2026-12-15 12:34:56|bad id!").toString("base64url"),
        "a".repeat(257),
    ])("rejects a malformed rating cursor: %p", (raw) => {
        expect(() => decodeReviewRatingCursor(raw)).toThrow(
            new BadRequestException("Invalid feed cursor."),
        );
    });
});
