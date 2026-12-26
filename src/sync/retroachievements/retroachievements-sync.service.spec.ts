jest.mock("axios");
import axios from "axios";
import { Logger } from "@nestjs/common";
import { RetroAchievementsSyncService } from "./retroachievements-sync.service";
import { ProviderSyncError } from "../provider-sync.error";
import { setPlayerProviderBudget } from "../player-provider-budget.service";
import { runPlayerSyncAttempt } from "../player-sync-attempt";

const get = jest.mocked(axios.get);
const API_KEY = "secret-ra-key";
const ULID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const configGet: jest.Mock<string | undefined, [string]> = jest.fn(
    (name: string) =>
        name === "RETROACHIEVEMENTS_API_KEY" ? API_KEY : undefined,
);
const service = new RetroAchievementsSyncService({
    get: configGet,
} as any);
const budgetRun = jest.fn();

const respond = (data: unknown) => get.mockResolvedValueOnce({ data });
const progress = (overrides: object = {}) => ({
    GameID: 1441,
    Title: "Sonic",
    ConsoleID: 1,
    ConsoleName: "Mega Drive",
    MaxPossible: 100,
    NumAwarded: 5,
    NumAwardedHardcore: 3,
    MostRecentAwardedDate: "2026-12-01 10:20:30",
    ...overrides,
});

beforeEach(() => {
    jest.clearAllMocks();
    get.mockReset();
    budgetRun.mockImplementation((_provider: string, work: () => any) =>
        work(),
    );
    configGet.mockImplementation((name: string) =>
        name === "RETROACHIEVEMENTS_API_KEY" ? API_KEY : undefined,
    );
    (service as any).pacingMs = 0;
    setPlayerProviderBudget({ run: budgetRun } as any);
});

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
});

describe("RetroAchievementsSyncService.resolveUserInfo", () => {
    it("rejects invalid identifiers before making a call", async () => {
        for (const value of ["a", "bad name!", "x".repeat(21), " "])
            await expect(service.resolveUserInfo(value)).rejects.toMatchObject({
                status: 400,
            });
        expect(get).not.toHaveBeenCalled();
    });

    it("trims and resolves a username or a ULID", async () => {
        respond({ User: "Canonical", ULID });
        await expect(service.resolveUserInfo("  Canonical  ")).resolves.toEqual(
            { userId: ULID, username: "Canonical" },
        );
        expect(get).toHaveBeenCalledWith(
            "https://retroachievements.org/API/API_GetUserProfile.php",
            expect.objectContaining({
                params: { u: "Canonical", y: API_KEY },
                timeout: 30_000,
            }),
        );
        expect(get.mock.calls[0][1]).not.toHaveProperty("headers");

        respond({ User: "Canonical", ULID });
        await expect(service.resolveUserInfo(` ${ULID} `)).resolves.toEqual({
            userId: ULID,
            username: "Canonical",
        });
        expect(get.mock.calls[1][1]?.params).toEqual({
            u: ULID,
            y: API_KEY,
        });
    });

    it.each([404, 422])(
        "reports an unknown user as a client error for HTTP %i",
        async (status) => {
            get.mockRejectedValueOnce({ response: { status } });
            await expect(
                service.resolveUserInfo("ghost"),
            ).rejects.toMatchObject({ status: 400 });
        },
    );

    it("reports a profile body without User/ULID as user not found", async () => {
        respond([]);
        await expect(service.resolveUserInfo("ghost")).rejects.toMatchObject({
            status: 400,
        });
    });
});

describe("RetroAchievementsSyncService key handling", () => {
    it("warns at startup and fails as unavailable without the key", async () => {
        const warn = jest
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        const missing = new RetroAchievementsSyncService({
            get: jest.fn(),
        } as any);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("RETROACHIEVEMENTS_API_KEY"),
        );
        await expect(missing.getLibrary(ULID)).rejects.toMatchObject({
            outcome: "unavailable",
        });
        expect(get).not.toHaveBeenCalled();
    });

    it.each([401, 403])(
        "maps a %i key rejection to unavailable without exposing the key",
        async (status) => {
            const key = "super-secret-key";
            configGet.mockImplementation((name: string) =>
                name === "RETROACHIEVEMENTS_API_KEY" ? key : undefined,
            );
            const errorLog = jest
                .spyOn((service as any).logger, "error")
                .mockImplementation(() => undefined);
            get.mockRejectedValueOnce({
                response: { status },
                config: {
                    params: { y: key },
                    url: `https://retroachievements.org/API/x?y=${key}`,
                },
            });
            let caught: unknown;
            try {
                await service.getLibrary(ULID);
            } catch (error) {
                caught = error;
            }
            expect(caught).toBeInstanceOf(ProviderSyncError);
            expect(caught).toMatchObject({ outcome: "unavailable" });
            expect((caught as ProviderSyncError).message).not.toContain(key);
            expect(String(caught)).not.toContain(key);
            expect(JSON.stringify(caught)).not.toContain(key);
            expect((caught as Error).cause).toBeUndefined();
            expect(errorLog).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(errorLog.mock.calls)).not.toContain(key);
        },
    );

    it("returns 503 for a rejected key during user resolution", async () => {
        const errorLog = jest
            .spyOn((service as any).logger, "error")
            .mockImplementation(() => undefined);
        get.mockRejectedValueOnce({ response: { status: 401 } });
        await expect(service.resolveUserInfo("Player")).rejects.toMatchObject({
            status: 503,
        });
        expect(errorLog).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(errorLog.mock.calls)).not.toContain(API_KEY);
    });
});

describe("RetroAchievementsSyncService library", () => {
    it("paginates until Total and converts string numbers and UTC dates", async () => {
        respond({
            Count: 1,
            Total: 2,
            Results: [
                progress({
                    GameID: "1",
                    ConsoleID: "1",
                    MaxPossible: "100",
                    NumAwarded: "5",
                    NumAwardedHardcore: "3",
                    MostRecentAwardedDate: "2026-12-01 10:20:30",
                }),
            ],
        });
        respond({
            Count: 1,
            Total: 2,
            Results: [
                progress({
                    GameID: 2,
                    Title: "Second",
                    MostRecentAwardedDate: null,
                }),
            ],
        });
        await expect(service.getLibrary(ULID)).resolves.toEqual([
            {
                gameId: 1,
                title: "Sonic",
                consoleId: 1,
                consoleName: "Mega Drive",
                maxPossible: 100,
                numAwarded: 5,
                numAwardedHardcore: 3,
                lastAwardedAt: new Date("2026-12-01T10:20:30Z"),
            },
            {
                gameId: 2,
                title: "Second",
                consoleId: 1,
                consoleName: "Mega Drive",
                maxPossible: 100,
                numAwarded: 5,
                numAwardedHardcore: 3,
                lastAwardedAt: null,
            },
        ]);
        expect(get.mock.calls.map(([, options]) => options?.params)).toEqual([
            { u: ULID, c: 500, o: 0, y: API_KEY },
            { u: ULID, c: 500, o: 1, y: API_KEY },
        ]);
    });

    it("keeps a missing or empty console name without failing the library", async () => {
        respond({
            Count: 2,
            Total: 2,
            Results: [
                progress({ GameID: 10, ConsoleName: undefined }),
                progress({ GameID: 11, ConsoleName: "" }),
            ],
        });
        const result = await service.getLibrary(ULID);
        expect(result.map((entry) => entry.consoleName)).toEqual(["", ""]);
    });

    it("accepts a confirmed empty library", async () => {
        respond({ Count: 0, Total: 0, Results: [] });
        await expect(service.getLibrary(ULID)).resolves.toEqual([]);
    });

    it.each([
        { Count: 0, Total: 2, Results: [] },
        { Count: 0, Total: 2 },
        { Results: [] },
        { Total: "nope", Results: [] },
    ])("rejects malformed or stalled pages as incomplete", async (body) => {
        respond(body);
        await expect(service.getLibrary(ULID)).rejects.toMatchObject({
            outcome: "incomplete",
        });
        expect(get).toHaveBeenCalledTimes(1);
    });

    it("drops subsets, duplicate IDs and unsupported consoles", async () => {
        respond({
            Count: 5,
            Total: 5,
            Results: [
                progress({ GameID: 10, Title: "Keep" }),
                progress({ GameID: 11, Title: "Keep [Subset - Bonus]" }),
                progress({ GameID: 12, Title: "WASM", ConsoleID: 72 }),
                progress({ GameID: 10, Title: "Duplicate" }),
                progress({ GameID: 13, Title: "Also keep", ConsoleID: 2 }),
            ],
        });
        const result = await service.getLibrary(ULID);
        expect(result.map((entry) => entry.gameId)).toEqual([10, 13]);
    });

    it("maps recently played games with UTC dates and skips invalid dates", async () => {
        respond([
            { GameID: "1441", LastPlayed: "2026-12-01 10:20:30" },
            { GameID: 2, LastPlayed: "not-a-date" },
        ]);
        await expect(service.getRecentlyPlayed(ULID)).resolves.toEqual(
            new Map([[1441, new Date("2026-12-01T10:20:30Z")]]),
        );
        expect(get.mock.calls[0][1]?.params).toEqual({
            u: ULID,
            c: 50,
            y: API_KEY,
        });
    });
});

describe("RetroAchievementsSyncService games and achievements", () => {
    it("parses unlocks, ordering and empty [] achievements", async () => {
        respond({
            ID: 1441,
            Title: "Sonic",
            ConsoleID: 1,
            NumDistinctPlayers: "1000",
            UserTotalPlaytime: "3600",
            Achievements: {
                3: {
                    ID: "3",
                    Title: "Softcore and hardcore",
                    Description: null,
                    Points: "10",
                    BadgeName: "badge3",
                    NumAwarded: "20",
                    DisplayOrder: 2,
                    DateEarned: "2026-12-01 10:20:30",
                    DateEarnedHardcore: "2026-12-02 10:20:30",
                },
                1: {
                    ID: 1,
                    Title: "Hardcore only",
                    Description: "Desc",
                    Points: 5,
                    BadgeName: "badge1",
                    NumAwarded: 10,
                    DisplayOrder: 1,
                    DateEarnedHardcore: "2026-12-03 11:00:00",
                },
                2: {
                    ID: 2,
                    Title: "Softcore only",
                    Description: "",
                    Points: 15,
                    BadgeName: "badge2",
                    NumAwarded: 30,
                    DisplayOrder: 1,
                    DateEarned: "2026-12-04 09:00:00",
                },
                4: {
                    ID: 4,
                    Title: "Invalid date",
                    Points: 15,
                    BadgeName: "badge4",
                    NumAwarded: 30,
                    DisplayOrder: 3,
                    DateEarned: "invalid",
                },
            },
        });
        const progressResult = await service.getGameProgress(ULID, 1441);
        expect(progressResult).toMatchObject({
            gameId: 1441,
            title: "Sonic",
            consoleId: 1,
            numDistinctPlayers: 1000,
            playtimeSeconds: 3600,
        });
        expect(progressResult.achievements).toEqual([
            expect.objectContaining({
                id: "1",
                description: "Desc",
                points: 5,
                badgeUrl:
                    "https://media.retroachievements.org/Badge/badge1.png",
                numAwarded: 10,
                obtainedAt: new Date("2026-12-03T11:00:00Z"),
            }),
            expect.objectContaining({
                id: "2",
                obtainedAt: new Date("2026-12-04T09:00:00Z"),
            }),
            expect.objectContaining({
                id: "3",
                description: null,
                points: 10,
                badgeUrl:
                    "https://media.retroachievements.org/Badge/badge3.png",
                numAwarded: 20,
                obtainedAt: new Date("2026-12-01T10:20:30Z"),
            }),
            expect.objectContaining({ id: "4", obtainedAt: null }),
        ]);
        expect(progressResult.achievements.map((a) => a.id)).toEqual([
            "1",
            "2",
            "3",
            "4",
        ]);
        expect(get.mock.calls[0][1]?.params).toEqual({
            u: ULID,
            g: 1441,
            y: API_KEY,
        });

        respond({
            ID: 7,
            Title: "Empty",
            ConsoleID: 4,
            NumDistinctPlayers: 10,
            Achievements: [],
        });
        await expect(service.getGameProgress(ULID, 7)).resolves.toEqual({
            gameId: 7,
            title: "Empty",
            consoleId: 4,
            numDistinctPlayers: 10,
            achievements: [],
            playtimeSeconds: 0,
        });
    });

    it("marks an unknown game as unsupported and leaves catalogue unlocks null", async () => {
        respond([]);
        await expect(service.getGame("999")).rejects.toMatchObject({
            outcome: "unsupported",
        });

        respond({
            ID: 8,
            Title: "Catalogue",
            ConsoleID: 4,
            NumDistinctPlayers: 10,
            Achievements: {
                1: {
                    ID: 1,
                    Title: "A",
                    Points: 5,
                    BadgeName: "b",
                    NumAwarded: 1,
                    DateEarned: "2026-12-01 10:00:00",
                },
            },
        });
        const game = await service.getGame(8);
        expect(game.achievements[0]).toMatchObject({
            description: null,
            badgeUrl: "https://media.retroachievements.org/Badge/b.png",
            obtainedAt: null,
        });
        expect(get.mock.calls[1][1]?.params).toEqual({
            i: 8,
            y: API_KEY,
        });
    });

    it("shares one game progress call within a sync attempt", async () => {
        respond({
            ID: 7,
            Title: "Empty",
            ConsoleID: 4,
            NumDistinctPlayers: 10,
            Achievements: [],
            UserTotalPlaytime: 0,
        });
        await runPlayerSyncAttempt(async () => {
            const [first, second] = await Promise.all([
                service.getGameProgress(ULID, 7),
                service.getGameProgress(ULID, 7),
            ]);
            expect(first).toEqual(second);
        });
        expect(get).toHaveBeenCalledTimes(1);
    });
});

describe("RetroAchievementsSyncService pacing", () => {
    it("holds the permit at least 1500 ms on success and on failure", async () => {
        jest.useFakeTimers();
        const paced = new RetroAchievementsSyncService({
            get: configGet,
        } as any);
        get.mockResolvedValueOnce({
            data: { Count: 0, Total: 0, Results: [] },
        });
        let succeeded = false;
        const success = paced.getLibrary(ULID).then(() => {
            succeeded = true;
        });
        await jest.advanceTimersByTimeAsync(0);
        await jest.advanceTimersByTimeAsync(1499);
        expect(succeeded).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        await success;
        expect(succeeded).toBe(true);

        get.mockRejectedValueOnce({ response: { status: 500 } });
        let failed = false;
        const failure = paced.getLibrary(ULID).catch(() => {
            failed = true;
        });
        await jest.advanceTimersByTimeAsync(0);
        await jest.advanceTimersByTimeAsync(1499);
        expect(failed).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        await failure;
        expect(failed).toBe(true);
    });
});

describe("RetroAchievementsSyncService.getHashedGames", () => {
    const listed = (overrides: object = {}) => ({
        ID: 7,
        Title: "Sonic",
        Hashes: ["B".repeat(32), "a".repeat(32), "not a hash"],
        ...overrides,
    });

    it("reads the games with achievements of a console in a stable form", async () => {
        respond([
            listed({ ID: 9, Title: "Later" }),
            listed(),
            listed({ ID: 8, Title: "Sonic [Subset - Bonus]" }),
            listed({ ID: 10, Hashes: [] }),
        ]);
        const hashes = ["a".repeat(32), "b".repeat(32)];
        expect(await service.getHashedGames(1)).toEqual([
            { id: 7, title: "Sonic", hashes },
            { id: 9, title: "Later", hashes },
        ]);
        expect(get.mock.calls[0][1]?.params).toMatchObject({
            i: 1,
            f: 1,
            h: 1,
        });
    });

    it.each([{}, [listed({ ID: "x" })], [listed({ Hashes: undefined })]])(
        "rejects an incomplete list",
        async (data) => {
            respond(data);
            await expect(service.getHashedGames(1)).rejects.toMatchObject({
                outcome: "incomplete",
            });
        },
    );
});
