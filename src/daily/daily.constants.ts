/** Daily puzzles compete for ranking points; weekly challenges are separate. */
export type DailyPuzzleKind = "daily" | "weekly";

/** Practice rounds are temporary: older rows are deleted and read as missing. */
export const PRACTICE_ROUND_TTL_DAYS = 7;

export enum DailyMode {
    COVER = "cover",
    ARTWORK = "artwork",
    KEYWORDS = "keywords",
    SPECS = "specs",
    WORD_SEARCH = "word-search",
}

export enum DailyStatus {
    IN_PROGRESS = "in_progress",
    WON = "won",
    LOST = "lost",
}

export enum DailyGuessResult {
    CORRECT = "correct",
    FRANCHISE = "franchise",
    WRONG = "wrong",
    SKIPPED = "skipped",
}

export enum DailyMatch {
    MATCH = "match",
    PARTIAL = "partial",
    NONE = "none",
}

export const DAILY_MAX_ATTEMPTS: Record<DailyMode, number> = {
    [DailyMode.COVER]: 6,
    [DailyMode.ARTWORK]: 6,
    [DailyMode.KEYWORDS]: 6,
    [DailyMode.SPECS]: 10,
    [DailyMode.WORD_SEARCH]: 6,
};

/**
 * The modes a player must win on `date` to earn the completion bonus. The word search
 * counts from the day after its first puzzle: that day may already have had finishes
 * with four modes, and earlier days never had it.
 */
export const dailyCompletionModes = (
    date: string,
    firstWordSearch: string | null,
) =>
    Object.values(DailyMode).filter(
        (mode) =>
            mode !== DailyMode.WORD_SEARCH ||
            (firstWordSearch !== null && date > firstWordSearch),
    );

/** Elapsed-seconds ceilings for the 60/50/40/30/20-tenth tiers; >300s scores 10. */
export const WORD_SEARCH_TIME_BRACKETS = [60, 90, 120, 180, 300] as const;

export const WORD_SEARCH_DIFFICULTIES = ["easy", "medium", "hard"] as const;

export type WordSearchDifficulty = (typeof WORD_SEARCH_DIFFICULTIES)[number];

/** Points taken from the time score; a solved board is always worth at least 1. */
export const WORD_SEARCH_PENALTY: Record<WordSearchDifficulty, number> = {
    easy: 2,
    medium: 1,
    hard: 0,
};

/**
 * Ranking points in tenths (6 -> 60, 0.6 -> 6): 7 - attempts for the image/keyword modes,
 * 0.6 per remaining life for Specs, and time brackets (less the difficulty penalty) for Word Search.
 * Only a counted win scores.
 */
export const dailyPoints = (
    mode: DailyMode,
    status: DailyStatus,
    attempts: number,
    difficulty: WordSearchDifficulty = "hard",
) => {
    if (status !== DailyStatus.WON) return 0;
    if (mode === DailyMode.WORD_SEARCH) {
        const tier = WORD_SEARCH_TIME_BRACKETS.findIndex(
            (maxSeconds) => attempts <= maxSeconds,
        );
        const time = tier === -1 ? 1 : 6 - tier;
        return Math.max(1, time - WORD_SEARCH_PENALTY[difficulty]) * 10;
    }
    return (
        (mode === DailyMode.SPECS ? 6 : 10) *
        (DAILY_MAX_ATTEMPTS[mode] + 1 - attempts)
    );
};

export interface DailyCoverLevel {
    /** Fraction of the source dimensions kept in the zoomed crop (0..1]. */
    crop: number;
    /** Desaturate early clues so iconic color palettes don't give the cover away immediately. */
    grayscale?: boolean;
    /** Target distance from visual center (0.5, 0.43), progressing from outer edge inward. */
    targetDist: number;
    /** Minimum distance from previously picked crop centers so each clue shows a different area. */
    minDist: number;
}

/** Cover reveal levels: 6 distinct fixed-zoom crops moving edge -> center, L1-L2 in grayscale. */
export const DAILY_COVER_LEVELS: readonly DailyCoverLevel[] = [
    { crop: 0.18, grayscale: true, targetDist: 0.39, minDist: 0.26 },
    { crop: 0.18, grayscale: true, targetDist: 0.35, minDist: 0.25 },
    { crop: 0.18, targetDist: 0.27, minDist: 0.24 },
    { crop: 0.18, targetDist: 0.23, minDist: 0.22 },
    { crop: 0.18, targetDist: 0.14, minDist: 0.2 },
    { crop: 0.18, targetDist: 0.07, minDist: 0.18 },
];

/** Artwork reveal levels: clean macro zoom-out with no blur. */
export const DAILY_ARTWORK_CROPS: readonly number[] = [
    0.12, 0.19, 0.28, 0.42, 0.6, 0.8,
];

export const DAILY_IMAGE_LEVEL_COUNT = DAILY_COVER_LEVELS.length;

export const DAILY_TIME_ZONE = "America/Sao_Paulo";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Rounds created before this instant are past their lifetime. */
export const practiceRoundsCutoff = (now = new Date()) =>
    new Date(now.getTime() - PRACTICE_ROUND_TTL_DAYS * DAY_MS);

/** Today's puzzle date ("YYYY-MM-DD") in São Paulo. */
export const dailyToday = (now = new Date()) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: DAILY_TIME_ZONE }).format(now);

export const addDays = (date: string, days: number) =>
    new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
        .toISOString()
        .slice(0, 10);

/** Monday of the São Paulo week containing `date` ("YYYY-MM-DD"). */
export const mondayOf = (date: string) =>
    addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

// shortcut: fixed UTC-3 offset (Brazil has had no DST since 2019), derive the offset from DAILY_TIME_ZONE if DST returns
export const dailyNextResetAt = (today: string) =>
    new Date(`${addDays(today, 1)}T00:00:00-03:00`).toISOString();
