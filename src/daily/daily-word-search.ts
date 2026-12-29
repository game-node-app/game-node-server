import { BadRequestException } from "@nestjs/common";
import { DailyStatus, WORD_SEARCH_DIFFICULTIES } from "./daily.constants";
import type { WordSearchDifficulty } from "./daily.constants";

type Direction = readonly [row: number, column: number];

/** Right, down and both diagonals going right: the four axes of the grid. */
const AXES: Direction[] = [
    [0, 1],
    [1, 0],
    [1, 1],
    [-1, 1],
];

/** Every axis, read both ways. */
const ANY: Direction[] = [
    ...AXES,
    ...AXES.map(([row, column]): Direction => [-row, -column]),
];

/** Reads right to left, or straight up. */
const isBackwards = ([row, column]: Direction) =>
    column < 0 || (column === 0 && row < 0);

export interface WordSearchLevel {
    size: number;
    words: number;
    /** Ways a word may be written from its first letter. */
    directions: Direction[];
    /** How many words, the last of the list, show only how long they are. */
    hidden: number;
    /** Exact number of words written right to left or upwards; chance when absent. */
    backwards?: number;
    /** Filler leans on the words' own letters, so there are false starts. */
    decoys: boolean;
}

// 8x8 is the largest grid that stays legible on a phone.
export const WORD_SEARCH_LEVELS: Record<WordSearchDifficulty, WordSearchLevel> =
    {
        easy: {
            size: 7,
            words: 5,
            directions: AXES.slice(0, 2),
            hidden: 0,
            decoys: false,
        },
        medium: {
            size: 8,
            words: 6,
            directions: ANY,
            hidden: 3,
            backwards: 3,
            decoys: true,
        },
        hard: {
            size: 8,
            words: 6,
            directions: ANY,
            hidden: 6,
            decoys: true,
        },
    };

export const WORD_SEARCH_MAX_SIZE = 8;
export const WORD_SEARCH_MAX_WORDS = 6;
export const MIN_LETTERS = 4;
const MAX_LAYOUT_RETRIES = 60;
const MAX_DRAW_RETRIES = 12;

export interface WordSearchCandidate {
    gameId: number;
    name: string;
    genre: string | null;
}

export interface WordSearchWord {
    gameId: number;
    name: string;
    /** The name as it sits in the grid: A-Z only. */
    letters: string;
    /** Forward grid cell indexes (`row * size + column`) where the word sits. */
    cells: number[];
    /**
     * The list shows only the length. Stored with the board, so a rule change
     * never reaches a puzzle already being played; boards from before have none.
     */
    hidden?: boolean;
}

export type WordSearchBoards = Record<WordSearchDifficulty, WordSearchBoard>;

export interface WordSearchBoard {
    /** The genre the words share, or null when no genre had enough short titles. */
    theme: string | null;
    rows: string[];
    words: WordSearchWord[];
}

/** Accents, spaces and punctuation removed. Null when the title can't go in the grid. */
export const wordSearchLetters = (
    name: string,
    maxLetters = WORD_SEARCH_MAX_SIZE,
) => {
    const letters = name
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .replace(/[^\p{L}\p{N}]/gu, "")
        .toUpperCase();
    return new RegExp(`^[A-Z]{${MIN_LETTERS},${maxLetters}}$`).test(letters)
        ? letters
        : null;
};

/**
 * Cell indexes of the straight line between two cells of a `size` grid, or
 * null when they don't share a row, column or 45-degree diagonal.
 */
export const wordSearchLine = (
    from: number,
    to: number,
    size: number,
): number[] | null => {
    if (
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        from < 0 ||
        to < 0 ||
        from >= size * size ||
        to >= size * size
    )
        return null;
    const rows = Math.floor(to / size) - Math.floor(from / size);
    const columns = (to % size) - (from % size);
    if (rows !== 0 && columns !== 0 && Math.abs(rows) !== Math.abs(columns))
        return null;
    const length = Math.max(Math.abs(rows), Math.abs(columns));
    const step = Math.sign(rows) * size + Math.sign(columns);
    return Array.from(
        { length: length + 1 },
        (_, index) => from + step * index,
    );
};

/** Mulberry32 seeded from a string: the same day always draws the same board. */
export const seededRandom = (seed: string) => {
    let state = 2166136261;
    for (const char of seed)
        state = Math.imul(state ^ char.charCodeAt(0), 16777619);
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

const shuffle = <T>(items: T[], random: () => number) => {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
};

type UnplacedWord = Omit<WordSearchWord, "cells" | "hidden">;

/** Counts forward-or-reverse matches across all 4 axes so filler letters never duplicate a word. */
export const countWordOccurrences = (rows: string[], letters: string) => {
    const size = rows.length;
    const reversed = [...letters].reverse().join("");
    let count = 0;
    for (let row = 0; row < size; row++)
        for (let column = 0; column < size; column++)
            for (const [dr, dc] of AXES) {
                const endRow = row + dr * (letters.length - 1);
                const endCol = column + dc * (letters.length - 1);
                if (
                    endRow < 0 ||
                    endRow >= size ||
                    endCol < 0 ||
                    endCol >= size
                )
                    continue;
                let segment = "";
                for (let i = 0; i < letters.length; i++)
                    segment += rows[row + dr * i][column + dc * i];
                if (segment === letters || segment === reversed) count++;
            }
    return count;
};

/** Places every word, crossing only on equal letters, and checks unique occurrences. */
const placeAll = (
    words: UnplacedWord[],
    { size, directions, decoys, backwards, hidden }: WordSearchLevel,
    random: () => number,
) => {
    // Across, down and diagonal take turns: picking any free spot would bury
    // the board in one of them, as long words have few diagonal positions.
    const kinds = [
        ([dr]: Direction) => dr === 0,
        ([, dc]: Direction) => dc === 0,
        ([dr, dc]: Direction) => dr !== 0 && dc !== 0,
    ].filter((kind) => directions.some(kind));
    const pool = words.map((word) => word.letters).join("");
    for (let attempt = 0; attempt < MAX_LAYOUT_RETRIES; attempt++) {
        const grid: string[][] = Array.from({ length: size }, () =>
            Array<string>(size).fill(""),
        );
        const cellsById = new Map<number, number[]>();
        const turns = shuffle(kinds, random);
        const reversed =
            backwards === undefined
                ? null
                : new Set(
                      shuffle(words, random)
                          .slice(0, backwards)
                          .map((word) => word.gameId),
                  );
        // Longest first: they have the fewest possible positions.
        for (const [turn, word] of [...words]
            .sort((a, b) => b.letters.length - a.letters.length)
            .entries()) {
            const spots: [number, number, number, number][] = [];
            for (let row = 0; row < size; row++)
                for (let column = 0; column < size; column++)
                    for (const [dr, dc] of directions) {
                        if (
                            reversed &&
                            isBackwards([dr, dc]) !== reversed.has(word.gameId)
                        )
                            continue;
                        const fits = [...word.letters].every((letter, i) => {
                            const cell = grid[row + dr * i]?.[column + dc * i];
                            return cell === "" || cell === letter;
                        });
                        if (fits) spots.push([row, column, dr, dc]);
                    }
            const choices = spots.filter(([, , dr, dc]) =>
                turns[turn % turns.length]([dr, dc]),
            );
            // No room left on its turn's axis: lay the board out again.
            if (!choices.length) break;
            const [row, column, dr, dc] =
                choices[Math.floor(random() * choices.length)];
            const cells: number[] = [];
            [...word.letters].forEach((letter, i) => {
                const r = row + dr * i;
                const c = column + dc * i;
                grid[r][c] = letter;
                cells.push(r * size + c);
            });
            cellsById.set(word.gameId, cells);
        }
        if (cellsById.size < words.length) continue;

        const rows = grid.map((line) =>
            line
                .map(
                    (cell) =>
                        cell ||
                        (decoys && random() < 0.6
                            ? pool[Math.floor(random() * pool.length)]
                            : String.fromCharCode(
                                  65 + Math.floor(random() * 26),
                              )),
                )
                .join(""),
        );
        if (words.every((w) => countWordOccurrences(rows, w.letters) === 1)) {
            return {
                rows,
                words: words.map((word, index) => ({
                    ...word,
                    cells: cellsById.get(word.gameId)!,
                    hidden: index >= words.length - hidden,
                })),
            };
        }
    }
    return null;
};

/** Null when there aren't enough titles for a uniquely solvable board. */
export const buildWordSearch = (
    candidates: WordSearchCandidate[],
    seed: string,
    level: WordSearchLevel,
): WordSearchBoard | null => {
    const random = seededRandom(seed);
    const all = new Map<number, UnplacedWord>();
    const genres = new Map<string, Set<number>>();
    // Sorted so the draw doesn't depend on the order the database returned.
    for (const { gameId, name, genre } of [...candidates].sort(
        (a, b) =>
            a.gameId - b.gameId || (a.genre ?? "").localeCompare(b.genre ?? ""),
    )) {
        const letters = wordSearchLetters(name, level.size);
        if (!letters) continue;
        all.set(gameId, { gameId, name, letters });
        if (!genre) continue;
        if (!genres.has(genre)) genres.set(genre, new Set());
        genres.get(genre)!.add(gameId);
    }

    /** A word inside another one (forwards or backwards) would occur twice, so it is left out. */
    const distinct = (ids: Iterable<number>) => {
        const picked: UnplacedWord[] = [];
        for (const id of shuffle([...ids], random)) {
            const word = all.get(id)!;
            const reversed = [...word.letters].reverse().join("");
            if (
                picked.some(
                    (other) =>
                        other.letters.includes(word.letters) ||
                        other.letters.includes(reversed) ||
                        word.letters.includes(other.letters) ||
                        reversed.includes(other.letters),
                )
            )
                continue;
            picked.push(word);
            if (picked.length === level.words) break;
        }
        return picked;
    };

    const drawPool = (
        ids: Iterable<number>,
    ): Omit<WordSearchBoard, "theme"> | null => {
        const pool = [...ids];
        if (pool.length < level.words) return null;
        for (let draw = 0; draw < MAX_DRAW_RETRIES; draw++) {
            const words = distinct(pool);
            if (words.length < level.words) return null;
            const placed = placeAll(words, level, random);
            if (placed) return placed;
        }
        return null;
    };

    for (const genre of shuffle([...genres.keys()].sort(), random)) {
        const placed = drawPool(genres.get(genre)!);
        if (placed) return { theme: genre, ...placed };
    }
    const mixed = drawPool(all.keys());
    return mixed ? { theme: null, ...mixed } : null;
};

/** One board per difficulty, or null when any of them can't be built. */
export const buildWordSearchBoards = (
    candidates: WordSearchCandidate[],
    date: string,
): WordSearchBoards | null => {
    const boards = {} as WordSearchBoards;
    for (const difficulty of WORD_SEARCH_DIFFICULTIES) {
        const board = buildWordSearch(
            candidates,
            `${date}:${difficulty}`,
            WORD_SEARCH_LEVELS[difficulty],
        );
        if (!board) return null;
        boards[difficulty] = board;
    }
    return boards;
};

const sameCells = (a: number[], b: number[]) =>
    a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Validates every cell path against `board` and merges newly found words into `initialFoundIds`.
 * A straight line that spells no word is ignored: with a hidden list the player can't know
 * before asking. Throws 400 if a path is not a straight line on the grid.
 */
export const evaluateWordSearchPaths = (
    board: WordSearchBoard,
    paths: number[][],
    initialFoundIds: number[] = [],
) => {
    const size = board.rows.length;
    const ids = new Set(board.words.map((word) => word.gameId));
    const foundSet = new Set(initialFoundIds.filter((id) => ids.has(id)));

    for (const path of paths) {
        if (
            !Array.isArray(path) ||
            path.length < MIN_LETTERS ||
            path.length > size
        )
            throw new BadRequestException("Invalid word search path");
        const line = wordSearchLine(path[0], path[path.length - 1], size);
        if (!line || !sameCells(line, path))
            throw new BadRequestException(
                "Path must be a straight line on the grid",
            );
        const match = board.words.find(
            (word) =>
                sameCells(path, word.cells) ||
                sameCells(path, [...word.cells].reverse()),
        );
        if (match) foundSet.add(match.gameId);
    }

    const foundIds = [...foundSet];
    const status =
        foundIds.length === board.words.length
            ? DailyStatus.WON
            : DailyStatus.IN_PROGRESS;
    return { foundIds, foundSet, status };
};
