import { randomUUID } from "node:crypto";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { DailyService } from "./daily.service";
import { buildWordSearchBoards } from "./daily-word-search";
import { DailyWordSearchPlayRequestDto } from "./dto/daily-request.dto";
import { DailyPuzzle } from "./entity/daily-puzzle.entity";
import { DailyResult } from "./entity/daily-result.entity";
import { dailyToday, DailyMode, DailyStatus } from "./daily.constants";

// Stays inside its own range so parallel fixtures of the other daily specs survive the cleanup.
const FIXTURE = 840_000;
const NAMES = {
    ranked: "Diablo Fallout Skyrim Fable Gothic Mother Kenshi Quake",
    guest: "Celeste Limbo Rayman Braid Inside Kirby Crash Spyro",
};

describe("Daily word search on MySQL", () => {
    let dataSource: DataSource;
    let service: DailyService;
    let puzzle: DailyPuzzle;
    const users: string[] = [];

    const boardsOf = (names: string, offset: number) =>
        buildWordSearchBoards(
            names.split(" ").map((name, index) => ({
                gameId: FIXTURE + offset + index,
                name,
                genre: null,
            })),
            names,
        )!;
    const ranked = boardsOf(NAMES.ranked, 0);
    const guest = boardsOf(NAMES.guest, 100);

    const createUser = async () => {
        const id = randomUUID();
        await dataSource.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [id, `ws_${id.slice(0, 8)}`],
        );
        users.push(id);
        return id;
    };

    const cleanup = async () => {
        await dataSource.query(
            "DELETE FROM daily_puzzle WHERE number BETWEEN ? AND ?",
            [FIXTURE, FIXTURE + 999],
        );
        await dataSource.query("DELETE FROM game_cover WHERE gameId = ?", [
            ranked.hard.words[0].gameId,
        ]);
    };

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        const cover = ranked.hard.words[0];
        await dataSource.query(
            "INSERT IGNORE INTO game (id, name, slug) VALUES (?, ?, ?)",
            [cover.gameId, cover.name, `word-search-${cover.gameId}`],
        );
        await cleanup();
        await dataSource.query(
            "INSERT INTO game_cover (id, url, gameId) VALUES (?, ?, ?)",
            [cover.gameId, "//images.igdb.com/t_thumb/a.jpg", cover.gameId],
        );
        service = new DailyService(
            dataSource.getRepository(DailyPuzzle),
            dataSource.getRepository(DailyResult),
            dataSource,
            { get: async () => undefined, set: async () => undefined } as any,
            { getOrThrow: () => "integration-secret" } as any,
            {
                weeklyEntry: async () => null,
                summaryAfterPlay: async () => undefined,
                recompute: async () => undefined,
            } as any,
        );
        puzzle = await dataSource.getRepository(DailyPuzzle).save({
            kind: "daily" as const,
            mode: DailyMode.WORD_SEARCH,
            number: FIXTURE,
            date: dailyToday(),
            gameId: 1,
            meta: { wordSearch: ranked, wordSearchGuest: guest },
            source: "admin" as const,
        });
    }, 120000);

    afterAll(async () => {
        if (!dataSource?.isInitialized) return;
        await cleanup();
        for (const id of users)
            await dataSource.query("DELETE FROM profile WHERE userId = ?", [
                id,
            ]);
        await dataSource.destroy();
    });

    it("keeps a signed-in play through reloads and wrong lines", async () => {
        const userId = await createUser();
        const { words, rows } = ranked.hard;
        await service.playWordSearch(userId, puzzle.id, {
            start: true,
            difficulty: "hard",
        });
        const first = await service.playWordSearch(userId, puzzle.id, {
            paths: [words[0].cells],
        });
        expect(first.rows).toEqual(rows);
        expect(first.words[0].coverUrl).toBe(
            "https://images.igdb.com/t_cover_big/a.jpg",
        );
        // A hidden word gives nothing away before it is found.
        expect(first.words[1]).toEqual({
            gameId: -2,
            name: "",
            letters: "",
            length: words[1].letters.length,
        });

        for (const paths of [undefined, [words[0].cells]]) {
            const again = await service.playWordSearch(userId, puzzle.id, {
                paths,
            });
            expect(again.attempts).toBe(1);
            expect(again.startedAt).toBe(first.startedAt);
        }

        const won = await service.playWordSearch(userId, puzzle.id, {
            paths: words.map((word) => word.cells),
        });
        expect(won.status).toBe(DailyStatus.WON);
        const reopened = await service.playWordSearch(userId, puzzle.id, {});
        expect(reopened.status).toBe(DailyStatus.WON);
        expect(reopened.rows).toEqual(rows);
    });

    it("gives guests another board, also after importing its finish", async () => {
        const paths = guest.hard.words.map((word) => word.cells);
        const won = await service.playWordSearch(undefined, puzzle.id, {
            difficulty: "hard",
            startedAt: new Date(),
            paths,
        });
        expect(won.status).toBe(DailyStatus.WON);
        expect(won.rows).toEqual(guest.hard.rows);
        expect(won.rows).not.toEqual(ranked.hard.rows);
        expect(won.answer).toBeUndefined();

        const userId = await createUser();
        const item = { puzzleId: puzzle.id, guesses: [], elapsedSeconds: 30 };
        expect(
            await service.importResults(userId, {
                results: [
                    { ...item, difficulty: "hard", wordSearchPaths: paths },
                ],
            }),
        ).toEqual({ imported: 1 });
        const opened = await service.playWordSearch(userId, puzzle.id, {});
        expect(opened.rows).toEqual(guest.hard.rows);
        expect(opened.words.every((word) => word.cells)).toBe(true);
    });

    it("lists word search only when it is asked for", async () => {
        const ids = async (wordSearch: boolean) =>
            (await service.findToday(undefined, wordSearch)).puzzles.map(
                (item) => item.id,
            );
        expect(await ids(false)).not.toContain(puzzle.id);
        expect(await ids(true)).toContain(puzzle.id);
    });

    it("rejects a guest start that is not a real instant", async () => {
        const errors = (startedAt: string) =>
            validate(
                plainToInstance(DailyWordSearchPlayRequestDto, { startedAt }),
            );
        expect(await errors("2026-W01")).toHaveLength(1);
        expect(await errors("2026-12-27T12:00:00.000Z")).toHaveLength(0);
    });
});
