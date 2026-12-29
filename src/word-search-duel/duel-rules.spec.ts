import { seededRandom, wordSearchLetters } from "../daily/daily-word-search";
import {
    buildDuelBoard,
    DUEL_DIFFICULTIES,
    DUEL_SIZES,
    DUEL_WORD_COUNTS,
    layOutBoard,
    lineOf,
    placementOf,
} from "./duel-board";
import type { DuelCandidate } from "./duel-board";
import {
    createMatch,
    discard,
    DUEL_DECKS,
    DuelError,
    join,
    leave,
    ready,
    select,
    tick,
    usePower,
    viewOf,
} from "./duel-rules";
import type { DuelCard, DuelMatch } from "./duel-rules";

const candidates: DuelCandidate[] = [
    "Hades",
    "Celeste",
    "Bastion",
    "Portal",
    "Control",
    "Inside",
    "Journey",
    "Braid",
    "Limbo",
    "Tunic",
].map((name) => ({
    name,
    letters: wordSearchLetters(name)!,
    genre: "Indie",
}));

const HOST = "host";
const GUEST = "guest";
const random = seededRandom("duel");

const waiting = (seed = "duel") => {
    const rng = seededRandom(seed);
    const { theme, ...board } = buildDuelBoard(candidates, rng)!;
    return createMatch(HOST, board, theme, 0, rng);
};

/** Both confirmed at 0, so the board shows at 3000. */
const started = () => {
    const match = waiting();
    join(match, GUEST, 0);
    ready(match, HOST, 0);
    ready(match, GUEST, 0);
    return match;
};

const playerOf = (match: DuelMatch, userId: string) =>
    match.players.find((player) => player.userId === userId)!;

const wordOf = (match: DuelMatch, userId: string, level: string) => {
    const player = playerOf(match, userId);
    return player.board.words.find(
        (word, index) =>
            !player.found.includes(index) &&
            placementOf(word.placement).level === level,
    )!;
};

const find = (match: DuelMatch, userId: string, level: string, now: number) =>
    select(match, userId, wordOf(match, userId, level).cells, now);

const deal = (match: DuelMatch, userId: string, ...cards: DuelCard[]) => {
    playerOf(match, userId).hand = cards;
};

const codeOf = (action: () => unknown) => {
    try {
        action();
    } catch (error) {
        return (error as DuelError).code;
    }
};

describe("duel board", () => {
    it("holds two words of each level, each exactly where its level says", () => {
        for (let seed = 0; seed < 30; seed++) {
            const board = buildDuelBoard(
                candidates,
                seededRandom(`board-${seed}`),
            )!;
            const levels = board.words.map(
                (word) => placementOf(word.placement).level,
            );
            expect(levels.sort()).toEqual(
                ["easy", "easy", "hard", "hard", "medium", "medium"].sort(),
            );
            expect(
                board.words.filter((w) => placementOf(w.placement).hidden),
            ).toHaveLength(3);
            for (const word of board.words)
                expect(
                    word.cells
                        .map(
                            (cell) =>
                                board.rows[Math.floor(cell / 8)][cell % 8],
                        )
                        .join(""),
                ).toBe(word.letters);
        }
    });

    it("builds every size and difficulty without striped blocks", () => {
        for (const size of DUEL_SIZES)
            for (const difficulty of DUEL_DIFFICULTIES)
                for (let seed = 0; seed < 10; seed++) {
                    const board = buildDuelBoard(
                        candidates,
                        seededRandom(`${size}-${difficulty}-${seed}`),
                        { size, difficulty },
                    )!;
                    expect(board.rows).toHaveLength(size);
                    expect(board.words).toHaveLength(DUEL_WORD_COUNTS[size]);
                    const lines = board.words.map((word) =>
                        lineOf(word.cells, size),
                    );
                    for (const [i, a] of lines.entries()) {
                        const parallel = lines.filter((b) => b.axis === a.axis);
                        expect(parallel.length).toBeLessThanOrEqual(
                            Math.ceil(lines.length / 4),
                        );
                        for (const b of lines.slice(i + 1))
                            if (a.axis === b.axis)
                                expect(
                                    Math.abs(a.line - b.line),
                                ).toBeGreaterThanOrEqual(2);
                    }
                }
    });

    it("moves only the words still to be found", () => {
        const board = buildDuelBoard(candidates, seededRandom("move"))!;
        const next = layOutBoard(
            board.words,
            8,
            seededRandom("other"),
            new Set([0]),
        )!;
        expect(next.words[0].cells).toEqual(board.words[0].cells);
        expect(next.rows).not.toEqual(board.rows);
    });
});

describe("duel start", () => {
    it("shows nothing until both confirm and the countdown ends", () => {
        const match = waiting();
        join(match, GUEST, 0);
        ready(match, HOST, 0);
        expect(match.status).toBe("waiting");
        ready(match, GUEST, 0);
        expect(match.status).toBe("active");
        expect(viewOf(match, HOST, 2999).rows).toEqual([]);
        expect(viewOf(match, HOST, 3000).rows).toHaveLength(8);
        expect(codeOf(() => find(match, HOST, "easy", 1000))).toBe(
            "not-started",
        );
    });

    it("takes one opponent and expires unanswered", () => {
        const match = waiting();
        join(match, GUEST, 0);
        expect(codeOf(() => join(match, "third", 0))).toBe("full");
        tick(match, HOST, 5 * 60_000, random);
        expect(match.status).toBe("cancelled");
    });

    it("hides the match from someone who is not playing", () => {
        const view = viewOf(started(), "third", 4000);
        expect(view.rows).toEqual([]);
        expect(view.words).toEqual([]);
        expect(view.opponent).toBeNull();
    });
});

describe("duel cards", () => {
    it("draws from the deck of the word's level", () => {
        const match = started();
        find(match, HOST, "easy", 4000);
        expect(DUEL_DECKS.easy).toContain(playerOf(match, HOST).hand[0]);
        find(match, HOST, "hard", 5000);
        expect(DUEL_DECKS.hard).toContain(playerOf(match, HOST).hand[1]);
    });

    it("draws a level up when two words behind", () => {
        const match = started();
        find(match, HOST, "easy", 4000);
        find(match, HOST, "easy", 4100);
        find(match, HOST, "medium", 4200);
        find(match, GUEST, "easy", 4300);
        expect(DUEL_DECKS.medium).toContain(playerOf(match, GUEST).hand[0]);
    });

    it("never deals a second joker", () => {
        const match = started();
        const hands: DuelCard[] = [];
        for (const level of ["hard", "hard", "medium", "medium", "easy"]) {
            find(match, HOST, level, 4000);
            hands.push(...playerOf(match, HOST).hand);
            playerOf(match, HOST).hand = [];
        }
        expect(hands.filter((card) => card === "shuffle").length).toBeLessThan(
            2,
        );
    });

    it("asks for a discard above two cards", () => {
        const match = started();
        deal(match, HOST, "fog", "freeze", "blank");
        expect(codeOf(() => usePower(match, HOST, "fog", 4000, random))).toBe(
            "discard-first",
        );
        discard(match, HOST, "blank");
        usePower(match, HOST, "fog", 4000, random);
    });

    it("waits between uses and protects the target", () => {
        const match = started();
        deal(match, HOST, "freeze", "fog");
        usePower(match, HOST, "freeze", 4000, random);
        expect(codeOf(() => usePower(match, HOST, "fog", 5000, random))).toBe(
            "cooling-down",
        );
        // Freeze runs 5000-8000, immunity lasts until 13000.
        expect(codeOf(() => usePower(match, HOST, "fog", 12_500, random))).toBe(
            "protected",
        );
        usePower(match, HOST, "fog", 13_000, random);
    });

    it("refuses words while frozen, after the warning", () => {
        const match = started();
        deal(match, HOST, "freeze");
        usePower(match, HOST, "freeze", 4000, random);
        expect(find(match, GUEST, "easy", 4500)).toBe(true);
        expect(codeOf(() => find(match, GUEST, "easy", 6000))).toBe("frozen");
        expect(find(match, GUEST, "easy", 8000)).toBe(true);
    });

    it("blanks the list on the server", () => {
        const match = started();
        deal(match, HOST, "blank");
        usePower(match, HOST, "blank", 4000, random);
        const names = viewOf(match, GUEST, 6000).words.map((word) => word.name);
        expect(names.every((name) => name === "")).toBe(true);
    });

    it("lets a shield stop one power", () => {
        const match = started();
        deal(match, GUEST, "shield");
        usePower(match, GUEST, "shield", 4000, random);
        deal(match, HOST, "shuffle");
        usePower(match, HOST, "shuffle", 4000, random);
        expect(playerOf(match, GUEST).effect).toBeNull();
        expect(playerOf(match, GUEST).shielded).toBe(false);
    });

    it("shuffles the target's board after the warning", () => {
        const match = started();
        const before = playerOf(match, GUEST).board.rows;
        deal(match, HOST, "shuffle");
        usePower(match, HOST, "shuffle", 4000, random);
        tick(match, GUEST, 4500, random);
        expect(playerOf(match, GUEST).board.rows).toEqual(before);
        tick(match, GUEST, 5000, random);
        expect(playerOf(match, GUEST).board.rows).not.toEqual(before);
        expect(playerOf(match, HOST).board.rows).toEqual(before);
    });

    it("hints the first letter of a hidden word", () => {
        const match = started();
        deal(match, HOST, "hint");
        usePower(match, HOST, "hint", 4000, random);
        const hinted = viewOf(match, HOST, 4000).words.filter((w) => w.hint);
        expect(hinted).toHaveLength(1);
        expect(hinted[0].name).toBe("");
    });
});

describe("duel new cards", () => {
    it("lights where a word starts, until it is found", () => {
        const match = started();
        deal(match, HOST, "compass");
        usePower(match, HOST, "compass", 4000, random);
        const words = viewOf(match, HOST, 4000).words;
        const index = words.findIndex((word) => word.start !== undefined);
        const { cells } = playerOf(match, HOST).board.words[index];
        expect(words[index].start).toBe(cells[0]);
        select(match, HOST, cells, 5000);
        expect(viewOf(match, HOST, 5000).words[index].start).toBeUndefined();
    });

    it("lifts an effect with the antidote and keeps the immunity", () => {
        const match = started();
        deal(match, GUEST, "antidote");
        expect(
            codeOf(() => usePower(match, GUEST, "antidote", 4000, random)),
        ).toBe("no-effect");
        deal(match, HOST, "freeze", "fog");
        usePower(match, HOST, "freeze", 4000, random);
        usePower(match, GUEST, "antidote", 6000, random);
        expect(find(match, GUEST, "easy", 6000)).toBe(true);
        match.players[0].cooldownUntil = 0;
        expect(codeOf(() => usePower(match, HOST, "fog", 7000, random))).toBe(
            "protected",
        );
    });

    it("stops a shuffle still on its way", () => {
        const match = started();
        const before = playerOf(match, GUEST).board.rows;
        deal(match, HOST, "shuffle");
        usePower(match, HOST, "shuffle", 4000, random);
        deal(match, GUEST, "antidote");
        usePower(match, GUEST, "antidote", 4500, random);
        tick(match, GUEST, 6000, random);
        expect(playerOf(match, GUEST).board.rows).toEqual(before);
    });

    it("sends the next attack back with the mirror", () => {
        const match = started();
        deal(match, GUEST, "mirror", "shield");
        usePower(match, GUEST, "mirror", 4000, random);
        match.players[1].cooldownUntil = 0;
        expect(
            codeOf(() => usePower(match, GUEST, "shield", 4000, random)),
        ).toBe("shield-up");
        deal(match, HOST, "spin");
        usePower(match, HOST, "spin", 4000, random);
        expect(playerOf(match, GUEST).effect).toBeNull();
        expect(viewOf(match, HOST, 6000).effect).toMatchObject({
            card: "spin",
            reflected: true,
        });
        expect(viewOf(match, GUEST, 6000).mirrored).toBe(false);
        expect(viewOf(match, GUEST, 6000).reflectedAt).not.toBeNull();
    });
});

describe("wrong lines", () => {
    const WRONG = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const penaltyOf = (match: DuelMatch) => playerOf(match, HOST).penaltyUntil;

    it("cost a wait that doubles, up to a limit", () => {
        const match = started();
        let now = 4000;
        for (const wait of [2000, 4000, 8000, 8000]) {
            select(match, HOST, WRONG, now);
            expect(penaltyOf(match)).toBe(now + wait);
            expect(codeOf(() => find(match, HOST, "easy", now + 100))).toBe(
                "penalized",
            );
            now += wait;
        }
        // a word found starts the count again
        find(match, HOST, "easy", now);
        select(match, HOST, WRONG, now);
        expect(penaltyOf(match)).toBe(now + 2000);
    });

    it("ignore slips shorter than a word", () => {
        const match = started();
        select(match, HOST, [0, 1], 4000);
        expect(penaltyOf(match)).toBeUndefined();
    });
});

describe("duel end", () => {
    it("goes to whoever finds all six first", () => {
        const match = started();
        for (const level of [
            "easy",
            "easy",
            "medium",
            "medium",
            "hard",
            "hard",
        ])
            find(match, GUEST, level, 4000);
        expect([match.status, match.winnerId, match.reason]).toEqual([
            "finished",
            GUEST,
            "words",
        ]);
    });

    it("goes to the earlier of two tied players at the time limit", () => {
        const match = started();
        find(match, GUEST, "easy", 4000);
        find(match, HOST, "easy", 5000);
        tick(match, HOST, 303_000, random);
        expect([match.winnerId, match.reason]).toEqual([GUEST, "time"]);
    });

    it("is a draw when nobody found anything", () => {
        const match = started();
        tick(match, HOST, 303_000, random);
        expect([match.status, match.winnerId]).toEqual(["finished", null]);
    });

    it("forfeits a player gone too long, not one claiming after being away", () => {
        const match = started();
        playerOf(match, HOST).lastSeenAt = 40_000;
        tick(match, GUEST, 41_000, random);
        expect(match.status).toBe("active");
        playerOf(match, GUEST).lastSeenAt = 0;
        tick(match, HOST, 41_000, random);
        expect([match.winnerId, match.reason]).toEqual([HOST, "forfeit"]);
    });

    it("counts quitting as a loss", () => {
        const match = started();
        leave(match, HOST, 4000);
        expect(match.winnerId).toBe(GUEST);
    });
});
