import { BadRequestException } from "@nestjs/common";

export const REVIEW_CAPTURE_MAX_PER_BLOCK = 3;
export const REVIEW_CAPTURE_MAX_PER_REVIEW = 10;

export interface ReviewCaptureBlock {
    ids: string[];
}

const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CANONICAL_BLOCK_PATTERN =
    /<div\s+data-review-captures="([^"]*)"\s*><\/div>/gi;
const DATA_ATTRIBUTE_OCCURRENCE_PATTERN = /data-review-captures/gi;

function invalidMarker(message = "Invalid review capture marker."): never {
    throw new BadRequestException(message);
}

/** True when the content carries the capture marker attribute (even if malformed). */
export function hasReviewCaptureMarkers(
    content: string | null | undefined,
): boolean {
    if (!content) return false;
    return /\bdata-review-captures\s*=/i.test(content);
}

/**
 * Strictly parses canonical markers on write. Rejects malformed markers, empty
 * id lists, non-UUID entries and blocks with more than three ids.
 */
export function parseReviewCaptureBlocks(
    content: string | null | undefined,
): ReviewCaptureBlock[] {
    if (!content) return [];

    const occurrences = [...content.matchAll(DATA_ATTRIBUTE_OCCURRENCE_PATTERN)]
        .length;
    const matches = [...content.matchAll(CANONICAL_BLOCK_PATTERN)];
    if (occurrences !== matches.length) {
        invalidMarker();
    }

    return matches.map((match) => {
        const rawIds = match[1] ?? "";
        if (rawIds.trim().length === 0) {
            invalidMarker(
                "Review capture block must contain at least one capture.",
            );
        }
        const ids = rawIds.split(",").map((entry) => entry.trim());
        if (ids.some((entry) => entry.length === 0)) {
            invalidMarker("Review capture block contains an empty capture id.");
        }
        if (ids.length > REVIEW_CAPTURE_MAX_PER_BLOCK) {
            invalidMarker(
                `Review capture blocks may reference at most ${REVIEW_CAPTURE_MAX_PER_BLOCK} captures.`,
            );
        }
        for (const captureId of ids) {
            if (!UUID_PATTERN.test(captureId)) {
                invalidMarker(
                    "Review capture block contains an invalid capture id.",
                );
            }
        }
        return { ids };
    });
}

/**
 * Validates markers for saving a review and returns the ordered unique capture ids.
 * Rejects duplicate ids and more than ten references across the whole review.
 */
export function validateReviewCaptureBlocks(
    content: string | null | undefined,
): string[] {
    const blocks = parseReviewCaptureBlocks(content);
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const block of blocks) {
        for (const captureId of block.ids) {
            const key = captureId.toLowerCase();
            if (seen.has(key)) {
                invalidMarker("Duplicate capture in review.");
            }
            seen.add(key);
            ids.push(captureId);
        }
    }
    if (ids.length > REVIEW_CAPTURE_MAX_PER_REVIEW) {
        invalidMarker(
            `A review may reference at most ${REVIEW_CAPTURE_MAX_PER_REVIEW} captures.`,
        );
    }
    return ids;
}

export const extractReviewCaptureIds = validateReviewCaptureBlocks;

/** Splits ordered capture ids into marker-sized blocks (three by default). */
export function chunkReviewCaptureIds(
    ids: readonly string[],
    size = REVIEW_CAPTURE_MAX_PER_BLOCK,
): string[][] {
    if (!Number.isInteger(size) || size < 1) {
        invalidMarker("Invalid review capture chunk size.");
    }
    const blocks: string[][] = [];
    for (let index = 0; index < ids.length; index += size) {
        blocks.push(ids.slice(index, index + size));
    }
    return blocks;
}

/** Builds the canonical empty marker block for one to three ordered capture ids. */
export function buildReviewCaptureMarker(ids: readonly string[]): string {
    if (ids.length === 0 || ids.length > REVIEW_CAPTURE_MAX_PER_BLOCK) {
        invalidMarker(
            `Review capture markers require between 1 and ${REVIEW_CAPTURE_MAX_PER_BLOCK} captures.`,
        );
    }
    const seen = new Set<string>();
    for (const captureId of ids) {
        if (!UUID_PATTERN.test(captureId)) {
            invalidMarker(
                "Review capture marker contains an invalid capture id.",
            );
        }
        const key = captureId.toLowerCase();
        if (seen.has(key)) {
            invalidMarker("Duplicate capture in review capture block.");
        }
        seen.add(key);
    }
    return `<div data-review-captures="${ids.join(",")}"></div>`;
}

/**
 * Maps ordered capture ids from content markers to hydrated capture entities/DTOs,
 * omitting missing ids while preserving content order.
 */
export function mapOrderedReviewCaptures<T extends { id: string }>(
    orderedIds: readonly string[],
    capturesById: ReadonlyMap<string, T>,
): T[] {
    const result: T[] = [];
    const seen = new Set<string>();
    for (const captureId of orderedIds) {
        const key = captureId.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const capture = capturesById.get(key) ?? capturesById.get(captureId);
        if (capture) result.push(capture);
    }
    return result;
}
