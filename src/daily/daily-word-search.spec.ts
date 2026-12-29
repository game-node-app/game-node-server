import {
    buildWordSearch,
    buildWordSearchBoards,
    evaluateWordSearchPaths,
    WORD_SEARCH_LEVELS,
    wordSearchLetters,
} from "./daily-word-search";
import type { WordSearchBoard } from "./daily-word-search";

const level = WORD_SEARCH_LEVELS.medium;

const names = [
    "Hades",
    "Celeste",
    "Bastion",
    "Portal",
    "Control",
    "Inside",
    "Journey",
    "Braid",
    "Limbo",
];
const candidates = names.map((name, index) => ({
    gameId: index + 1,
    name,
    genre: "Indie",
}));

/** Reads the grid in every direction. */
const isInGrid = ({ rows }: WordSearchBoard, letters: string) =>
    rows.some((_, row) =>
        [...rows[row]].some((_, column) =>
            [
                [0, 1],
                [1, 0],
                [1, 1],
                [-1, 1],
                [0, -1],
                [-1, 0],
                [-1, -1],
                [1, -1],
            ].some(([dr, dc]) =>
                [...letters].every(
                    (letter, i) =>
                        rows[row + dr * i]?.[column + dc * i] === letter,
                ),
            ),
        ),
    );

describe("word search letters", () => {
    it("keeps only titles that fit the grid as letters", () => {
        expect(wordSearchLetters("Pokémon")).toBe("POKEMON");
        expect(wordSearchLetters("Half-Life")).toBe("HALFLIFE");
        expect(wordSearchLetters("Half-Life", 7)).toBeNull();
        expect(wordSearchLetters("Portal 2")).toBeNull();
        expect(wordSearchLetters("Ico")).toBeNull();
        expect(wordSearchLetters("The Last of Us")).toBeNull();
    });
});

describe("word search board", () => {
    it("hides every listed word in a square grid", () => {
        const board = buildWordSearch(candidates, "2026-12-27", level)!;

        expect(board.theme).toBe("Indie");
        expect(board.words).toHaveLength(level.words);
        expect(board.rows).toHaveLength(level.size);
        for (const row of board.rows)
            expect(row).toMatch(new RegExp(`^[A-Z]{${level.size}}$`));
        for (const word of board.words)
            expect(isInGrid(board, word.letters)).toBe(true);
    });

    it("always uses rows, columns and diagonals where allowed", () => {
        for (let day = 1; day <= 28; day++) {
            const board = buildWordSearch(candidates, `day-${day}`, level)!;
            const kinds = board.words.map(({ cells: [first, second] }) => {
                const size = level.size;
                if (Math.floor(first / size) === Math.floor(second / size))
                    return "across";
                return first % size === second % size ? "down" : "diagonal";
            });
            expect(new Set(kinds).size).toBe(3);
        }
    });

    it("stores which words the list hides", () => {
        const board = buildWordSearch(candidates, "day", level)!;
        expect(board.words.map((word) => word.hidden)).toEqual([
            false,
            false,
            false,
            true,
            true,
            true,
        ]);
    });

    it("writes exactly half of the medium words backwards", () => {
        const { size } = level;
        for (let day = 1; day <= 28; day++) {
            const board = buildWordSearch(candidates, `day-${day}`, level)!;
            const backwards = board.words.filter(({ cells: [first, second] }) => {
                const columns = (second % size) - (first % size);
                return columns < 0 || (columns === 0 && second < first);
            });
            expect(backwards).toHaveLength(3);
        }
    });

    it("is the same for a day whatever the row order", () => {
        expect(
            buildWordSearch([...candidates].reverse(), "2026-12-27", level),
        ).toEqual(buildWordSearch(candidates, "2026-12-27", level));
        expect(buildWordSearch(candidates, "2026-12-28", level)).not.toEqual(
            buildWordSearch(candidates, "2026-12-27", level),
        );
    });

    it("mixes genres when none has enough titles, and gives up without enough", () => {
        const mixed = candidates.map((item, index) => ({
            ...item,
            genre: index % 2 ? "Indie" : "Puzzle",
        }));

        expect(buildWordSearch(mixed, "2026-12-27", level)!.theme).toBeNull();
        expect(buildWordSearch(candidates.slice(0, 3), "x", level)).toBeNull();
    });

    it("builds a board per difficulty and ignores lines that spell nothing", () => {
        const boards = buildWordSearchBoards(candidates, "2026-12-27")!;
        for (const [name, board] of Object.entries(boards)) {
            const { size, words } =
                WORD_SEARCH_LEVELS[name as keyof typeof boards];
            expect(board.rows).toHaveLength(size);
            expect(board.words).toHaveLength(words);
            const play = evaluateWordSearchPaths(
                board,
                board.words.map((word) => [...word.cells].reverse()),
            );
            expect(play.status).toBe("won");
        }
        const row = [0, 1, 2, 3];
        const spelled = boards.hard.words.some(
            (word) => word.cells.join() === row.join(),
        );
        if (!spelled)
            expect(
                evaluateWordSearchPaths(boards.hard, [row]).foundIds,
            ).toEqual([]);
    });
});
