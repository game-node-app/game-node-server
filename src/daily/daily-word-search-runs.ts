import { DailyStatus, WORD_SEARCH_DIFFICULTIES } from "./daily.constants";
import type { WordSearchDifficulty } from "./daily.constants";
import type { DailyResult } from "./entity/daily-result.entity";

/** One difficulty's play of a day's word search. Dates are ISO strings. */
export interface WordSearchRun {
    guesses: number[];
    status: DailyStatus;
    /** Words found while in progress; elapsed seconds once won. */
    attempts: number;
    points: number;
    startedAt: string;
    finishedAt: string | null;
}

export type WordSearchRuns = Partial<
    Record<WordSearchDifficulty, WordSearchRun>
>;

/** A row's plays; rows saved before there were several hold theirs in the columns. */
export const wordSearchRuns = (row: DailyResult | null): WordSearchRuns => {
    if (!row) return {};
    if (row.runs) return { ...row.runs };
    if (!row.difficulty) return {};
    return {
        [row.difficulty]: {
            guesses: (row.guesses as (number | null)[]).filter(
                (id): id is number => id !== null,
            ),
            status: row.status,
            attempts: row.attempts,
            points: row.points ?? 0,
            startedAt: (row.createdAt ?? new Date()).toISOString(),
            finishedAt: row.finishedAt?.toISOString() ?? null,
        },
    };
};

/**
 * The single result a day counts as: every played difficulty adds its points,
 * while streaks, plays and wins still see one game.
 */
export const summarizeRuns = (
    runs: WordSearchRuns,
    primary: WordSearchDifficulty,
) => {
    const played = WORD_SEARCH_DIFFICULTIES.flatMap((difficulty) =>
        runs[difficulty] ? [{ difficulty, ...runs[difficulty] }] : [],
    );
    const firstWin = played
        .filter((run) => run.status === DailyStatus.WON)
        .sort((a, b) => a.finishedAt!.localeCompare(b.finishedAt!))[0];
    const shown = firstWin ?? { difficulty: primary, ...runs[primary]! };
    return {
        difficulty: shown.difficulty,
        guesses: shown.guesses,
        status: shown.status,
        attempts: shown.attempts,
        finishedAt: shown.finishedAt ? new Date(shown.finishedAt) : null,
        points: played.reduce((sum, run) => sum + run.points, 0),
    };
};
