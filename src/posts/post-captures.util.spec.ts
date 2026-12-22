import { BadRequestException } from "@nestjs/common";
import {
    POST_MAX_CAPTURES,
    hasPostContent,
    validatePostCaptureIds,
} from "./post-captures.util";

const id = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("post capture helpers", () => {
    test("requires visible text, an image or a capture", () => {
        expect(hasPostContent(null, 0)).toBe(false);
        expect(hasPostContent(undefined, 0)).toBe(false);
        expect(hasPostContent("", 0)).toBe(false);
        expect(hasPostContent("   ", 0)).toBe(false);
        expect(hasPostContent("<p></p>", 0)).toBe(false);
        expect(hasPostContent("<p>&nbsp;</p>", 0)).toBe(false);
        expect(hasPostContent("<p>&#160;</p>", 0)).toBe(false);
        expect(hasPostContent("<p>Hello</p>", 0)).toBe(true);
        expect(hasPostContent("<p>&nbsp;</p>", 1)).toBe(true);
        expect(hasPostContent("", 1)).toBe(true);
        expect(hasPostContent('<p><img src="a.png"></p>', 0)).toBe(true);
    });

    test("accepts up to ten unique UUIDs and keeps their order", () => {
        const ids = Array.from({ length: POST_MAX_CAPTURES }, (_, index) =>
            id(index + 1),
        );
        expect(validatePostCaptureIds(ids)).toEqual(ids);
        expect(validatePostCaptureIds(undefined)).toEqual([]);
        expect(validatePostCaptureIds([])).toEqual([]);
    });

    test("rejects more than ten ids", () => {
        const ids = Array.from({ length: 11 }, (_, index) => id(index + 1));
        expect(() => validatePostCaptureIds(ids)).toThrow(BadRequestException);
    });

    test("rejects duplicates differing only in case and invalid ids", () => {
        expect(() => validatePostCaptureIds([id(1), id(1)])).toThrow(
            BadRequestException,
        );
        expect(() =>
            validatePostCaptureIds([id(1), id(1).toUpperCase()]),
        ).toThrow(BadRequestException);
        expect(() => validatePostCaptureIds(["not-a-uuid"])).toThrow(
            BadRequestException,
        );
    });
});
