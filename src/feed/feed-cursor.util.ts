import { BadRequestException } from "@nestjs/common";

export interface FeedCursorPosition {
    /** MySQL DATETIME(6) string (`YYYY-MM-DD HH:mm:ss.ffffff`). */
    createdAt: string;
    id: string;
}

export interface FeedCursor {
    version: 1;
    posts: FeedCursorPosition | null;
    captures: FeedCursorPosition | null;
}

export const EMPTY_FEED_CURSOR: FeedCursor = {
    version: 1,
    posts: null,
    captures: null,
};

const MAX_CURSOR_LENGTH = 1024;
const DATETIME_RE =
    /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?$/;
const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/** Real calendar components in MySQL's DATETIME(6) range (1000-9999), fraction up to 6 digits. */
export function isValidCursorDateTime(value: string): boolean {
    const match = DATETIME_RE.exec(value);
    if (!match) return false;
    const [year, month, day, hour, minute, second] = match
        .slice(1, 7)
        .map(Number);
    if (
        year < 1000 ||
        month < 1 ||
        month > 12 ||
        hour > 23 ||
        minute > 59 ||
        second > 59
    ) {
        return false;
    }
    const date = new Date(Date.UTC(2000, 0, 1));
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, 0);
    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day &&
        date.getUTCHours() === hour &&
        date.getUTCMinutes() === minute &&
        date.getUTCSeconds() === second
    );
}

function invalidCursor(): never {
    throw new BadRequestException("Invalid feed cursor.");
}

function parsePosition(value: unknown): FeedCursorPosition | null {
    if (value === null) return null;
    if (typeof value !== "object" || Array.isArray(value)) invalidCursor();
    const position = value as Record<string, unknown>;
    const keys = Object.keys(position);
    if (
        keys.length !== 2 ||
        !keys.includes("createdAt") ||
        !keys.includes("id") ||
        typeof position.createdAt !== "string" ||
        typeof position.id !== "string" ||
        !isValidCursorDateTime(position.createdAt) ||
        !ID_RE.test(position.id)
    ) {
        invalidCursor();
    }
    return { createdAt: position.createdAt, id: position.id };
}

export function encodeFeedCursor(cursor: FeedCursor): string {
    return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeFeedCursor(raw: string): FeedCursor {
    if (
        typeof raw !== "string" ||
        raw.length === 0 ||
        raw.length > MAX_CURSOR_LENGTH ||
        !/^[a-zA-Z0-9_-]+$/.test(raw)
    ) {
        invalidCursor();
    }
    let decoded: string;
    try {
        decoded = Buffer.from(raw, "base64url").toString("utf8");
    } catch {
        invalidCursor();
    }
    // Reject non-canonical base64url and tampered trailing bits.
    if (Buffer.from(decoded, "utf8").toString("base64url") !== raw) {
        invalidCursor();
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(decoded);
    } catch {
        invalidCursor();
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        invalidCursor();
    }
    const object = parsed as Record<string, unknown>;
    const keys = Object.keys(object);
    if (
        keys.length !== 3 ||
        !keys.includes("version") ||
        !keys.includes("posts") ||
        !keys.includes("captures") ||
        object.version !== 1
    ) {
        invalidCursor();
    }
    return {
        version: 1,
        posts: parsePosition(object.posts),
        captures: parsePosition(object.captures),
    };
}
