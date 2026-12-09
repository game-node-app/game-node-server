/**
 * Pure selection helpers for the "What to play?" picker: mood -> IGDB ids, playtime buckets,
 * the weighted draw and the seeded (per user, per UTC day) random used by the daily picks.
 */

/** IGDB genre/theme ids, verified against the catalog's `game_genre`/`game_theme` tables. */
export const PICKER_MOOD_IDS: Record<
    "relax" | "story" | "challenge" | "action",
    { genreIds: number[]; themeIds: number[] }
> = {
    relax: {
        genreIds: [9, 13, 2, 7, 35], // Puzzle, Simulator, Point-and-click, Music, Card & Board
        themeIds: [],
    },
    story: {
        genreIds: [12, 31, 34], // RPG, Adventure, Visual Novel
        themeIds: [31, 43], // Drama, Mystery
    },
    challenge: {
        genreIds: [11, 15, 16, 24, 4], // RTS, Strategy, TBS, Tactical, Fighting
        themeIds: [],
    },
    action: {
        genreIds: [5, 25, 10, 33], // Shooter, Hack and slash, Racing, Arcade
        themeIds: [1], // Action
    },
};

export const PICKER_PLAYTIME_SHORT_MAX_SECONDS = 10 * 3_600;
export const PICKER_PLAYTIME_MEDIUM_MAX_SECONDS = 30 * 3_600;
/** A daily "short session" suggestion never exceeds this. */
export const PICKER_DAILY_SHORT_SESSION_MAX_SECONDS = 15 * 3_600;
/** The daily "longest queued" slot draws from the N oldest games, so it can change each day. */
export const PICKER_DAILY_QUEUED_WINDOW = 10;
export const PICKER_DAILY_KINDS = [
    "short_session",
    "longest_queued",
    "matches_you",
] as const;

/** Unknown TTB (null) only matches "any". */
export function fitsPlaytime(
    mainSeconds: number | null,
    playtime: "short" | "medium" | "long",
): boolean {
    if (mainSeconds === null) return false;
    switch (playtime) {
        case "short":
            return mainSeconds <= PICKER_PLAYTIME_SHORT_MAX_SECONDS;
        case "medium":
            return (
                mainSeconds > PICKER_PLAYTIME_SHORT_MAX_SECONDS &&
                mainSeconds < PICKER_PLAYTIME_MEDIUM_MAX_SECONDS
            );
        case "long":
            return mainSeconds >= PICKER_PLAYTIME_MEDIUM_MAX_SECONDS;
    }
}

const MS_PER_DAY = 86_400_000;

/**
 * 1 + up to 4 for time in queue (saturates at 2 years) + 2 for affinity + the catalog rating.
 */
export function pickerWeight(
    plannedAt: Date,
    totalRating: number | null | undefined,
    hasAffinity: boolean,
    now: Date = new Date(),
): number {
    const daysInQueue = Math.max(
        0,
        (now.getTime() - plannedAt.getTime()) / MS_PER_DAY,
    );
    return (
        1 +
        Math.min(daysInQueue / 180, 4) +
        (hasAffinity ? 2 : 0) +
        (totalRating ?? 0) / 100
    );
}

/** FNV-1a, so the same user and UTC day always seed the same picks. */
export function hashSeed(value: string): number {
    let hash = 0x811c9dc5;
    for (let index = 0; index < value.length; index++) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
}

/** mulberry32: small, fast, and stable across Node versions (unlike Math.random). */
export function createSeededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let value = state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
    };
}

/** Index drawn proportionally to `weights`; weights must be positive. */
export function weightedRandomIndex(
    weights: number[],
    random: () => number = Math.random,
): number {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let threshold = random() * total;
    for (let index = 0; index < weights.length; index++) {
        threshold -= weights[index];
        if (threshold <= 0) return index;
    }
    return weights.length - 1;
}

/** Indexes of the `window` entries queued longest; `gameId` breaks `plannedAt` ties. */
export function longestQueuedIndexes(
    entries: Array<{ plannedAt: Date; gameId: number }>,
    window: number = PICKER_DAILY_QUEUED_WINDOW,
): number[] {
    return entries
        .map((_, index) => index)
        .sort(
            (a, b) =>
                entries[a].plannedAt.getTime() -
                    entries[b].plannedAt.getTime() ||
                entries[a].gameId - entries[b].gameId,
        )
        .slice(0, Math.max(0, window));
}

/** One of the `window` longest-queued entries, drawn from the seeded daily random. */
export function pickLongestQueuedIndex(
    entries: Array<{ plannedAt: Date; gameId: number }>,
    random: () => number,
    window: number = PICKER_DAILY_QUEUED_WINDOW,
): number | undefined {
    const oldest = longestQueuedIndexes(entries, window);
    if (oldest.length === 0) return undefined;
    return oldest[Math.floor(random() * oldest.length)];
}

/** `count` distinct indexes, drawn without replacement and proportionally to `weights`. */
export function weightedRandomIndexes(
    weights: number[],
    count: number,
    random: () => number = Math.random,
): number[] {
    const remaining = weights.map((_, index) => index);
    const picked: number[] = [];
    while (picked.length < count && remaining.length > 0) {
        const position = weightedRandomIndex(
            remaining.map((index) => weights[index]),
            random,
        );
        picked.push(remaining[position]);
        remaining.splice(position, 1);
    }
    return picked;
}
