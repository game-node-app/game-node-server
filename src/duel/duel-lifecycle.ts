/**
 * What every live duel shares (invite, start, presence, forfeit and clock), free
 * of framework and storage: every function changes the match it receives, as of
 * `now` (epoch milliseconds).
 */
export const DUEL_INVITE_MS = 5 * 60_000;
export const DUEL_COUNTDOWN_MS = 3_000;
export const DUEL_DISCONNECT_MS = 14_000;
/** Silence after which the opponent is told the walkover is coming, 10 s of it. */
export const DUEL_AWAY_MS = DUEL_DISCONNECT_MS - 10_000;
/** `lastSeenAt` is only rewritten this often. */
export const HEARTBEAT_MS = 2_000;

export type DuelStatus = "waiting" | "active" | "finished" | "cancelled";

export interface DuelSeat {
    userId: string;
    ready: boolean;
    lastSeenAt: number;
}

export interface DuelShell<Player extends DuelSeat = DuelSeat> {
    status: DuelStatus;
    createdAt: number;
    startsAt: number | null;
    finishedAt: number | null;
    winnerId: string | null;
    reason: string | null;
    /** The host first. */
    players: Player[];
}

export class DuelError extends Error {
    constructor(readonly code: string) {
        super(code);
    }
}

export const playerOf = <P extends DuelSeat>(
    match: DuelShell<P>,
    userId: string,
) => {
    const player = match.players.find((item) => item.userId === userId);
    if (!player) throw new DuelError("not-a-player");
    return player;
};

export const opponentOf = <P extends DuelSeat>(
    match: DuelShell<P>,
    userId: string,
) => match.players.find((item) => item.userId !== userId);

export const finish = <M extends DuelShell>(
    match: M,
    winnerId: string | null,
    reason: NonNullable<M["reason"]>,
    now: number,
) => {
    match.status = "finished";
    match.winnerId = winnerId;
    match.reason = reason;
    match.finishedAt = now;
};

/** The higher score wins; tied, whoever reached it first. Null on a draw. */
export const leaderOf = <P extends DuelSeat>(
    players: P[],
    score: (player: P) => number,
    scoredAt: (player: P) => number | null,
) => {
    const [first, second] = [...players].sort(
        (a, b) =>
            score(b) - score(a) ||
            (scoredAt(a) ?? Infinity) - (scoredAt(b) ?? Infinity),
    );
    const tied =
        second &&
        score(first) === score(second) &&
        scoredAt(first) === scoredAt(second);
    return tied ? null : first.userId;
};

/** Whether the clock or a walkover would change the match state right now. */
export const needsLifecycleTick = <M extends DuelShell>(
    match: M,
    viewerId: string | null,
    now: number,
    timeLimit: number,
): boolean => {
    if (match.status === "waiting")
        return now - match.createdAt >= DUEL_INVITE_MS;
    if (match.status !== "active") return false;
    if (now >= match.startsAt! + timeLimit) return true;
    const viewer = match.players.find((item) => item.userId === viewerId);
    const opponent = viewer && opponentOf(match, viewer.userId);
    return !!(
        opponent &&
        now - viewer.lastSeenAt < DUEL_DISCONNECT_MS &&
        now - opponent.lastSeenAt >= DUEL_DISCONNECT_MS
    );
};

/** Applies the invite expiry, the clock and the walkover, and records that `viewerId` is here. */
export const tickDuel = <M extends DuelShell>(
    match: M,
    viewerId: string | null,
    now: number,
    timeLimit: number,
    leader: () => string | null,
) => {
    if (match.status === "waiting") {
        if (now - match.createdAt >= DUEL_INVITE_MS) match.status = "cancelled";
    }
    const viewer = match.players.find((item) => item.userId === viewerId);
    if (match.status === "active") {
        // Only a player who never left can claim the other one did.
        const opponent = viewer && opponentOf(match, viewer.userId);
        if (now >= match.startsAt! + timeLimit)
            finish(match, leader(), "time" as NonNullable<M["reason"]>, now);
        else if (
            opponent &&
            now - viewer.lastSeenAt < DUEL_DISCONNECT_MS &&
            now - opponent.lastSeenAt >= DUEL_DISCONNECT_MS
        )
            finish(
                match,
                viewer.userId,
                "forfeit" as NonNullable<M["reason"]>,
                now,
            );
    }
    // An ended duel is read-only, however long its results stay open.
    const open = match.status === "waiting" || match.status === "active";
    if (open && viewer && now - viewer.lastSeenAt >= HEARTBEAT_MS)
        viewer.lastSeenAt = now;
};

export const joinDuel = <P extends DuelSeat>(
    match: DuelShell<P>,
    userId: string,
    newPlayer: () => P,
) => {
    if (match.players.some((item) => item.userId === userId)) return;
    if (match.status !== "waiting") throw new DuelError("closed");
    if (match.players.length > 1) throw new DuelError("full");
    match.players.push(newPlayer());
};

/** The match starts, after a countdown, once both players confirm. */
export const readyDuel = (match: DuelShell, userId: string, now: number) => {
    const player = playerOf(match, userId);
    if (match.status !== "waiting") return;
    player.ready = true;
    player.lastSeenAt = now;
    if (match.players.length === 2 && match.players.every((p) => p.ready)) {
        match.status = "active";
        match.startsAt = now + DUEL_COUNTDOWN_MS;
        for (const item of match.players) item.lastSeenAt = now;
    }
};

export const leaveDuel = (match: DuelShell, userId: string, now: number) => {
    playerOf(match, userId);
    if (match.status === "waiting") match.status = "cancelled";
    else if (match.status === "active")
        finish(match, opponentOf(match, userId)!.userId, "forfeit", now);
};

/** The player of a match that has started and not ended. */
export const runningPlayer = <P extends DuelSeat>(
    match: DuelShell<P>,
    userId: string,
    now: number,
) => {
    const player = playerOf(match, userId);
    if (match.status !== "active") throw new DuelError("closed");
    if (now < match.startsAt!) throw new DuelError("not-started");
    return player;
};

const isoOrNull = (value: number | null) =>
    value === null ? null : new Date(value).toISOString();

/** What every player of a duel may know about its lifecycle. */
export const lifecycleViewOf = <M extends DuelShell>(
    match: M,
    userId: string,
    now: number,
    timeLimit: number,
) => {
    const player = match.players.find((item) => item.userId === userId);
    const opponent = opponentOf(match, userId);
    return {
        status: match.status,
        serverTime: new Date(now).toISOString(),
        isHost: match.players[0].userId === userId,
        joined: !!player,
        ready: !!player?.ready,
        opponent:
            player && opponent
                ? {
                      userId: opponent.userId,
                      ready: opponent.ready,
                      /** When their absence hands the viewer the match. */
                      forfeitAt: isoOrNull(
                          match.status === "active" &&
                              now - opponent.lastSeenAt >= DUEL_AWAY_MS
                              ? opponent.lastSeenAt + DUEL_DISCONNECT_MS
                              : null,
                      ),
                  }
                : null,
        /** Someone else's seat is still open. */
        open: !player && match.status === "waiting" && match.players.length < 2,
        hostId: match.players[0].userId,
        /** When an unstarted invite lapses. */
        expiresAt: isoOrNull(
            match.status === "waiting"
                ? match.createdAt + DUEL_INVITE_MS
                : null,
        ),
        startsAt: isoOrNull(match.startsAt),
        endsAt: isoOrNull(
            match.startsAt === null ? null : match.startsAt + timeLimit,
        ),
        winnerId: match.winnerId,
        reason: match.reason as M["reason"],
    };
};
