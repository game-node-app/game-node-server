import { BadRequestException } from "@nestjs/common";

export interface ReviewFeedCursor {
    createdAt: string;
    id: string;
}

const CURSOR_DATETIME_RE =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/;
const CURSOR_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const CURSOR_TOKEN_RE = /^[A-Za-z0-9_-]+$/;

export const encodeReviewFeedCursor = ({
    createdAt,
    id,
}: ReviewFeedCursor): string =>
    Buffer.from(`${createdAt}|${id}`, "utf8").toString("base64url");

export const decodeReviewFeedCursor = (raw: string): ReviewFeedCursor => {
    const token = raw.trim();
    if (
        token.length === 0 ||
        token.length > 256 ||
        !CURSOR_TOKEN_RE.test(token)
    ) {
        throw new BadRequestException("Invalid feed cursor.");
    }
    const decoded = Buffer.from(token, "base64url").toString("utf8");
    const parts = decoded.split("|");
    if (parts.length !== 2) {
        throw new BadRequestException("Invalid feed cursor.");
    }
    const [createdAt, id] = parts;
    if (
        !CURSOR_DATETIME_RE.test(createdAt) ||
        !CURSOR_ID_RE.test(id) ||
        Number.isNaN(Date.parse(`${createdAt.replace(" ", "T")}Z`))
    ) {
        throw new BadRequestException("Invalid feed cursor.");
    }
    return { createdAt, id };
};

export interface ReviewRatingCursor {
    rating: number;
    createdAt: string;
    id: string;
}

const CURSOR_RATING_RE = /^\d+(?:\.\d+)?$/;

export const encodeReviewRatingCursor = ({
    rating,
    createdAt,
    id,
}: ReviewRatingCursor): string =>
    Buffer.from(`${rating}|${createdAt}|${id}`, "utf8").toString("base64url");

export const decodeReviewRatingCursor = (raw: string): ReviewRatingCursor => {
    const token = raw.trim();
    if (
        token.length === 0 ||
        token.length > 256 ||
        !CURSOR_TOKEN_RE.test(token)
    ) {
        throw new BadRequestException("Invalid feed cursor.");
    }
    const decoded = Buffer.from(token, "base64url").toString("utf8");
    const parts = decoded.split("|");
    if (parts.length !== 3) {
        throw new BadRequestException("Invalid feed cursor.");
    }
    const [ratingRaw, createdAt, id] = parts;
    const rating = Number(ratingRaw);
    if (
        !CURSOR_RATING_RE.test(ratingRaw) ||
        !Number.isFinite(rating) ||
        rating < 0 ||
        rating > 5 ||
        !CURSOR_DATETIME_RE.test(createdAt) ||
        !CURSOR_ID_RE.test(id) ||
        Number.isNaN(Date.parse(`${createdAt.replace(" ", "T")}Z`))
    ) {
        throw new BadRequestException("Invalid feed cursor.");
    }
    return { rating, createdAt, id };
};
