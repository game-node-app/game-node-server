import { BadRequestException } from "@nestjs/common";
import { hasVisibleText } from "../translation/translation.text";

export const POST_MAX_CAPTURES = 10;

const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_TAG_PATTERN = /<img(?:\s|\/|>)/i;

/** Posts take images only as captures. */
export function assertNoPostImages(content: string): void {
    if (IMAGE_TAG_PATTERN.test(content)) {
        throw new BadRequestException(
            "Posts do not accept embedded images. Attach captures instead.",
        );
    }
}

/**
 * Whether a stored post has something to show. Posts from before captures can
 * have only an embedded image.
 */
export function hasPostContent(
    content: string | null | undefined,
    captureCount: number,
): boolean {
    if (captureCount > 0) return true;
    if (!content) return false;
    return IMAGE_TAG_PATTERN.test(content) || hasVisibleText(content);
}

/** Validates ordered post capture ids; duplicates compare case-insensitively. */
export function validatePostCaptureIds(
    captureIds: readonly string[] | undefined,
): string[] {
    const ids = captureIds ?? [];
    if (ids.length > POST_MAX_CAPTURES) {
        throw new BadRequestException(
            `A post may reference at most ${POST_MAX_CAPTURES} captures.`,
        );
    }
    const seen = new Set<string>();
    for (const captureId of ids) {
        if (typeof captureId !== "string" || !UUID_PATTERN.test(captureId)) {
            throw new BadRequestException(
                "Post capture list contains an invalid capture id.",
            );
        }
        const key = captureId.toLowerCase();
        if (seen.has(key)) {
            throw new BadRequestException("Duplicate capture in post.");
        }
        seen.add(key);
    }
    return [...ids];
}
