import { igdbImageUrl } from "../guild/guild.constants";

export interface FeedImage {
    url?: string | null;
    width?: number | string | null;
    height?: number | string | null;
}

const ART_BOX_WIDTH = 1920;
const ART_BOX_HEIGHT = 1080;
const ARTWORK_MIN_SHARPNESS = 0.9;

function imageShape(image: FeedImage) {
    return {
        url: image.url ?? undefined,
        width: image.width == null ? undefined : Number(image.width) || 0,
        height: image.height == null ? undefined : Number(image.height) || 0,
    };
}

function sharpness(image: FeedImage) {
    const { width, height } = imageShape(image);
    if (!width || !height) return 0;
    const fit = Math.min(ART_BOX_WIDTH / width, ART_BOX_HEIGHT / height, 1);
    return Math.min(
        (width * fit) / ART_BOX_WIDTH,
        (height * fit) / ART_BOX_HEIGHT,
    );
}

function sharpest(images: FeedImage[]) {
    return [...images].sort((a, b) => sharpness(b) - sharpness(a))[0];
}

/**
 * Mirrors the client's `getGameArtUrl` + `getSizedImageUrl(..., FULL_HD)`:
 * the sharpest artwork if sharp enough, otherwise the sharpest artwork or
 * screenshot. Returns null when the game has no usable image.
 */
export function getReviewFeedFocusArtUrl(
    artworks: readonly FeedImage[],
    screenshots: readonly FeedImage[],
): string | null {
    const artwork = sharpest([...artworks]);
    const image =
        artwork && sharpness(artwork) >= ARTWORK_MIN_SHARPNESS
            ? artwork
            : sharpest([...artworks, ...screenshots]);
    const url = image?.url;
    if (!url) return null;
    return igdbImageUrl(url, "t_1080p");
}

/** Mirrors the client's `hasReviewContent`: media or visible text counts. */
export function hasReviewHtmlContent(content: string | null | undefined) {
    if (!content) return false;
    if (/<(img|iframe|video)\b/i.test(content)) return true;
    if (/\bdata-review-captures\s*=/i.test(content)) return true;
    const text = content
        .replace(/<[^>]*>/g, "")
        .replace(/&nbsp;|&#160;/gi, " ")
        .replace(/[\s\u200B-\u200D\uFEFF]+/g, "");
    return text.length > 0;
}
