import { BadRequestException } from "@nestjs/common";
import {
    buildReviewCaptureMarker,
    chunkReviewCaptureIds,
    extractReviewCaptureIds,
    hasReviewCaptureMarkers,
    parseReviewCaptureBlocks,
    validateReviewCaptureBlocks,
} from "./review-captures.util";

const id = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("review capture markers", () => {
    test("builds and parses canonical markers in order", () => {
        const a = id(1);
        const b = id(2);
        const c = id(3);
        const marker = buildReviewCaptureMarker([a, b, c]);
        expect(marker).toBe(
            `<div data-review-captures="${a},${b},${c}"></div>`,
        );

        const content = `<p>Before</p>${marker}<p>After</p>${buildReviewCaptureMarker([id(4)])}`;
        expect(parseReviewCaptureBlocks(content)).toEqual([
            { ids: [a, b, c] },
            { ids: [id(4)] },
        ]);
        expect(hasReviewCaptureMarkers(content)).toBe(true);
        expect(hasReviewCaptureMarkers("<p>no captures</p>")).toBe(false);
        expect(
            hasReviewCaptureMarkers(
                "<p>mentions data-review-captures only</p>",
            ),
        ).toBe(false);
        expect(
            hasReviewCaptureMarkers('<div data-review-captures="bad"></div>'),
        ).toBe(true);
    });

    test("chunks ids into groups of at most three", () => {
        expect(chunkReviewCaptureIds([id(1), id(2), id(3), id(4)])).toEqual([
            [id(1), id(2), id(3)],
            [id(4)],
        ]);
        expect(chunkReviewCaptureIds([id(1), id(2)])).toEqual([[id(1), id(2)]]);
        expect(chunkReviewCaptureIds([])).toEqual([]);
    });

    test("validates totals across multiple blocks and rejects duplicates", () => {
        const ids = Array.from({ length: 10 }, (_, index) => id(index + 1));
        const content = [0, 3, 6, 9]
            .map((start, blockIndex) =>
                buildReviewCaptureMarker(
                    blockIndex === 3
                        ? ids.slice(start)
                        : ids.slice(start, start + 3),
                ),
            )
            .join("");
        expect(validateReviewCaptureBlocks(content)).toEqual(ids);
        expect(extractReviewCaptureIds(content)).toEqual(ids);

        const duplicate = `${buildReviewCaptureMarker([ids[0], ids[1]])}${buildReviewCaptureMarker([ids[2], ids[0]])}`;
        expect(() => validateReviewCaptureBlocks(duplicate)).toThrow(
            BadRequestException,
        );

        const eleven = [
            ...ids
                .slice(0, 9)
                .map((captureId) => buildReviewCaptureMarker([captureId])),
            buildReviewCaptureMarker([ids[9], id(11)]),
        ].join("");
        expect(() => validateReviewCaptureBlocks(eleven)).toThrow(
            BadRequestException,
        );
    });

    test("rejects malformed, empty, non-UUID and 4-per-block markers", () => {
        const cases = [
            `<div data-review-captures=""></div>`,
            `<div data-review-captures="${id(1)},"></div>`,
            `<div data-review-captures="not-a-uuid"></div>`,
            `<div data-review-captures="${id(1)},${id(2)},${id(3)},${id(4)}"></div>`,
            `<div data-review-captures=${id(1)}></div>`,
            `<div data-review-captures="${id(1)}">`,
        ];
        for (const content of cases) {
            expect(() => validateReviewCaptureBlocks(content)).toThrow(
                BadRequestException,
            );
        }
        expect(validateReviewCaptureBlocks(null)).toEqual([]);
        expect(validateReviewCaptureBlocks("<p>plain</p>")).toEqual([]);
    });
});
