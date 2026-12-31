/**
 * A race over the same games: each player advances alone, and the one who solves
 * more of them wins. Free of framework and storage.
 */
import { DailyMode, DailyStatus } from "../daily/daily.constants";
import type { DailyEvaluation } from "../daily/daily-evaluator";
import type { DailyAnswerDto } from "../daily/dto/daily-response.dto";
import type { DailyPuzzleMeta } from "../daily/entity/daily-puzzle.entity";
import {
    DuelError,
    finish,
    joinDuel,
    leaderOf,
    runningPlayer,
    tickDuel,
} from "../duel/duel-lifecycle";
import type { DuelSeat, DuelShell } from "../duel/duel-lifecycle";

export const DAILY_DUEL_MODES = [
    DailyMode.COVER,
    DailyMode.ARTWORK,
    DailyMode.KEYWORDS,
    DailyMode.SPECS,
] as const;
export type DailyDuelMode = (typeof DAILY_DUEL_MODES)[number];

/** Specs takes up to ten guesses a game, so its duel is a best of three. */
export const DAILY_DUEL_ROUNDS: Record<DailyDuelMode, number> = {
    [DailyMode.COVER]: 5,
    [DailyMode.ARTWORK]: 5,
    [DailyMode.KEYWORDS]: 5,
    [DailyMode.SPECS]: 3,
};

export const DAILY_DUEL_TIME_MS: Record<DailyDuelMode, number> = {
    [DailyMode.COVER]: 5 * 60_000,
    [DailyMode.ARTWORK]: 5 * 60_000,
    [DailyMode.KEYWORDS]: 5 * 60_000,
    [DailyMode.SPECS]: 10 * 60_000,
};

/** One game of the duel, the same for both players. */
export interface DailyDuelGame {
    gameId: number;
    meta: DailyPuzzleMeta;
    answer: DailyAnswerDto;
    /** The evaluation before any guess. */
    opening: DailyEvaluation;
}

/** One player's progress on one game, kept evaluated so polling reads no games. */
export interface DailyDuelRound {
    guesses: (number | null)[];
    hintAt: number | null;
    evaluation: DailyEvaluation;
}

export interface DailyDuelPlayer extends DuelSeat {
    /** The games started, in order: all but the last are over. */
    rounds: DailyDuelRound[];
    lastSolvedAt: number | null;
}

export type DailyDuelReason = "solved" | "time" | "forfeit";

export interface DailyDuelMatch extends DuelShell<DailyDuelPlayer> {
    reason: DailyDuelReason | null;
    mode: DailyDuelMode;
    games: DailyDuelGame[];
}

export const newPlayer = (userId: string, now: number): DailyDuelPlayer => ({
    userId,
    ready: false,
    lastSeenAt: now,
    rounds: [],
    lastSolvedAt: null,
});

export const createMatch = (
    hostId: string,
    mode: DailyDuelMode,
    games: DailyDuelGame[],
    now: number,
): DailyDuelMatch => ({
    status: "waiting",
    createdAt: now,
    startsAt: null,
    finishedAt: null,
    winnerId: null,
    reason: null,
    mode,
    games,
    players: [newPlayer(hostId, now)],
});

export const join = (match: DailyDuelMatch, userId: string, now: number) =>
    joinDuel(match, userId, () => newPlayer(userId, now));

const isOver = (round: DailyDuelRound) =>
    round.evaluation.status !== DailyStatus.IN_PROGRESS;

export const solvedBy = (player: DailyDuelPlayer) =>
    player.rounds.filter((round) => round.evaluation.status === DailyStatus.WON)
        .length;

const finishedRounds = (player: DailyDuelPlayer) =>
    player.rounds.filter(isOver).length;

const leader = (match: DailyDuelMatch) =>
    leaderOf(match.players, solvedBy, (player) => player.lastSolvedAt);

export const tick = (
    match: DailyDuelMatch,
    viewerId: string | null,
    now: number,
) =>
    tickDuel(match, viewerId, now, DAILY_DUEL_TIME_MS[match.mode], () =>
        leader(match),
    );

/** The game the player is on, or `null` once they played them all. */
export const currentRound = (
    match: DailyDuelMatch,
    player: DailyDuelPlayer,
): { index: number; round: DailyDuelRound } | null => {
    const index = finishedRounds(player);
    const game = match.games[index];
    if (!game) return null;
    return {
        index,
        round: player.rounds[index] ?? {
            guesses: [],
            hintAt: null,
            evaluation: game.opening,
        },
    };
};

/** The match ends once the one behind can no longer overtake, or nobody can play. */
const decide = (match: DailyDuelMatch, now: number) => {
    const total = match.games.length;
    const left = (player: DailyDuelPlayer) => total - finishedRounds(player);
    const winnerId = leader(match);
    const decided = match.players.some(
        (player) =>
            player.userId === winnerId &&
            match.players.every(
                (other) =>
                    other === player ||
                    solvedBy(other) + left(other) <= solvedBy(player),
            ),
    );
    if (decided || match.players.every((player) => !left(player)))
        finish(match, winnerId, "solved", now);
};

/**
 * Saves a play evaluated outside the lock. `seen` is the progress it was
 * evaluated from: a play that lost the race to another one is refused.
 */
export const play = (
    match: DailyDuelMatch,
    userId: string,
    seen: { index: number; round: DailyDuelRound },
    next: DailyDuelRound,
    now: number,
) => {
    const player = runningPlayer(match, userId, now);
    const current = currentRound(match, player);
    if (
        !current ||
        current.index !== seen.index ||
        current.round.guesses.length !== seen.round.guesses.length ||
        current.round.hintAt !== seen.round.hintAt
    )
        throw new DuelError("stale");
    player.rounds[current.index] = next;
    if (next.evaluation.status === DailyStatus.WON) player.lastSolvedAt = now;
    decide(match, now);
};
