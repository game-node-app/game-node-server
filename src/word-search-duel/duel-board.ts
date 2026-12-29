import { countWordOccurrences } from "../daily/daily-word-search";

export const DUEL_SIZES = [8, 10, 12] as const;
export type DuelSize = (typeof DUEL_SIZES)[number];
export const DUEL_DEFAULT_SIZE: DuelSize = 8;
export const DUEL_DIFFICULTIES = ["easy", "medium", "hard"] as const;
/** What the host picks; a word's `DuelLevel` is what decides its card. */
export type DuelDifficulty = (typeof DUEL_DIFFICULTIES)[number];
export interface DuelOptions {
    size?: DuelSize;
    difficulty?: DuelDifficulty;
}

/** A bigger grid holds more words, so it doesn't turn into empty filler. */
export const DUEL_WORD_COUNTS: Record<DuelSize, number> = {
    8: 6,
    10: 8,
    12: 9,
};

export type DuelLevel = "easy" | "medium" | "hard";

type Direction = readonly [row: number, column: number];

// Across, down and both diagonals, read left to right or top to bottom.
const STRAIGHT: Direction[] = [
    [0, 1],
    [1, 0],
];
const DIAGONAL: Direction[] = [
    [1, 1],
    [-1, 1],
];
const ALL: Direction[] = [...STRAIGHT, ...DIAGONAL];
const reverse = (directions: Direction[]): Direction[] =>
    directions.map(([row, column]) => [-row, -column]);

const placement = (
    level: DuelLevel,
    hidden: boolean,
    directions: Direction[],
) => ({ level, hidden, directions });

/** How a word sits on the grid and in the list, which is what makes it easy or hard. */
const PLACEMENTS = {
    across: placement("easy", false, ALL),
    covered: placement("medium", true, STRAIGHT),
    veiled: placement("hard", true, DIAGONAL),

    plain: placement("easy", false, ALL),
    concealed: placement("medium", true, ALL),
    reversed: placement("medium", false, reverse(STRAIGHT)),
    buried: placement("hard", true, [...DIAGONAL, ...reverse(DIAGONAL)]),

    backwards: placement("easy", false, [...reverse(STRAIGHT), ...DIAGONAL]),
    lost: placement("medium", true, [...ALL, ...reverse(STRAIGHT)]),
    twisted: placement("medium", false, reverse(DIAGONAL)),
    abyss: placement("hard", true, reverse(ALL)),
};

export type DuelPlacement = keyof typeof PLACEMENTS;

/** Two words of each level, then the extra ones of the bigger grids. */
const BOARD_PLACEMENTS: Record<DuelDifficulty, DuelPlacement[]> = {
    easy: [
        "across",
        "across",
        "covered",
        "across",
        "veiled",
        "veiled",
        "across",
        "veiled",
        "covered",
    ],
    medium: [
        "plain",
        "plain",
        "concealed",
        "reversed",
        "buried",
        "buried",
        "plain",
        "buried",
        "concealed",
    ],
    hard: [
        "backwards",
        "backwards",
        "lost",
        "twisted",
        "abyss",
        "abyss",
        "backwards",
        "abyss",
        "lost",
    ],
};

export const placementOf = (placement: DuelPlacement) => PLACEMENTS[placement];

/**
 * Which way a placed word runs, and on which line of that axis. Both ways of
 * reading count as one axis.
 */
export const lineOf = (cells: number[], size: number) => {
    const row = Math.floor(cells[0] / size);
    const column = cells[0] % size;
    const dr = Math.floor(cells[1] / size) - row;
    const dc = (cells[1] % size) - column;
    if (dr === 0) return { axis: 0, line: row };
    if (dc === 0) return { axis: 1, line: column };
    return dr === dc
        ? { axis: 2, line: row - column }
        : { axis: 3, line: row + column };
};

export interface DuelCandidate {
    /** Finds the cover: two games may share a title. */
    gameId?: number;
    name: string;
    /** A-Z only, no longer than the grid's side. */
    letters: string;
    genre: string | null;
    coverUrl?: string;
}

export interface DuelWord {
    /** Finds the cover: two games may share a title. */
    gameId?: number;
    name: string;
    letters: string;
    coverUrl?: string;
    placement: DuelPlacement;
    cells: number[];
}

export interface DuelBoard {
    rows: string[];
    words: DuelWord[];
}

export type Random = () => number;

export const shuffled = <T>(items: T[], random: Random) => {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
};

const MAX_LAYOUTS = 200;

/**
 * Lays `words` on a grid, keeping the ones listed in `fixed` where they are.
 * Null when no layout holds every word exactly once.
 */
export const layOutBoard = (
    words: DuelWord[],
    rows: number,
    random: Random,
    fixed: ReadonlySet<number> = new Set(),
): DuelBoard | null => {
    const size = rows;
    // No axis takes more than its share of the words.
    const share = Math.ceil(words.length / 4);
    const pool = words.map((word) => word.letters).join("");
    for (let attempt = 0; attempt < MAX_LAYOUTS; attempt++) {
        const grid = Array<string>(size * size).fill("");
        const cells = words.map((word) => word.cells);
        const lines: { axis: number; line: number }[] = [];
        for (const index of fixed) {
            words[index].cells.forEach((cell, i) => {
                grid[cell] = words[index].letters[i];
            });
            lines.push(lineOf(words[index].cells, size));
        }
        // Two parallel words on touching lines read as one striped block.
        const crowded = (cells: number[]) => {
            const { axis, line } = lineOf(cells, size);
            const parallel = lines.filter((other) => other.axis === axis);
            return (
                parallel.length >= share ||
                parallel.some((other) => Math.abs(other.line - line) < 2)
            );
        };
        // Longest first: they have the fewest possible positions.
        const order = words
            .map((_, index) => index)
            .filter((index) => !fixed.has(index))
            .sort((a, b) => words[b].letters.length - words[a].letters.length);
        const placedAll = order.every((index) => {
            const { letters, placement } = words[index];
            const spots: number[][] = [];
            for (let row = 0; row < size; row++)
                for (let column = 0; column < size; column++)
                    for (const [dr, dc] of PLACEMENTS[placement].directions) {
                        const line: number[] = [];
                        for (let i = 0; i < letters.length; i++) {
                            const r = row + dr * i;
                            const c = column + dc * i;
                            if (r < 0 || r >= size || c < 0 || c >= size) break;
                            const cell = r * size + c;
                            if (grid[cell] && grid[cell] !== letters[i]) break;
                            line.push(cell);
                        }
                        if (line.length === letters.length && !crowded(line))
                            spots.push(line);
                    }
            if (!spots.length) return false;
            cells[index] = spots[Math.floor(random() * spots.length)];
            cells[index].forEach((cell, i) => {
                grid[cell] = letters[i];
            });
            lines.push(lineOf(cells[index], size));
            return true;
        });
        if (!placedAll) continue;

        // Filler leans on the words' own letters, so there are false starts.
        const letters = grid.map(
            (letter) =>
                letter ||
                (random() < 0.6
                    ? pool[Math.floor(random() * pool.length)]
                    : String.fromCharCode(65 + Math.floor(random() * 26))),
        );
        const grown = Array.from({ length: size }, (_, row) =>
            letters.slice(row * size, (row + 1) * size).join(""),
        );
        if (words.every((w) => countWordOccurrences(grown, w.letters) === 1))
            return {
                rows: grown,
                words: words.map((word, index) => ({
                    ...word,
                    cells: cells[index],
                })),
            };
    }
    return null;
};

const overlaps = (a: string, b: string) => {
    const reversed = [...b].reverse().join("");
    return (
        a.includes(b) ||
        a.includes(reversed) ||
        b.includes(a) ||
        reversed.includes(a)
    );
};

/** A board with words of one genre when one has enough of them. */
export const buildDuelBoard = (
    candidates: DuelCandidate[],
    random: Random,
    { size = DUEL_DEFAULT_SIZE, difficulty = "medium" }: DuelOptions = {},
): (DuelBoard & { theme: string | null }) | null => {
    const count = DUEL_WORD_COUNTS[size];
    const genres = new Map<string, DuelCandidate[]>();
    for (const candidate of candidates) {
        if (!candidate.genre) continue;
        genres.set(candidate.genre, [
            ...(genres.get(candidate.genre) ?? []),
            candidate,
        ]);
    }
    const pools: [string | null, DuelCandidate[]][] = [
        ...shuffled([...genres], random),
        [null, candidates],
    ];
    for (const [theme, pool] of pools) {
        for (let draw = 0; draw < 12; draw++) {
            const picked: DuelCandidate[] = [];
            for (const candidate of shuffled(pool, random)) {
                if (
                    picked.some((other) =>
                        overlaps(other.letters, candidate.letters),
                    )
                )
                    continue;
                picked.push(candidate);
                if (picked.length === count) break;
            }
            if (picked.length < count) break;
            const placements = shuffled(
                BOARD_PLACEMENTS[difficulty].slice(0, count),
                random,
            );
            const board = layOutBoard(
                picked.map(({ gameId, name, letters, coverUrl }, index) => ({
                    gameId,
                    name,
                    letters,
                    coverUrl,
                    placement: placements[index],
                    cells: [],
                })),
                size,
                random,
            );
            if (board) return { theme, ...board };
        }
    }
    return null;
};
