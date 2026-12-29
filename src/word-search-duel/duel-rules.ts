/**
 * The rules of a word search duel, free of framework and storage: every function
 * changes the `DuelMatch` it receives, as of `now` (epoch milliseconds).
 */
import { MIN_LETTERS } from "../daily/daily-word-search";
import { layOutBoard, placementOf, shuffled } from "./duel-board";
import type {
    DuelBoard,
    DuelDifficulty,
    DuelLevel,
    Random,
} from "./duel-board";

export const DUEL_INVITE_MS = 5 * 60_000;
export const DUEL_COUNTDOWN_MS = 3_000;
/** By grid side: more words, more time. */
const TIME_LIMITS: Record<number, number> = {
    8: 5 * 60_000,
    10: 6 * 60_000,
    12: 7 * 60_000,
};
export const timeLimitOf = (match: Pick<DuelMatch, "board">) =>
    TIME_LIMITS[match.board.rows.length];
export const DUEL_DISCONNECT_MS = 14_000;
/** Silence after which the opponent is told the walkover is coming, 10 s of it. */
export const DUEL_AWAY_MS = DUEL_DISCONNECT_MS - 10_000;
export const DUEL_HAND_LIMIT = 2;
export const DUEL_COOLDOWN_MS = 8_000;
export const DUEL_IMMUNITY_MS = 5_000;
/** Warning before an effect starts, which also covers the polling delay. */
export const DUEL_WARNING_MS = 1_000;
/** How far behind, in words, a player draws from the deck one level up. */
export const DUEL_COMEBACK_GAP = 2;
/** `lastSeenAt` is only rewritten this often. */
const HEARTBEAT_MS = 2_000;

export const DUEL_CARDS = [
    "fog",
    "hint",
    "freeze",
    "blank",
    "shield",
    "shuffle",
    "antidote",
    "compass",
    "spin",
    "mirror",
] as const;
export type DuelCard = (typeof DUEL_CARDS)[number];

/** Each match deals `DUEL_DECK_SIZE` cards out of each pool, so matches differ. */
export const DUEL_DECKS: Record<DuelLevel, DuelCard[]> = {
    easy: ["fog", "fog", "hint", "antidote"],
    medium: ["freeze", "blank", "shield", "compass", "spin"],
    hard: ["shuffle", "freeze", "blank", "mirror", "spin"],
};
export const DUEL_DECK_SIZE = 3;

export const DUEL_EFFECT_MS = {
    fog: 5_000,
    freeze: 3_000,
    blank: 10_000,
    shuffle: 0,
    spin: 8_000,
} as const;

export type DuelEffectCard = keyof typeof DUEL_EFFECT_MS;

export interface DuelEffect {
    card: DuelEffectCard;
    from: number;
    until: number;
    /** Fog: the quarter of the grid it covers, 0 to 3. */
    quadrant?: number;
    /** Shuffle: whether the words have already moved. */
    applied?: boolean;
    /** The viewer's own attack, sent back by a mirror. */
    reflected?: boolean;
}

export interface DuelPlayer {
    userId: string;
    ready: boolean;
    lastSeenAt: number;
    /** Each player's own copy: a shuffle moves only its words. */
    board: DuelBoard;
    /** Indexes of `board.words`. */
    found: number[];
    lastFoundAt: number | null;
    hand: DuelCard[];
    decks: Record<DuelLevel, DuelCard[]>;
    lastCard: DuelCard | null;
    cooldownUntil: number;
    effect: DuelEffect | null;
    shielded: boolean;
    /** When the shield last stopped a power. */
    blockedAt: number | null;
    /** Words whose first letter a hint revealed. */
    hints: number[];
    /** Words whose first cell a compass lit. */
    located?: number[];
    /** Sends the next attack back. */
    mirrored?: boolean;
    /** When the mirror last did. */
    reflectedAt?: number | null;
    /** Wrong lines since the last word found. */
    misses?: number;
    /** No line is read before this. */
    penaltyUntil?: number;
}

export type DuelStatus = "waiting" | "active" | "finished" | "cancelled";
export type DuelReason = "words" | "time" | "forfeit";

export interface DuelMatch {
    status: DuelStatus;
    createdAt: number;
    startsAt: number | null;
    finishedAt: number | null;
    winnerId: string | null;
    reason: DuelReason | null;
    theme: string | null;
    difficulty?: DuelDifficulty;
    board: DuelBoard;
    /** The same deck order for every player. */
    decks: Record<DuelLevel, DuelCard[]>;
    players: DuelPlayer[];
}

export type DuelErrorCode =
    | "not-a-player"
    | "full"
    | "closed"
    | "not-started"
    | "frozen"
    | "no-card"
    | "discard-first"
    | "cooling-down"
    | "penalized"
    | "protected"
    | "no-hint"
    | "no-target"
    | "no-effect"
    | "shield-up";

export class DuelError extends Error {
    constructor(readonly code: DuelErrorCode) {
        super(code);
    }
}

const newPlayer = (
    match: Pick<DuelMatch, "board" | "decks">,
    userId: string,
    now: number,
): DuelPlayer => ({
    userId,
    ready: false,
    lastSeenAt: now,
    board: structuredClone(match.board),
    found: [],
    lastFoundAt: null,
    hand: [],
    decks: structuredClone(match.decks),
    lastCard: null,
    cooldownUntil: 0,
    effect: null,
    shielded: false,
    blockedAt: null,
    hints: [],
    located: [],
    mirrored: false,
    reflectedAt: null,
});

export const createMatch = (
    hostId: string,
    board: DuelBoard,
    theme: string | null,
    now: number,
    random: Random,
    difficulty: DuelDifficulty = "medium",
): DuelMatch => {
    const deal = (level: DuelLevel) =>
        shuffled(DUEL_DECKS[level], random).slice(0, DUEL_DECK_SIZE);
    const decks = {
        easy: deal("easy"),
        medium: deal("medium"),
        hard: deal("hard"),
    };
    const match: DuelMatch = {
        status: "waiting",
        createdAt: now,
        startsAt: null,
        finishedAt: null,
        winnerId: null,
        reason: null,
        theme,
        difficulty,
        board,
        decks,
        players: [],
    };
    match.players.push(newPlayer(match, hostId, now));
    return match;
};

const playerOf = (match: DuelMatch, userId: string) => {
    const player = match.players.find((item) => item.userId === userId);
    if (!player) throw new DuelError("not-a-player");
    return player;
};

const opponentOf = (match: DuelMatch, userId: string) =>
    match.players.find((item) => item.userId !== userId);

const finish = (
    match: DuelMatch,
    winnerId: string | null,
    reason: DuelReason,
    now: number,
) => {
    match.status = "finished";
    match.winnerId = winnerId;
    match.reason = reason;
    match.finishedAt = now;
};

/** More words wins; tied, whoever reached that count first. */
const leader = (match: DuelMatch) => {
    const [first, second] = [...match.players].sort(
        (a, b) =>
            b.found.length - a.found.length ||
            (a.lastFoundAt ?? Infinity) - (b.lastFoundAt ?? Infinity),
    );
    const tied =
        second &&
        first.found.length === second.found.length &&
        first.lastFoundAt === second.lastFoundAt;
    return tied ? null : first.userId;
};

const moveWords = (player: DuelPlayer, random: Random) => {
    const board = layOutBoard(
        player.board.words,
        player.board.rows.length,
        random,
        new Set(player.found),
    );
    // Keeping the board is better than breaking it.
    if (board) player.board = board;
};

/** Applies everything that time alone decides, and records that `viewerId` is here. */
export const tick = (
    match: DuelMatch,
    viewerId: string | null,
    now: number,
    random: Random,
) => {
    if (match.status === "waiting") {
        if (now - match.createdAt >= DUEL_INVITE_MS) match.status = "cancelled";
    }
    const viewer = match.players.find((item) => item.userId === viewerId);
    if (match.status === "active") {
        for (const player of match.players) {
            const effect = player.effect;
            if (
                effect?.card === "shuffle" &&
                !effect.applied &&
                now >= effect.from
            ) {
                moveWords(player, random);
                effect.applied = true;
            }
        }
        // Only a player who never left can claim the other one did.
        const opponent = viewer && opponentOf(match, viewer.userId);
        if (now >= match.startsAt! + timeLimitOf(match))
            finish(match, leader(match), "time", now);
        else if (
            opponent &&
            now - viewer.lastSeenAt < DUEL_DISCONNECT_MS &&
            now - opponent.lastSeenAt >= DUEL_DISCONNECT_MS
        )
            finish(match, viewer.userId, "forfeit", now);
    }
    // An ended duel is read-only, however long its results stay open.
    const open = match.status === "waiting" || match.status === "active";
    if (open && viewer && now - viewer.lastSeenAt >= HEARTBEAT_MS)
        viewer.lastSeenAt = now;
};

export const join = (match: DuelMatch, userId: string, now: number) => {
    if (match.players.some((item) => item.userId === userId)) return;
    if (match.status !== "waiting") throw new DuelError("closed");
    if (match.players.length > 1) throw new DuelError("full");
    match.players.push(newPlayer(match, userId, now));
};

/** The match starts, after a countdown, once both players confirm. */
export const ready = (match: DuelMatch, userId: string, now: number) => {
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

export const leave = (match: DuelMatch, userId: string, now: number) => {
    playerOf(match, userId);
    if (match.status === "waiting") match.status = "cancelled";
    else if (match.status === "active")
        finish(match, opponentOf(match, userId)!.userId, "forfeit", now);
};

const runningPlayer = (match: DuelMatch, userId: string, now: number) => {
    const player = playerOf(match, userId);
    if (match.status !== "active") throw new DuelError("closed");
    if (now < match.startsAt!) throw new DuelError("not-started");
    return player;
};

const LEVELS: DuelLevel[] = ["easy", "medium", "hard"];

const draw = (player: DuelPlayer, level: DuelLevel, behind: boolean) => {
    const boosted = behind
        ? LEVELS[Math.min(LEVELS.indexOf(level) + 1, LEVELS.length - 1)]
        : level;
    const deck = player.decks[boosted].length
        ? player.decks[boosted]
        : player.decks[level];
    if (!deck.length) return;
    // Never the same power twice in a row, unless it is all that is left.
    const other = deck.findIndex((card) => card !== player.lastCard);
    const [card] = deck.splice(Math.max(other, 0), 1);
    player.lastCard = card;
    player.hand.push(card);
    // One card above the limit waits for a discard; a further one drops the oldest.
    if (player.hand.length > DUEL_HAND_LIMIT + 1) player.hand.shift();
};

const sameCells = (a: number[], b: number[]) =>
    a.length === b.length && a.every((value, index) => value === b[index]);

/** The wait after a wrong line, doubling with each one in a row. */
export const DUEL_MISS_MS = 2000;
export const DUEL_MISS_MAX_MS = 8000;

/**
 * A line that spells no word costs a wait, or hidden words could be found by
 * trying every line.
 */
export const select = (
    match: DuelMatch,
    userId: string,
    path: number[],
    now: number,
) => {
    const player = runningPlayer(match, userId, now);
    const effect = player.effect;
    if (effect?.card === "freeze" && now >= effect.from && now < effect.until)
        throw new DuelError("frozen");
    if (now < (player.penaltyUntil ?? 0)) throw new DuelError("penalized");
    const reversed = [...path].reverse();
    const index = player.board.words.findIndex(
        (word) =>
            sameCells(word.cells, path) || sameCells(word.cells, reversed),
    );
    if (index === -1) {
        // Shorter than any word is a slip of the finger, not a guess.
        if (path.length >= MIN_LETTERS) {
            player.misses = (player.misses ?? 0) + 1;
            player.penaltyUntil =
                now +
                Math.min(
                    DUEL_MISS_MS * 2 ** (player.misses - 1),
                    DUEL_MISS_MAX_MS,
                );
        }
        return false;
    }
    if (player.found.includes(index)) return false;

    player.misses = 0;
    player.found.push(index);
    player.lastFoundAt = now;
    if (player.found.length === player.board.words.length) {
        finish(match, userId, "words", now);
        return true;
    }
    const opponent = opponentOf(match, userId)!;
    draw(
        player,
        placementOf(player.board.words[index].placement).level,
        opponent.found.length - player.found.length >= DUEL_COMEBACK_GAP,
    );
    return true;
};

export const discard = (match: DuelMatch, userId: string, card: DuelCard) => {
    const player = playerOf(match, userId);
    const index = player.hand.indexOf(card);
    if (index === -1) throw new DuelError("no-card");
    player.hand.splice(index, 1);
};

export const usePower = (
    match: DuelMatch,
    userId: string,
    card: DuelCard,
    now: number,
    random: Random,
) => {
    const player = runningPlayer(match, userId, now);
    const index = player.hand.indexOf(card);
    if (index === -1) throw new DuelError("no-card");
    if (player.hand.length > DUEL_HAND_LIMIT)
        throw new DuelError("discard-first");
    if (now < player.cooldownUntil) throw new DuelError("cooling-down");

    if (card === "hint") {
        const word = player.board.words.findIndex(
            (item, i) =>
                placementOf(item.placement).hidden &&
                !player.found.includes(i) &&
                !player.hints.includes(i),
        );
        if (word === -1) throw new DuelError("no-hint");
        player.hints.push(word);
    } else if (card === "compass") {
        const located = (player.located ??= []);
        const word = player.board.words.findIndex(
            (_, i) => !player.found.includes(i) && !located.includes(i),
        );
        if (word === -1) throw new DuelError("no-target");
        located.push(word);
    } else if (card === "antidote") {
        const effect = player.effect;
        // A shuffle has no duration: it can only be stopped while on its way.
        if (!effect || now >= Math.max(effect.from, effect.until))
            throw new DuelError("no-effect");
        // `from` stays, so the effect doesn't read as a new one.
        effect.until = now;
        effect.applied = true;
    } else if (card === "shield" || card === "mirror") {
        // One defense at a time.
        if (player.shielded || player.mirrored)
            throw new DuelError("shield-up");
        if (card === "shield") player.shielded = true;
        else player.mirrored = true;
    } else {
        const opponent = opponentOf(match, userId)!;
        if (opponent.effect && now < opponent.effect.until + DUEL_IMMUNITY_MS)
            throw new DuelError("protected");
        if (opponent.shielded) {
            opponent.shielded = false;
            opponent.blockedAt = now;
        } else {
            const reflected = !!opponent.mirrored;
            if (reflected) {
                opponent.mirrored = false;
                opponent.reflectedAt = now;
            }
            const from = now + DUEL_WARNING_MS;
            (reflected ? player : opponent).effect = {
                card,
                from,
                until: from + DUEL_EFFECT_MS[card],
                ...(reflected && { reflected }),
                ...(card === "fog" && {
                    quadrant: Math.floor(random() * 4),
                }),
            };
        }
    }
    player.hand.splice(index, 1);
    player.cooldownUntil = now + DUEL_COOLDOWN_MS;
};

const isoOrNull = (value: number | null) =>
    value === null ? null : new Date(value).toISOString();

/** What one player may know. */
export const viewOf = (match: DuelMatch, userId: string, now: number) => {
    const player = match.players.find((item) => item.userId === userId);
    const opponent = opponentOf(match, userId);
    const started = match.startsAt !== null && now >= match.startsAt;
    const over = match.status === "finished";
    const effect = player?.effect ?? null;
    const blanked =
        effect?.card === "blank" && now >= effect.from && now < effect.until;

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
                      found: opponent.found.length,
                      cards: opponent.hand.length,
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
            match.startsAt === null
                ? null
                : match.startsAt + timeLimitOf(match),
        ),
        difficulty: match.difficulty ?? "medium",
        size: match.board.rows.length,
        theme: player && started ? match.theme : null,
        rows: player && started ? player.board.rows : [],
        words:
            player && started
                ? player.board.words.map((word, index) => {
                      const done = player.found.includes(index);
                      const { hidden, level } = placementOf(word.placement);
                      const secret = !done && !over && (hidden || blanked);
                      return {
                          name: secret ? "" : word.name,
                          length: word.letters.length,
                          done,
                          ...((done || over) && { level, cells: word.cells }),
                          ...(!secret &&
                              word.coverUrl && { coverUrl: word.coverUrl }),
                          ...(player.hints.includes(index) && {
                              hint: word.letters[0],
                          }),
                          ...(!done &&
                              player.located?.includes(index) && {
                                  start: word.cells[0],
                              }),
                      };
                  })
                : [],
        hand: player?.hand ?? [],
        cooldownUntil: isoOrNull(player?.cooldownUntil || null),
        effect: effect && {
            card: effect.card,
            from: new Date(effect.from).toISOString(),
            until: new Date(effect.until).toISOString(),
            quadrant: effect.quadrant ?? null,
            reflected: !!effect.reflected,
        },
        shielded: !!player?.shielded,
        blockedAt: isoOrNull(player?.blockedAt ?? null),
        mirrored: !!player?.mirrored,
        reflectedAt: isoOrNull(player?.reflectedAt ?? null),
        penaltyUntil: isoOrNull(player?.penaltyUntil || null),
        winnerId: match.winnerId,
        reason: match.reason,
    };
};

export type DuelView = ReturnType<typeof viewOf>;
