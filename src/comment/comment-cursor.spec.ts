import { BadRequestException } from "@nestjs/common";
import {
    decodeCommentCursor,
    encodeCommentCursor,
} from "./comment-cursor";

describe("comment cursor", () => {
    it("round-trips a microsecond MySQL timestamp and comment id", () => {
        const cursor = {
            createdAt: "2026-12-15 12:34:56.123456",
            id: "ff3198e3-bf29-4690-8672-1ccfc71d4554",
        };

        const encoded = encodeCommentCursor(cursor);

        expect(decodeCommentCursor(encoded)).toEqual(cursor);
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
        expect(() => decodeCommentCursor(raw)).toThrow(BadRequestException);
    });
});
