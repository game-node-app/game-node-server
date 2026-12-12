import { ConnectionProviderRegistry } from "../../connection/connection-provider.registry";
import {
    playerStateFixture,
    playerOwner,
} from "../../sync/player-data/player-sync.fixture";
import { PLAYTIME_WATCH_QUEUE_JOB_NAME } from "./playtime-watch.constants";
import { PlaytimeWatchProcessor } from "./playtime-watch.processor";
import { XboxSyncService } from "../../sync/xbox/xbox-sync.service";
import { callXboxAPI } from "../../sync/xbox/client/callXboxApi";
import { setCacheManager } from "../../utils/cacheable";
import { SteamSyncService } from "../../sync/steam/steam-sync.service";
import { generateChecksum } from "../../utils/checksum";
import { EConnectionType } from "../../connection/connections.constants";
import { EGameExternalGameCategory } from "../../game/game-repository/game-repository.constants";
import dayjs from "dayjs";
import duration from "dayjs/plugin/duration";

dayjs.extend(duration);

function batchPlaytimeFixture(service: any) {
    return {
        ...service,
        findForImport: jest.fn(
            async (userId: string, source: string, gameIds: number[]) => {
                const rows = await Promise.all(
                    gameIds.map(
                        async (gameId) =>
                            [gameId, await service.findOne?.()] as const,
                    ),
                );
                return new Map(
                    rows
                        .filter(([, row]) => row)
                        .map(([gameId, row]) => [
                            `${gameId}:${source === "steam" ? 6 : 49}`,
                            row,
                        ]),
                );
            },
        ),
        saveImported: jest.fn(async (playtimes) => {
            for (const playtime of playtimes) await service.save(playtime);
        }),
    };
}

jest.mock("../../sync/xbox/client/callXboxApi", () => ({
    callXboxAPI: jest.fn(),
}));

test("playtime executes the registered handler and rejects missing capabilities", async () => {
    const registry = new ConnectionProviderRegistry();
    const processor = new PlaytimeWatchProcessor(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        registry,
        {} as any,
        {} as any,
        {} as any,
    );
    const handler = jest.fn().mockResolvedValue({ outcome: "empty" });
    registry.register({
        ...registry.get("steam"),
        type: "future" as any,
        syncHandlers: { fetchPlaytime: handler },
    });
    const job = { data: { userId: "user" } } as any;
    await expect(processor.updatePlaytimeInfo("future", job)).resolves.toEqual({
        outcome: "empty",
    });
    expect(handler).toHaveBeenCalledWith(job);
    registry.get("future").syncHandlers = {};
    await expect(
        processor.updatePlaytimeInfo("future", job),
    ).rejects.toMatchObject({ name: "UnrecoverableError" });
});

test("a capped TitleHub response leaves previous playtime and queued achievements untouched", async () => {
    setCacheManager({
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn(),
    } as any);
    jest.mocked(callXboxAPI).mockResolvedValue({
        titles: Array(5000).fill({ titleId: "1" }),
    } as any);
    const xbox = new XboxSyncService(
        { getUserAuthCredentials: jest.fn().mockResolvedValue({}) } as any,
        {} as any,
    );
    const save = jest.fn();
    const enqueue = jest.fn();
    const processor = new PlaytimeWatchProcessor(
        batchPlaytimeFixture({ save }) as any,
        {
            findOneByUserIdAndTypeOrFail: jest
                .fn()
                .mockResolvedValue({ sourceUserId: "account" }),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        xbox,
        {} as any,
        { addUserSyncJob: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
    );
    await expect(
        processor.updateXboxPlaytimeInfo({ data: { userId: "user" } } as any),
    ).rejects.toThrow("Incomplete Xbox TitleHub");
    expect(save).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
});

test("a late PSN library cannot reach playtime writes or achievement admission", async () => {
    const {
        runPlayerSyncAttempt,
        PLAYER_ATTEMPT_TIMEOUT_MS,
    } = require("../../sync/player-sync-attempt");
    jest.useFakeTimers();
    let finish!: (value: any[]) => void;
    const save = jest.fn();
    const enqueue = jest.fn();
    const processor = new PlaytimeWatchProcessor(
        batchPlaytimeFixture({ save }) as any,
        {
            findOneByUserIdAndTypeOrFail: jest
                .fn()
                .mockResolvedValue({ sourceUserId: "account" }),
        } as any,
        {
            getExternalGamesForSourceIds: jest.fn().mockResolvedValue([]),
            registerUnmappedGames: jest.fn().mockResolvedValue(undefined),
        } as any,
        {} as any,
        {} as any,
        {
            getAllGames: jest.fn(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    }),
            ),
            getUserTrophyTitles: jest.fn().mockResolvedValue([]),
        } as any,
        {} as any,
        {} as any,
        { addUserSyncJob: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
    );
    try {
        const pending = runPlayerSyncAttempt(() =>
            processor.updatePsnPlaytimeInfo({
                data: { userId: "user" },
            } as any),
        );
        // Bun's `rejects` matcher blocks until the promise settles, which never happens
        // while the deadline timer is frozen; assert only after advancing.
        pending.catch(() => undefined);
        await jest.advanceTimersByTimeAsync(PLAYER_ATTEMPT_TIMEOUT_MS);
        finish([{ name: "fixture", concept: { id: "1" } }]);
        await expect(pending).rejects.toThrow("attempt deadline exceeded");
        expect(save).not.toHaveBeenCalled();
        expect(enqueue).not.toHaveBeenCalled();
    } finally {
        jest.useRealTimers();
    }
});

it.each(["steam", "psn", "xbox"])(
    "reports a complete empty %s library as normal success",
    async (source) => {
        const save = jest.fn();
        const enqueue = jest.fn();
        const processor = new PlaytimeWatchProcessor(
            batchPlaytimeFixture({ save }) as any,
            {
                findOneByUserIdAndTypeOrFail: jest
                    .fn()
                    .mockResolvedValue({ sourceUserId: "fixture" }),
            } as any,
            {} as any,
            {} as any,
            { getLibraryGames: jest.fn().mockResolvedValue([]) } as any,
            {
                getAllGames: jest.fn().mockResolvedValue([]),
                getUserTrophyTitles: jest.fn().mockResolvedValue([]),
            } as any,
            { getAllGames: jest.fn().mockResolvedValue([]) } as any,
            {} as any,
            { addUserSyncJob: enqueue } as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {} as any,
        );
        const updateProgress = jest.fn().mockResolvedValue(undefined);
        const job = {
            name: PLAYTIME_WATCH_QUEUE_JOB_NAME,
            data: {
                userId: "user",
                source,
                owner: playerOwner("user", source),
            },
            updateProgress,
        } as any;
        // Use the actual queue name constant so this also checks worker dispatch.
        job.name =
            require("./playtime-watch.constants").PLAYTIME_WATCH_QUEUE_JOB_NAME;
        if (source === "steam") await processor.updateSteamPlaytimeInfo(job);
        else if (source === "psn") await processor.updatePsnPlaytimeInfo(job);
        else await processor.updateXboxPlaytimeInfo(job);
        expect(updateProgress).toHaveBeenCalledWith({ totalUpdatedGames: 0 });
        expect(save).not.toHaveBeenCalled();
        expect(enqueue).not.toHaveBeenCalled();
    },
);

test("legacy jobs never reach provider work", async () => {
    const {
        PlayerSyncOwnershipLost,
    } = require("../../sync/player-data/player-sync-state.service");
    const state = playerStateFixture();
    state.runOwned.mockRejectedValue(new PlayerSyncOwnershipLost());
    const processor = new PlaytimeWatchProcessor(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
    );
    const fetch = jest.spyOn(processor, "updateSteamPlaytimeInfo");
    await expect(
        processor.process({
            name: PLAYTIME_WATCH_QUEUE_JOB_NAME,
            data: {
                userId: "user",
                source: "steam",
                owner: playerOwner("user"),
            },
        } as any),
    ).resolves.toEqual({ outcome: "legacy-skip" });
    expect(fetch).not.toHaveBeenCalled();
});

test("Steam selection uses recent-list data for timestamp-free and Family Sharing games", async () => {
    const owned = [
        {
            game: { id: 42 },
            name: "Recent override",
            minutes: 5,
            recentMinutes: 0,
            lastPlayedTimestamp: 123,
        },
    ];
    const snapshots = [
        [
            {
                game: { id: 42 },
                name: "Recent override",
                minutes: 90,
                recentMinutes: 10,
            },
            {
                game: { id: 43 },
                name: "Family Sharing",
                minutes: 60,
                recentMinutes: 3,
            },
        ],
        [
            {
                game: { id: 42 },
                name: "Recent override",
                minutes: 100,
                recentMinutes: 11,
            },
            {
                game: { id: 43 },
                name: "Family Sharing",
                minutes: 60,
                recentMinutes: 4,
            },
        ],
    ];
    const steam = Object.assign(Object.create(SteamSyncService.prototype), {
        getAllGames: jest.fn().mockResolvedValue(owned),
        getRecentlyPlayedGames: jest
            .fn()
            .mockResolvedValueOnce(snapshots[0])
            .mockResolvedValueOnce(snapshots[1]),
    });
    const mappedGames = [
        { id: 501, gameId: 101, uid: "42", name: "Recent override" },
        { id: 502, gameId: 102, uid: "43", name: "Family Sharing" },
    ];
    const enqueue = jest.fn();
    const processor = new PlaytimeWatchProcessor(
        batchPlaytimeFixture({
            findOne: jest.fn().mockResolvedValue(undefined),
            save: jest.fn(),
        }) as any,
        {
            findOneByUserIdAndTypeOrFail: jest
                .fn()
                .mockResolvedValue({ sourceUserId: "account" }),
        } as any,
        {
            getExternalGamesForSourceIds: jest
                .fn()
                .mockResolvedValue(mappedGames),
            registerUnmappedGames: jest.fn().mockResolvedValue(undefined),
        } as any,
        {} as any,
        steam,
        {} as any,
        {} as any,
        {} as any,
        { addUserSyncJob: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
    );
    const job = { data: { userId: "user" }, updateProgress: jest.fn() } as any;

    await processor.updateSteamPlaytimeInfo(job);
    await processor.updateSteamPlaytimeInfo(job);

    expect(steam.getAllGames).toHaveBeenCalledTimes(2);
    expect(steam.getRecentlyPlayedGames).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenNthCalledWith(
        1,
        "user",
        501,
        EConnectionType.STEAM,
        generateChecksum([[42, 90, 10]]),
    );
    expect(enqueue).toHaveBeenNthCalledWith(
        2,
        "user",
        502,
        EConnectionType.STEAM,
        generateChecksum([[43, 60, 3]]),
    );
    expect(enqueue).toHaveBeenNthCalledWith(
        3,
        "user",
        501,
        EConnectionType.STEAM,
        generateChecksum([[42, 100, 11]]),
    );
    expect(enqueue).toHaveBeenNthCalledWith(
        4,
        "user",
        502,
        EConnectionType.STEAM,
        generateChecksum([[43, 60, 4]]),
    );
});

test("PSN title progress fingerprints keep same-service communication IDs distinct", async () => {
    const mappings = [
        { npCommunicationId: "comm-a", npServiceName: "trophy2" },
        { npCommunicationId: "comm-b", npServiceName: "trophy2" },
    ];
    const userTrophyTitles = [
        {
            npCommunicationId: "comm-b",
            npServiceName: "trophy2",
            trophySetVersion: "1",
            lastUpdatedDateTime: "2026-10-20T00:00:00Z",
            progress: 30,
            earnedTrophies: { bronze: 3, silver: 0, gold: 0, platinum: 0 },
        },
        {
            npCommunicationId: "comm-a",
            npServiceName: "trophy2",
            trophySetVersion: "1",
            lastUpdatedDateTime: "2026-10-20T00:00:00Z",
            progress: 15,
            earnedTrophies: { bronze: 1, silver: 0, gold: 0, platinum: 0 },
        },
    ];
    const changedTrophyTitles = [
        userTrophyTitles[0],
        {
            ...userTrophyTitles[1],
            lastUpdatedDateTime: "2026-10-24T00:00:00Z",
            progress: 16,
        },
    ];
    const userGames = [
        {
            concept: { id: "1" },
            category: "ps4_game",
            firstPlayedDateTime: "2025-01-01T00:00:00Z",
            lastPlayedDateTime: "2026-10-20T00:00:00Z",
            playDuration: "PT1H",
            playCount: 1,
        },
    ];
    const enqueue = jest.fn();
    const upsertPsnMappings = jest.fn().mockResolvedValue(undefined);
    const processor = new PlaytimeWatchProcessor(
        batchPlaytimeFixture({
            findOne: jest.fn().mockResolvedValue(undefined),
            save: jest.fn(),
        }) as any,
        {
            findOneByUserIdAndTypeOrFail: jest
                .fn()
                .mockResolvedValue({ sourceUserId: "account" }),
        } as any,
        {
            getExternalGamesForSourceIds: jest.fn().mockResolvedValue([
                {
                    id: 503,
                    uid: "1",
                    gameId: 103,
                    name: "Mapped PSN game",
                    psnExtraMappings: mappings,
                },
            ]),
            registerUnmappedGames: jest.fn().mockResolvedValue(undefined),
        } as any,
        { upsertPsnMappings } as any,
        {} as any,
        {
            getAllGames: jest.fn().mockResolvedValue(userGames),
            getUserTrophyTitles: jest
                .fn()
                .mockResolvedValueOnce(userTrophyTitles)
                .mockResolvedValueOnce(changedTrophyTitles),
        } as any,
        {} as any,
        {
            getGamePlatformsMap: jest
                .fn()
                .mockResolvedValue(
                    new Map([["PS4", { id: 48, abbreviation: "PS4" }]]),
                ),
        } as any,
        { addUserSyncJob: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
    );
    const job = { data: { userId: "user" }, updateProgress: jest.fn() } as any;

    await processor.updatePsnPlaytimeInfo(job);
    await processor.updatePsnPlaytimeInfo(job);

    expect(upsertPsnMappings).toHaveBeenCalledTimes(4);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls[0]).toEqual([
        "user",
        503,
        EConnectionType.PSN,
        generateChecksum([
            [
                "comm-a:trophy2",
                "1",
                "2026-10-20T00:00:00Z",
                15,
                { bronze: 1, silver: 0, gold: 0, platinum: 0 },
            ],
            [
                "comm-b:trophy2",
                "1",
                "2026-10-20T00:00:00Z",
                30,
                { bronze: 3, silver: 0, gold: 0, platinum: 0 },
            ],
        ]),
    ]);
    expect(enqueue.mock.calls[1][3]).not.toBe(enqueue.mock.calls[0][3]);
    expect(enqueue.mock.calls[1][3]).toBe(
        generateChecksum([
            [
                "comm-a:trophy2",
                "1",
                "2026-10-24T00:00:00Z",
                16,
                { bronze: 1, silver: 0, gold: 0, platinum: 0 },
            ],
            [
                "comm-b:trophy2",
                "1",
                "2026-10-20T00:00:00Z",
                30,
                { bronze: 3, silver: 0, gold: 0, platinum: 0 },
            ],
        ]),
    );
});

test("Xbox achievement selection follows title progress when playtime stats are absent", async () => {
    const titles = [
        {
            productId: "product",
            titleId: "title",
            achievement: { currentAchievements: 1, totalAchievements: 5 },
            titleHistory: { lastTimePlayed: null },
            devices: [],
        },
        {
            productId: "product",
            titleId: "title",
            achievement: { currentAchievements: 2, totalAchievements: 5 },
            titleHistory: { lastTimePlayed: null },
            devices: [],
        },
    ];
    const events: string[] = [];
    const enqueue = jest.fn(async () => events.push("achievement"));
    const getBatchMinutesPlayed = jest.fn(async () => {
        events.push("statistics");
        return [];
    });
    const processor = new PlaytimeWatchProcessor(
        batchPlaytimeFixture({ findOne: jest.fn(), save: jest.fn() }) as any,
        {
            findOneByUserIdAndTypeOrFail: jest
                .fn()
                .mockResolvedValue({ sourceUserId: "account" }),
        } as any,
        {
            getExternalGamesForSourceIds: jest
                .fn()
                .mockResolvedValue([
                    { id: 601, uid: "product", gameId: 701, name: "Xbox game" },
                ]),
            registerUnmappedGames: jest.fn().mockResolvedValue(undefined),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        {
            getAllGames: jest
                .fn()
                .mockResolvedValueOnce([titles[0]])
                .mockResolvedValueOnce([titles[1]]),
            getBatchMinutesPlayed,
        } as any,
        { getGamePlatformsMap: jest.fn().mockResolvedValue(new Map()) } as any,
        { addUserSyncJob: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
    );
    const job = { data: { userId: "user" }, updateProgress: jest.fn() } as any;

    await processor.updateXboxPlaytimeInfo(job);
    await processor.updateXboxPlaytimeInfo(job);

    expect(events).toEqual([
        "achievement",
        "statistics",
        "achievement",
        "statistics",
    ]);
    expect(getBatchMinutesPlayed).toHaveBeenNthCalledWith(
        1,
        "user",
        "account",
        ["title"],
    );
    expect(enqueue).toHaveBeenNthCalledWith(
        1,
        "user",
        601,
        EConnectionType.XBOX,
        generateChecksum([
            "title",
            { currentAchievements: 1, totalAchievements: 5 },
            null,
        ]),
    );
    expect(enqueue).toHaveBeenNthCalledWith(
        2,
        "user",
        601,
        EConnectionType.XBOX,
        generateChecksum([
            "title",
            { currentAchievements: 2, totalAchievements: 5 },
            null,
        ]),
    );
});

test("PSN maps persist before one enqueue per concept and same-name titles stay unmapped", async () => {
    const category = EGameExternalGameCategory.PlaystationStoreUs;
    const userGames = [
        {
            concept: { id: "1" },
            name: "Same display name",
            category: "ps4_game",
            firstPlayedDateTime: "2025-01-01T00:00:00Z",
            lastPlayedDateTime: "2026-10-20T00:00:00Z",
            playDuration: "PT1H",
            playCount: 1,
        },
        {
            concept: { id: "1" },
            name: "Same display name",
            category: "ps5_native_game",
            firstPlayedDateTime: "2025-01-01T00:00:00Z",
            lastPlayedDateTime: "2026-10-20T00:00:00Z",
            playDuration: "PT1H",
            playCount: 1,
        },
        {
            concept: { id: "2" },
            name: "Same display name",
            category: "ps4_game",
            firstPlayedDateTime: "2025-01-01T00:00:00Z",
            lastPlayedDateTime: "2026-10-20T00:00:00Z",
            playDuration: "PT1H",
            playCount: 1,
        },
    ];
    const mappings = [
        {
            externalGameId: 503,
            npCommunicationId: "verified-concept",
            npServiceName: "trophy2",
        },
    ];
    const externalGame = {
        id: 503,
        uid: "1",
        gameId: 103,
        name: "Same display name",
        psnExtraMappings: mappings,
    };
    const titles = [
        {
            npCommunicationId: "verified-concept",
            npServiceName: "trophy2",
            trophySetVersion: "1",
            lastUpdatedDateTime: "2026-10-20T00:00:00Z",
            progress: 42,
            earnedTrophies: { bronze: 2, silver: 0, gold: 0, platinum: 0 },
            titleName: "Same display name",
        },
        {
            npCommunicationId: "ambiguous-name-only",
            npServiceName: "trophy2",
            progress: 99,
            titleName: "Same display name",
        },
    ];
    const events: string[] = [];
    const upsertPsnMappings = jest.fn(async () => {
        events.push("mapping-started");
        await Promise.resolve();
        events.push("mapping-persisted");
    });
    const enqueue = jest.fn(async () => {
        events.push("enqueue");
    });
    const registerUnmappedGames = jest.fn().mockResolvedValue(undefined);
    const save = jest.fn();
    const processor = new PlaytimeWatchProcessor(
        batchPlaytimeFixture({
            findOne: jest.fn().mockResolvedValue(undefined),
            save,
        }) as any,
        {
            findOneByUserIdAndTypeOrFail: jest
                .fn()
                .mockResolvedValue({ sourceUserId: "account" }),
        } as any,
        {
            getExternalGamesForSourceIds: jest
                .fn()
                .mockResolvedValue([externalGame]),
            registerUnmappedGames,
        } as any,
        { upsertPsnMappings } as any,
        {} as any,
        {
            getAllGames: jest.fn().mockResolvedValue(userGames),
            getUserTrophyTitles: jest.fn().mockResolvedValue(titles),
        } as any,
        {} as any,
        {
            getGamePlatformsMap: jest.fn().mockResolvedValue(
                new Map([
                    ["PS4", { id: 48, abbreviation: "PS4" }],
                    ["PS5", { id: 167, abbreviation: "PS5" }],
                ]),
            ),
        } as any,
        { addUserSyncJob: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
    );

    await processor.updatePsnPlaytimeInfo({
        data: { userId: "user" },
        updateProgress: jest.fn(),
    } as any);

    expect(registerUnmappedGames).toHaveBeenCalledWith(
        category,
        [{ sourceUid: "2", name: "Same display name" }],
        "user",
    );
    expect(upsertPsnMappings).toHaveBeenCalledWith(mappings[0]);
    expect(events).toEqual(["mapping-started", "mapping-persisted", "enqueue"]);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(2);
    expect(
        save.mock.calls.map(([playtime]) => playtime.totalPlayCount),
    ).toEqual([1, 1]);
    expect(enqueue).toHaveBeenCalledWith(
        "user",
        503,
        EConnectionType.PSN,
        generateChecksum([
            [
                "verified-concept:trophy2",
                "1",
                "2026-10-20T00:00:00Z",
                42,
                { bronze: 2, silver: 0, gold: 0, platinum: 0 },
            ],
        ]),
    );
    const admissionFailure = new Error("Redis unavailable");
    const previousEventCount = events.length;
    enqueue.mockRejectedValueOnce(admissionFailure);
    await expect(
        processor.updatePsnPlaytimeInfo({
            data: { userId: "user" },
            updateProgress: jest.fn(),
        } as any),
    ).rejects.toBe(admissionFailure);
    expect(events.slice(previousEventCount)).toEqual([
        "mapping-started",
        "mapping-persisted",
    ]);
});

it.each(["steam", "xbox"])(
    "%s preserves legacy counts under daily and four-times-daily polling",
    async (provider) => {
        async function replay(polls: number, initialCount?: number) {
            let existing: any =
                initialCount == null
                    ? undefined
                    : {
                          totalPlaytimeSeconds: 0,
                          totalPlayCount: initialCount,
                      };
            let poll = 0;
            const save = jest.fn(async (value) => {
                existing = value;
                return value;
            });
            const processor = new PlaytimeWatchProcessor(
                batchPlaytimeFixture({
                    findOne: jest.fn(async () => existing),
                    save,
                }) as any,
                {
                    findOneByUserIdAndTypeOrFail: jest
                        .fn()
                        .mockResolvedValue({ sourceUserId: "account" }),
                } as any,
                {
                    getExternalGamesForSourceIds: jest
                        .fn()
                        .mockResolvedValue([
                            { id: 1, gameId: 1, uid: "42", name: "fixture" },
                        ]),
                    registerUnmappedGames: jest
                        .fn()
                        .mockResolvedValue(undefined),
                } as any,
                {} as any,
                {
                    getLibraryGames: jest.fn(async () => [
                        {
                            game: { id: 42 },
                            minutes: (++poll * 60) / polls,
                            recentMinutes: 0,
                        },
                    ]),
                } as any,
                {} as any,
                {
                    getAllGames: jest.fn().mockResolvedValue([
                        {
                            productId: "42",
                            titleId: "title",
                            devices: ["XboxOne"],
                            titleHistory: {},
                        },
                    ]),
                    getBatchMinutesPlayed: jest.fn(async () => [
                        {
                            titleid: "title",
                            value: String((++poll * 60) / polls),
                        },
                    ]),
                } as any,
                {
                    getGamePlatformsMap: jest
                        .fn()
                        .mockResolvedValue(new Map([["XONE", { id: 49 }]])),
                } as any,
                { addUserSyncJob: jest.fn() } as any,
                new ConnectionProviderRegistry(),
                {} as any,
                {} as any,
                {} as any,
            );
            const job = {
                data: { userId: "user" },
                updateProgress: jest.fn(),
            } as any;
            for (let i = 0; i < polls; i++) {
                if (provider === "steam")
                    await processor.updateSteamPlaytimeInfo(job);
                else await processor.updateXboxPlaytimeInfo(job);
            }
            return existing.totalPlayCount;
        }
        expect(await replay(1, 7)).toBe(7);
        expect(await replay(4, 7)).toBe(7);
        expect(await replay(4)).toBe(0);
    },
);

test("Steam editions sharing one game contribute once to its cumulative observation", async () => {
    const save = jest.fn();
    const processor = new PlaytimeWatchProcessor(
        batchPlaytimeFixture({
            findOne: jest.fn().mockResolvedValue(undefined),
            save,
        }) as any,
        {
            findOneByUserIdAndTypeOrFail: jest
                .fn()
                .mockResolvedValue({ sourceUserId: "account" }),
        } as any,
        {
            getExternalGamesForSourceIds: jest.fn().mockResolvedValue([
                { id: 1, gameId: 7, uid: "42" },
                { id: 2, gameId: 7, uid: "43" },
            ]),
            registerUnmappedGames: jest.fn().mockResolvedValue(undefined),
        } as any,
        {} as any,
        {
            getLibraryGames: jest.fn().mockResolvedValue([
                { game: { id: 42 }, minutes: 100, recentMinutes: 10 },
                { game: { id: 43 }, minutes: 60, recentMinutes: 5 },
            ]),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        { addUserSyncJob: jest.fn() } as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
    );
    await processor.updateSteamPlaytimeInfo({
        data: { userId: "owner" },
        updateProgress: jest.fn(),
    } as any);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
            gameId: 7,
            totalPlaytimeSeconds: 9600,
            recentPlaytimeSeconds: 900,
        }),
    );
});

describe("Epic playtime", () => {
    const run = async (
        existingRow?: any,
        entries?: any[],
        named = new Set<string>(),
    ) => {
        const saveImported = jest.fn();
        const registerUnmappedGames = jest.fn();
        const findNamedUnmappedUids = jest.fn().mockResolvedValue(named);
        const getCatalogTitle = jest.fn().mockResolvedValue("Other Game");
        const processor = new PlaytimeWatchProcessor(
            {
                findForImport: jest
                    .fn()
                    .mockResolvedValue(
                        new Map(existingRow ? [["10:6", existingRow]] : []),
                    ),
                saveImported,
            } as any,
            {
                findOneByUserIdAndTypeOrFail: jest
                    .fn()
                    .mockResolvedValue({ sourceUserId: "epic-account" }),
            } as any,
            {
                getExternalGamesForSourceIds: jest
                    .fn()
                    .mockResolvedValue([{ uid: "ns", gameId: 10 }]),
                findNamedUnmappedUids,
                registerUnmappedGames,
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            new ConnectionProviderRegistry(),
            {
                getLibraryItems: jest.fn().mockResolvedValue([
                    { namespace: "ns", appName: "base" },
                    { namespace: "ns", appName: "addon" },
                    {
                        namespace: "other",
                        appName: "unmapped",
                        catalogItemId: "item-1",
                    },
                ]),
                getCatalogTitle,
                getPlaytime: jest.fn().mockResolvedValue(
                    entries ?? [
                        { artifactId: "base", totalTime: 7200 },
                        { artifactId: "addon", totalTime: 600 },
                        { artifactId: "not-in-library", totalTime: 999 },
                        { artifactId: "unmapped", totalTime: 5 },
                    ],
                ),
            } as any,
            {} as any,
            {} as any,
        );
        await processor.updateEpicPlaytimeInfo({
            data: { userId: "user" },
            updateProgress: jest.fn(),
        } as any);
        return {
            saved: saveImported.mock.calls[0][0],
            registerUnmappedGames,
            getCatalogTitle,
        };
    };

    it("stores the first import's total without a last played date, summing apps of a game and skipping unknown apps", async () => {
        const { saved, registerUnmappedGames } = await run();
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({
            gameId: 10,
            platformId: 6,
            source: "epicgames",
            totalPlaytimeSeconds: 7800,
        });
        expect(saved[0].lastPlayedDate).toBeUndefined();
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.EpicGamesNamespace,
            [{ sourceUid: "other", name: "Other Game" }],
            "user",
        );
    });

    it("skips the catalog lookup for a namespace whose entry already has a name", async () => {
        const { registerUnmappedGames, getCatalogTitle } = await run(
            undefined,
            undefined,
            new Set(["other"]),
        );
        expect(getCatalogTitle).not.toHaveBeenCalled();
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.EpicGamesNamespace,
            [{ sourceUid: "other", name: undefined }],
            "user",
        );
    });

    it("sets last played to the sync time only when the total increased", async () => {
        const old = new Date("2020-01-01");
        const grown = await run({
            totalPlaytimeSeconds: 100,
            lastPlayedDate: old,
        });
        expect(grown.saved[0].lastPlayedDate.getTime()).toBeGreaterThan(
            Date.now() - 60_000,
        );

        const same = await run({
            totalPlaytimeSeconds: 7800,
            lastPlayedDate: old,
        });
        expect(same.saved[0].lastPlayedDate).toBe(old);
    });
});

describe("Nintendo playtime", () => {
    const entry = (overrides: object) => ({
        titleId: "A",
        titleName: "Name A",
        platform: "HAC",
        minutes: 250,
        firstPlayedAt: new Date("2026-08-25"),
        lastPlayedAt: new Date("2026-08-29"),
        ...overrides,
    });
    const run = async (entries: any[]) => {
        const saveImported = jest.fn();
        const registerUnmappedGames = jest.fn();
        const processor = new PlaytimeWatchProcessor(
            {
                findForImport: jest.fn().mockResolvedValue(new Map()),
                saveImported,
            } as any,
            {
                findOneByUserIdAndTypeOrFail: jest
                    .fn()
                    .mockResolvedValue({ sourceUserId: "nintendo-account" }),
            } as any,
            {
                getExternalGamesForSourceIds: jest
                    .fn()
                    .mockResolvedValue([{ uid: "A", gameId: 10 }]),
                registerUnmappedGames,
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            new ConnectionProviderRegistry(),
            {} as any,
            { getPlayHistory: jest.fn().mockResolvedValue(entries) } as any,
            {} as any,
        );
        const result = await processor.updateNintendoPlaytimeInfo({
            data: { userId: "user" },
            updateProgress: jest.fn(),
        } as any);
        return { result, saveImported, registerUnmappedGames };
    };

    it("stores minutes as seconds with Nintendo's real dates on the Switch platform", async () => {
        const { saveImported } = await run([entry({})]);
        expect(saveImported.mock.calls[0][0]).toEqual([
            expect.objectContaining({
                gameId: 10,
                platformId: 130,
                source: "nswitch",
                totalPlaytimeSeconds: 15000,
                firstPlayedDate: new Date("2026-08-25"),
                lastPlayedDate: new Date("2026-08-29"),
            }),
        ]);
    });

    it("keeps one record per console for a title played on both", async () => {
        const { saveImported } = await run([
            entry({ minutes: 100 }),
            entry({ platform: "BEE", minutes: 40 }),
        ]);
        expect(
            saveImported.mock.calls[0][0].map((p: any) => [
                p.platformId,
                p.totalPlaytimeSeconds,
            ]),
        ).toEqual([
            [130, 6000],
            [508, 2400],
        ]);
    });

    it("combines titles mapped to one game and keeps the widest date range", async () => {
        const { saveImported } = await run([
            entry({ minutes: 10 }),
            entry({
                minutes: 20,
                firstPlayedAt: new Date("2026-08-01"),
                lastPlayedAt: new Date("2026-09-01"),
            }),
        ]);
        expect(saveImported.mock.calls[0][0]).toEqual([
            expect.objectContaining({
                totalPlaytimeSeconds: 1800,
                firstPlayedDate: new Date("2026-08-01"),
                lastPlayedDate: new Date("2026-09-01"),
            }),
        ]);
    });

    it("stores nothing for unmapped titles and registers them", async () => {
        const { saveImported, registerUnmappedGames } = await run([
            entry({ titleId: "Z", titleName: "Zed" }),
        ]);
        expect(saveImported.mock.calls[0][0]).toEqual([]);
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            1002,
            [{ sourceUid: "Z", name: "Zed" }],
            "user",
        );
    });

    it("returns empty for an empty history", async () => {
        const { result, saveImported } = await run([]);
        expect(result).toEqual({ outcome: "empty" });
        expect(saveImported).not.toHaveBeenCalled();
    });
});

describe("unmapped game registration", () => {
    const build = (externalGames: any[], providers: any) => {
        const registerUnmappedGames = jest.fn().mockResolvedValue(undefined);
        const processor = new PlaytimeWatchProcessor(
            batchPlaytimeFixture({
                findOne: jest.fn(),
                save: jest.fn(),
            }) as any,
            {
                findOneByUserIdAndTypeOrFail: jest
                    .fn()
                    .mockResolvedValue({ sourceUserId: "account" }),
            } as any,
            {
                getExternalGamesForSourceIds: jest
                    .fn()
                    .mockResolvedValue(externalGames),
                registerUnmappedGames,
            } as any,
            {} as any,
            providers.steam ?? ({} as any),
            {} as any,
            providers.xbox ?? ({} as any),
            {
                getGamePlatformsMap: jest.fn().mockResolvedValue(new Map()),
            } as any,
            { addUserSyncJob: jest.fn() } as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {} as any,
        );
        return { processor, registerUnmappedGames };
    };
    const job = { data: { userId: "user" }, updateProgress: jest.fn() } as any;

    it("registers unmapped Steam apps once, with the name Steam reports", async () => {
        const { processor, registerUnmappedGames } = build(
            [{ id: 1, uid: "42", gameId: 1 }],
            {
                steam: {
                    getLibraryGames: jest.fn().mockResolvedValue([
                        { game: { id: 42, name: "Mapped" }, minutes: 1 },
                        { game: { id: 43, name: "Hollow Knight" }, minutes: 1 },
                        { game: { id: 44 }, minutes: 1 },
                    ]),
                },
            },
        );
        await processor.updateSteamPlaytimeInfo(job);
        expect(registerUnmappedGames).toHaveBeenCalledTimes(1);
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.Steam,
            [
                { sourceUid: "43", name: "Hollow Knight" },
                { sourceUid: "44", name: undefined },
            ],
            "user",
        );
    });

    it("registers an unmatched Xbox title but not a matched one", async () => {
        const title = (productId: string, name: string) => ({
            productId,
            titleId: `title-${productId}`,
            name,
            achievement: null,
            titleHistory: null,
            devices: [],
        });
        const { processor, registerUnmappedGames } = build(
            [{ id: 601, uid: "matched", gameId: 701 }],
            {
                xbox: {
                    getAllGames: jest
                        .fn()
                        .mockResolvedValue([
                            title("matched", "Known"),
                            title("orphan", "Halo Soundtrack"),
                        ]),
                    getBatchMinutesPlayed: jest.fn().mockResolvedValue([]),
                },
            },
        );
        await processor.updateXboxPlaytimeInfo(job);
        expect(registerUnmappedGames).toHaveBeenCalledTimes(1);
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.Microsoft,
            [{ sourceUid: "orphan", name: "Halo Soundtrack" }],
            "user",
        );
    });
});

describe("GOG playtime and achievement admission", () => {
    const build = () => {
        const previous = {
            totalPlayCount: 7,
            firstPlayedDate: new Date("2020-01-01"),
            lastPlayedDate: new Date("2020-02-01"),
            totalPlaytimeSeconds: 120,
        };
        const playtimes = {
            findForImport: jest.fn(async () => new Map([["1:6", previous]])),
            saveImported: jest.fn(),
        };
        const gog = {
            getLibraryItems: async () => ["100", "200"],
            getPlaytime: jest
                .fn()
                .mockResolvedValueOnce(120)
                .mockResolvedValueOnce(0),
            registerUnmappedGames: jest.fn(),
        };
        const queue = { addUserSyncJob: jest.fn() };
        const processor = new PlaytimeWatchProcessor(
            playtimes as any,
            {
                findOneByUserIdAndTypeOrFail: async () => ({
                    sourceUserId: "123",
                }),
            } as any,
            {
                getExternalGamesForSourceIds: async () => [
                    { id: 10, gameId: 1, uid: "100" },
                    { id: 20, gameId: 2, uid: "200" },
                ],
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            queue as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            gog as any,
        );
        return { previous, playtimes, gog, queue, processor };
    };
    it("writes cumulative PC totals preserving dates/counts and schedules zero-time games", async () => {
        const { previous, playtimes, queue, processor } = build();
        const job = {
            data: { userId: "owner" },
            updateProgress: jest.fn(),
        } as any;
        await processor.updatePlaytimeInfo("gog", job);
        expect(playtimes.saveImported.mock.calls[0][0]).toEqual([
            expect.objectContaining({
                ...previous,
                gameId: 1,
                platformId: 6,
                source: "gog",
                profileUserId: "owner",
            }),
            expect.objectContaining({
                totalPlayCount: 0,
                totalPlaytimeSeconds: 0,
                gameId: 2,
                source: "gog",
            }),
        ]);
        expect(
            queue.addUserSyncJob.mock.calls.map((call) => call.slice(0, 3)),
        ).toEqual([
            ["owner", 10, "gog"],
            ["owner", 20, "gog"],
        ]);
        const fingerprints = queue.addUserSyncJob.mock.calls.map(
            (call) => call[3],
        );
        queue.addUserSyncJob.mockClear();
        const gog = (processor as any).gogSyncService;
        gog.getPlaytime.mockResolvedValueOnce(120).mockResolvedValueOnce(0);
        await processor.updatePlaytimeInfo("gog", job);
        expect(queue.addUserSyncJob.mock.calls.map((call) => call[3])).toEqual(
            fingerprints,
        );
        queue.addUserSyncJob.mockClear();
        gog.getPlaytime.mockResolvedValueOnce(180).mockResolvedValueOnce(0);
        await processor.updatePlaytimeInfo("gog", job);
        expect(queue.addUserSyncJob.mock.calls[0][3]).not.toBe(fingerprints[0]);
    });
    it("keeps the stage intact when a required later time request fails", async () => {
        const { playtimes, gog, queue, processor } = build();
        gog.getPlaytime
            .mockReset()
            .mockResolvedValueOnce(120)
            .mockRejectedValueOnce(new Error("missing time"));
        await expect(
            processor.updatePlaytimeInfo("gog", {
                data: { userId: "owner" },
            } as any),
        ).rejects.toThrow("missing time");
        expect(playtimes.saveImported).not.toHaveBeenCalled();
        expect(queue.addUserSyncJob).not.toHaveBeenCalled();
    });
});
