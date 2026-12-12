/**
 * Pure selection helpers for the "What to play?" picker: mood -> IGDB ids, playtime buckets,
 * the weighted draw, the library/outside-the-library pool choice and the seeded (per user,
 * per UTC day) random used by the daily picks.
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
 * Signals the picker scores a game with. They mirror the recognition score the
 * Daily pool already ranks games by (`daily-pool.service.ts`): IGDB rating
 * counts, how many libraries own the game and time-to-beat submissions. Their
 * caps keep a single signal from dominating.
 */
export type PickerQualitySignals = {
    totalRating?: number | null;
    ratingCount?: number | null;
    ownersCount?: number | null;
    ttbSubmitCount?: number | null;
};

/** A game with no signal at all still keeps a small chance of being picked. */
const PICKER_QUALITY_FLOOR = 0.25;
const PICKER_RATING_COUNT_SATURATION = 5_000;
const PICKER_OWNERS_SATURATION = 15;
const PICKER_TTB_SUBMITS_SATURATION = 30;
/** Queue time is worth up to 160% extra after two years; it cannot carry a no-signal game. */
const PICKER_QUEUE_STEP_DAYS = 180;
const PICKER_QUEUE_MAX_STEPS = 4;
const PICKER_QUEUE_BONUS = 0.4;
/** A game the user already proved to like (similar to a 4+ review) draws twice as often. */
const PICKER_AFFINITY_MULTIPLIER = 2;
/**
 * The quality score is squared before drawing. It keeps every game eligible
 * (no hard floor) while sharply preferring known, well-rated games over
 * no-signal ones: a 0.25-floor game vs a 3.65 one goes from 15x to 213x apart.
 */
const PICKER_QUALITY_EXPONENT = 2;

function cappedRatio(
    value: number | null | undefined,
    saturation: number,
): number {
    return Math.min(Math.max(Number(value ?? 0), 0), saturation) / saturation;
}

function ratingCountScore(signals: PickerQualitySignals): number {
    const count = Math.max(Number(signals.ratingCount ?? 0), 0);
    // Logarithmic, so 5,000 ratings is the ceiling and a 100-rating game is still recognized.
    return (
        Math.min(
            Math.log1p(count) / Math.log1p(PICKER_RATING_COUNT_SATURATION),
            1,
        ) * 1.2
    );
}

function ratingTierBonus(rating: number | null | undefined): number {
    if (rating === null || rating === undefined) return 0;
    if (rating >= 85) return 0.8;
    if (rating >= 80) return 0.55;
    if (rating >= 75) return 0.3;
    return 0;
}

/**
 * Popularity and relevance of a planned game: IGDB rating count, owners, TTB
 * submissions and the IGDB rating tier. Sits around 0.25 (no signal) to ~3.65
 * (a well-rated, popular game), so the popularity/relevance signal outweighs
 * the queue-time bonus instead of the other way around.
 */
export function pickerQuality(signals: PickerQualitySignals): number {
    return (
        PICKER_QUALITY_FLOOR +
        ratingCountScore(signals) +
        cappedRatio(signals.ownersCount, PICKER_OWNERS_SATURATION) * 0.9 +
        cappedRatio(signals.ttbSubmitCount, PICKER_TTB_SUBMITS_SATURATION) *
            0.5 +
        ratingTierBonus(signals.totalRating)
    );
}

/** Quality used by the draws: the recognition score squared (see the exponent). */
export function pickerDrawQuality(signals: PickerQualitySignals): number {
    return pickerQuality(signals) ** PICKER_QUALITY_EXPONENT;
}

/**
 * Draw weight: quality boosted by time in queue (up to 2.6x, saturating at two
 * years) and doubled for affinity. A low-rated, unknown game can no longer beat
 * a well-rated, popular one just for being old. A game outside the library has
 * no queue time (`plannedAt` null), so it only gets the quality score.
 */
export function pickerWeight(
    signals: PickerQualitySignals & { plannedAt: Date | null },
    hasAffinity: boolean,
    now: Date = new Date(),
): number {
    const daysInQueue =
        signals.plannedAt === null
            ? 0
            : Math.max(
                  0,
                  (now.getTime() - signals.plannedAt.getTime()) / MS_PER_DAY,
              );
    const queueMultiplier =
        1 +
        Math.min(daysInQueue / PICKER_QUEUE_STEP_DAYS, PICKER_QUEUE_MAX_STEPS) *
            PICKER_QUEUE_BONUS;
    return (
        pickerDrawQuality(signals) *
        queueMultiplier *
        (hasAffinity ? PICKER_AFFINITY_MULTIPLIER : 1)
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

/**
 * Indexes of the `window` entries queued longest. Ties on `plannedAt` break by
 * `scores` (best first) when given, then by `gameId`.
 */
export function longestQueuedIndexes(
    entries: Array<{ plannedAt: Date; gameId: number }>,
    window: number = PICKER_DAILY_QUEUED_WINDOW,
    scores?: number[],
): number[] {
    return entries
        .map((_, index) => index)
        .sort(
            (a, b) =>
                entries[a].plannedAt.getTime() -
                    entries[b].plannedAt.getTime() ||
                (scores ? scores[b] - scores[a] : 0) ||
                entries[a].gameId - entries[b].gameId,
        )
        .slice(0, Math.max(0, window));
}

/**
 * One of the `window` longest-queued entries, drawn with `weights` (quality,
 * not queue time) from the seeded daily random, so the card keeps the "longest
 * in the queue" framing but favors relevant games inside that window instead of
 * picking an obscure one uniformly.
 */
export function pickLongestQueuedIndex(
    entries: Array<{ plannedAt: Date; gameId: number }>,
    weights: number[],
    random: () => number,
    window: number = PICKER_DAILY_QUEUED_WINDOW,
): number | undefined {
    const oldest = longestQueuedIndexes(entries, window, weights);
    if (oldest.length === 0) return undefined;
    const position = weightedRandomIndex(
        oldest.map((index) => Math.max(weights[index] ?? 0, Number.EPSILON)),
        random,
    );
    return oldest[position];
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

export type PickerPool = "library" | "external";

/**
 * `draw` picks a pool first, 50/50 when both have candidates; an empty pool is
 * skipped instead of halving the chance of the only one that can answer.
 */
export function choosePickerPool(
    librarySize: number,
    externalSize: number,
    random: () => number = Math.random,
): PickerPool | null {
    if (librarySize === 0) return externalSize === 0 ? null : "external";
    if (externalSize === 0) return "library";
    return random() < 0.5 ? "library" : "external";
}

/**
 * `duel` slots: half per pool, and the pool that cannot fill its half gives the
 * remaining slots to the other, never exceeding `size`.
 */
export function pickerDuelSlots(
    librarySize: number,
    externalSize: number,
    size: number,
): { library: number; external: number } {
    const library = Math.min(librarySize, Math.ceil(size / 2));
    const external = Math.min(externalSize, size - library);
    const fill = size - library - external;
    const libraryFill = Math.min(librarySize - library, fill);

    return {
        library: library + libraryFill,
        external:
            external + Math.min(externalSize - external, fill - libraryFill),
    };
}

/** In place, because the duel client pairs consecutive items. */
export function shuffleInPlace<T>(
    items: T[],
    random: () => number = Math.random,
): T[] {
    for (let index = items.length - 1; index > 0; index--) {
        const swap = Math.floor(random() * (index + 1));
        [items[index], items[swap]] = [items[swap], items[index]];
    }
    return items;
}
