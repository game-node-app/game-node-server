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
import { UserPlaytimeSource } from "../playtime.constants";
import { EGameExternalGameCategory } from "../../game/game-repository/game-repository.constants";
import dayjs from "dayjs";
import duration from "dayjs/plugin/duration";
import { RETROACHIEVEMENTS_PLATFORM_IDS } from "../../sync/retroachievements/retroachievements-platforms";
import { NINTENDO_PLATFORM_NAMES } from "../../sync/nintendo/nintendo-sync.types";
import { psnPlatformName } from "../../sync/psn/psn-platform-name";

const defined = (values: Array<string | undefined>) =>
    [...new Set(values)].filter((value): value is string => value != null);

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
        { addUserSyncJobs: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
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
        { addUserSyncJobs: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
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
            { addUserSyncJobs: enqueue } as any,
            new ConnectionProviderRegistry(),
            {} as any,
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
        { addUserSyncJobs: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
        {} as any,
    );
    const job = { data: { userId: "user" }, updateProgress: jest.fn() } as any;

    await processor.updateSteamPlaytimeInfo(job);
    await processor.updateSteamPlaytimeInfo(job);

    expect(steam.getAllGames).toHaveBeenCalledTimes(2);
    expect(steam.getRecentlyPlayedGames).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenNthCalledWith(1, "user", EConnectionType.STEAM, [
        {
            externalGameId: 501,
            activityFingerprint: generateChecksum([[42, 90, 10]]),
        },
        {
            externalGameId: 502,
            activityFingerprint: generateChecksum([[43, 60, 3]]),
        },
    ]);
    expect(enqueue).toHaveBeenNthCalledWith(2, "user", EConnectionType.STEAM, [
        {
            externalGameId: 501,
            activityFingerprint: generateChecksum([[42, 100, 11]]),
        },
        {
            externalGameId: 502,
            activityFingerprint: generateChecksum([[43, 60, 4]]),
        },
    ]);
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
        { addUserSyncJobs: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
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
        EConnectionType.PSN,
        [
            {
                externalGameId: 503,
                activityFingerprint: generateChecksum([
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
            },
        ],
    ]);
    expect(enqueue.mock.calls[1][2][0].activityFingerprint).not.toBe(
        enqueue.mock.calls[0][2][0].activityFingerprint,
    );
    expect(enqueue.mock.calls[1][2][0].activityFingerprint).toBe(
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
        { addUserSyncJobs: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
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
    expect(enqueue).toHaveBeenNthCalledWith(1, "user", EConnectionType.XBOX, [
        {
            externalGameId: 601,
            activityFingerprint: generateChecksum([
                "title",
                { currentAchievements: 1, totalAchievements: 5 },
                null,
            ]),
        },
    ]);
    expect(enqueue).toHaveBeenNthCalledWith(2, "user", EConnectionType.XBOX, [
        {
            externalGameId: 601,
            activityFingerprint: generateChecksum([
                "title",
                { currentAchievements: 2, totalAchievements: 5 },
                null,
            ]),
        },
    ]);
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
        { addUserSyncJobs: enqueue } as any,
        new ConnectionProviderRegistry(),
        {} as any,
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
        [
            {
                sourceUid: "2",
                name: "Same display name",
                platforms: defined([psnPlatformName("ps4_game")]),
            },
        ],
        "user",
    );
    expect(upsertPsnMappings).toHaveBeenCalledWith(mappings[0]);
    expect(events).toEqual(["mapping-started", "mapping-persisted", "enqueue"]);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(2);
    expect(
        save.mock.calls.map(([playtime]) => playtime.totalPlayCount),
    ).toEqual([1, 1]);
    expect(enqueue).toHaveBeenCalledWith("user", EConnectionType.PSN, [
        {
            externalGameId: 503,
            activityFingerprint: generateChecksum([
                [
                    "verified-concept:trophy2",
                    "1",
                    "2026-10-20T00:00:00Z",
                    42,
                    { bronze: 2, silver: 0, gold: 0, platinum: 0 },
                ],
            ]),
        },
    ]);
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
                { addUserSyncJobs: jest.fn() } as any,
                new ConnectionProviderRegistry(),
                {} as any,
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
        { addUserSyncJobs: jest.fn() } as any,
        new ConnectionProviderRegistry(),
        {} as any,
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
            [{ sourceUid: "other", name: "Other Game", platforms: ["PC"] }],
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
            [{ sourceUid: "other", name: undefined, platforms: ["PC"] }],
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
            [
                {
                    sourceUid: "Z",
                    name: "Zed",
                    platforms: [NINTENDO_PLATFORM_NAMES.HAC],
                },
            ],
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
            { addUserSyncJobs: jest.fn() } as any,
            new ConnectionProviderRegistry(),
            {} as any,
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
                { sourceUid: "43", name: "Hollow Knight", platforms: ["PC"] },
                { sourceUid: "44", name: undefined, platforms: ["PC"] },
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
            [
                {
                    sourceUid: "orphan",
                    name: "Halo Soundtrack",
                    platforms: [],
                },
            ],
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
        const queue = { addUserSyncJobs: jest.fn() };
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
            {} as any,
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
        expect(queue.addUserSyncJobs).toHaveBeenCalledTimes(1);
        expect(queue.addUserSyncJobs.mock.calls[0].slice(0, 2)).toEqual([
            "owner",
            "gog",
        ]);
        expect(
            queue.addUserSyncJobs.mock.calls[0][2].map(
                (item: any) => item.externalGameId,
            ),
        ).toEqual([10, 20]);
        const fingerprints = queue.addUserSyncJobs.mock.calls[0][2].map(
            (item: any) => item.activityFingerprint,
        );
        queue.addUserSyncJobs.mockClear();
        const gog = (processor as any).gogSyncService;
        gog.getPlaytime.mockResolvedValueOnce(120).mockResolvedValueOnce(0);
        await processor.updatePlaytimeInfo("gog", job);
        expect(
            queue.addUserSyncJobs.mock.calls[0][2].map(
                (item: any) => item.activityFingerprint,
            ),
        ).toEqual(fingerprints);
        queue.addUserSyncJobs.mockClear();
        gog.getPlaytime.mockResolvedValueOnce(180).mockResolvedValueOnce(0);
        await processor.updatePlaytimeInfo("gog", job);
        expect(
            queue.addUserSyncJobs.mock.calls[0][2][0].activityFingerprint,
        ).not.toBe(fingerprints[0]);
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
        expect(queue.addUserSyncJobs).not.toHaveBeenCalled();
    });
});

test("PSN unmapped concept registration reports the platforms of all its titles", async () => {
    const registerUnmappedGames = jest.fn().mockResolvedValue(undefined);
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
            getExternalGamesForSourceIds: jest.fn().mockResolvedValue([]),
            registerUnmappedGames,
        } as any,
        {} as any,
        {} as any,
        {
            getAllGames: jest.fn().mockResolvedValue([
                {
                    concept: { id: "7" },
                    name: "Cross-gen",
                    category: "ps4_game",
                    firstPlayedDateTime: "2025-01-01T00:00:00Z",
                    lastPlayedDateTime: "2026-10-20T00:00:00Z",
                    playDuration: "PT1H",
                    playCount: 1,
                },
                {
                    concept: { id: "7" },
                    name: "Cross-gen",
                    category: "ps5_native_game",
                    firstPlayedDateTime: "2025-01-01T00:00:00Z",
                    lastPlayedDateTime: "2026-10-20T00:00:00Z",
                    playDuration: "PT1H",
                    playCount: 1,
                },
            ]),
            getUserTrophyTitles: jest.fn().mockResolvedValue([]),
        } as any,
        {} as any,
        {
            getGamePlatformsMap: jest.fn().mockResolvedValue(new Map()),
        } as any,
        { addUserSyncJobs: jest.fn() } as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
        {} as any,
    );
    await processor.updatePsnPlaytimeInfo({
        data: { userId: "user" },
        updateProgress: jest.fn(),
    } as any);
    expect(registerUnmappedGames).toHaveBeenCalledWith(
        EGameExternalGameCategory.PlaystationStoreUs,
        [
            {
                sourceUid: "7",
                name: "Cross-gen",
                platforms: defined([
                    psnPlatformName("ps4_game"),
                    psnPlatformName("ps5_native_game"),
                ]),
            },
        ],
        "user",
    );
});

describe("RetroAchievements playtime", () => {
    const entry = (overrides: object = {}) => ({
        gameId: 1441,
        title: "Sonic",
        consoleId: 1,
        consoleName: "Mega Drive",
        maxPossible: 100,
        numAwarded: 5,
        numAwardedHardcore: 3,
        lastAwardedAt: new Date("2026-12-01T10:20:30Z"),
        ...overrides,
    });

    const build = ({
        entries,
        externalGames,
        existing = new Map(),
        lastSeen = new Map(),
        recentlyPlayed = new Map(),
        getGameProgress = jest.fn().mockResolvedValue({ playtimeSeconds: 0 }),
        registerUnmappedGames = jest.fn().mockResolvedValue(undefined),
        saveImported = jest.fn(),
    }: any) => {
        const enqueue = jest.fn();
        const processor = new PlaytimeWatchProcessor(
            {
                findForImport: jest.fn().mockResolvedValue(existing),
                findLastPlayedByStreams: jest.fn().mockResolvedValue(lastSeen),
                saveImported,
            } as any,
            {
                findOneByUserIdAndTypeOrFail: jest
                    .fn()
                    .mockResolvedValue({ sourceUserId: "ra-account" }),
            } as any,
            {
                getExternalGamesForSourceIds: jest
                    .fn()
                    .mockResolvedValue(externalGames),
                registerUnmappedGames,
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { addUserSyncJobs: enqueue } as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {} as any,
            {
                getLibrary: jest.fn().mockResolvedValue(entries),
                getRecentlyPlayed: jest.fn().mockResolvedValue(recentlyPlayed),
                getGameProgress,
            } as any,
        );
        const updateProgress = jest.fn();
        const job = { data: { userId: "user" }, updateProgress } as any;
        return {
            processor,
            job,
            enqueue,
            getGameProgress,
            registerUnmappedGames,
            saveImported,
            updateProgress,
        };
    };

    it("asks for a game whose current row is of the desktop only after new play", async () => {
        const seen = new Date("2026-12-02T00:00:00Z");
        const run = async (played: Date) => {
            const { processor, job, getGameProgress } = build({
                entries: [entry()],
                externalGames: [
                    { id: 7, uid: "1441", gameId: 99, name: "Sonic" },
                ],
                lastSeen: new Map([["99:29", seen]]),
                recentlyPlayed: new Map([[1441, played]]),
            });
            await processor.updateRetroAchievementsPlaytimeInfo(job);
            return getGameProgress.mock.calls.length;
        };
        expect(await run(seen)).toBe(0);
        expect(await run(new Date("2026-12-03T00:00:00Z"))).toBe(1);
    });

    it("fetches and saves a new game on its console platform and queues achievements before playtime", async () => {
        const getGameProgress = jest
            .fn()
            .mockResolvedValue({ playtimeSeconds: 3600 });
        const { processor, job, enqueue, saveImported, updateProgress } = build(
            {
                entries: [entry()],
                externalGames: [
                    { id: 900, uid: "1441", gameId: 500, name: "Sonic" },
                ],
                recentlyPlayed: new Map([
                    [1441, new Date("2026-12-10T00:00:00Z")],
                ]),
                getGameProgress,
            },
        );

        await processor.updateRetroAchievementsPlaytimeInfo(job);

        expect(enqueue).toHaveBeenCalledWith(
            "user",
            EConnectionType.RETROACHIEVEMENTS,
            [
                {
                    externalGameId: 900,
                    activityFingerprint: generateChecksum([
                        5,
                        3,
                        "2026-12-01T10:20:30.000Z",
                        100,
                    ]),
                },
            ],
        );
        expect(getGameProgress).toHaveBeenCalledWith("ra-account", 1441);
        expect(saveImported).toHaveBeenCalledTimes(1);
        expect(saveImported.mock.calls[0][0]).toEqual([
            expect.objectContaining({
                gameId: 500,
                platformId: RETROACHIEVEMENTS_PLATFORM_IDS[1],
                source: UserPlaytimeSource.RETROACHIEVEMENTS,
                totalPlaytimeSeconds: 3600,
                totalPlayCount: 0,
                firstPlayedDate: undefined,
                lastPlayedDate: new Date("2026-12-10T00:00:00Z"),
                recentPlaytimeSeconds: undefined,
            }),
        ]);
        expect(updateProgress).toHaveBeenCalledWith({ totalUpdatedGames: 1 });
    });

    it("makes no getGameProgress call for an unchanged game", async () => {
        const platformId = RETROACHIEVEMENTS_PLATFORM_IDS[1];
        const existing = new Map([
            [
                `500:${platformId}`,
                {
                    gameId: 500,
                    platformId,
                    totalPlaytimeSeconds: 3600,
                    lastPlayedDate: new Date("2026-12-05T00:00:00Z"),
                },
            ],
        ]);
        const getGameProgress = jest.fn();
        const { processor, job, enqueue, saveImported, updateProgress } = build(
            {
                entries: [entry()],
                externalGames: [
                    { id: 900, uid: "1441", gameId: 500, name: "Sonic" },
                ],
                existing,
                recentlyPlayed: new Map([
                    [1441, new Date("2026-12-01T00:00:00Z")],
                ]),
                getGameProgress,
            },
        );

        await processor.updateRetroAchievementsPlaytimeInfo(job);

        expect(getGameProgress).not.toHaveBeenCalled();
        expect(saveImported).not.toHaveBeenCalled();
        expect(enqueue).toHaveBeenCalledTimes(1);
        expect(updateProgress).toHaveBeenCalledWith({ totalUpdatedGames: 0 });
    });

    it("fetches a stored game again when it was played after its stored date", async () => {
        const platformId = RETROACHIEVEMENTS_PLATFORM_IDS[1];
        const oldDate = new Date("2026-12-01T00:00:00Z");
        const existing = new Map([
            [
                `500:${platformId}`,
                {
                    gameId: 500,
                    platformId,
                    totalPlaytimeSeconds: 3600,
                    lastPlayedDate: oldDate,
                    totalPlayCount: 4,
                    firstPlayedDate: new Date("2025-01-01T00:00:00Z"),
                },
            ],
        ]);
        const getGameProgress = jest
            .fn()
            .mockResolvedValue({ playtimeSeconds: 5400 });
        const { processor, job, saveImported } = build({
            entries: [entry()],
            externalGames: [
                { id: 900, uid: "1441", gameId: 500, name: "Sonic" },
            ],
            existing,
            recentlyPlayed: new Map([[1441, new Date("2026-12-10T00:00:00Z")]]),
            getGameProgress,
        });

        await processor.updateRetroAchievementsPlaytimeInfo(job);

        expect(getGameProgress).toHaveBeenCalledWith("ra-account", 1441);
        expect(saveImported).toHaveBeenCalledWith(
            [
                expect.objectContaining({
                    gameId: 500,
                    platformId,
                    totalPlaytimeSeconds: 5400,
                    totalPlayCount: 4,
                    firstPlayedDate: undefined,
                    lastPlayedDate: new Date("2026-12-10T00:00:00Z"),
                }),
            ],
            existing,
        );
    });

    it("sums two RA games mapped to the same game and platform", async () => {
        const getGameProgress = jest
            .fn()
            .mockImplementation(async (_ulid: string, gameId: number) => ({
                playtimeSeconds: gameId === 1 ? 3600 : 1200,
            }));
        const { processor, job, enqueue, saveImported } = build({
            entries: [
                entry({ gameId: 1, title: "Sonic 1" }),
                entry({ gameId: 2, title: "Sonic 2" }),
            ],
            externalGames: [
                { id: 901, uid: "1", gameId: 500, name: "Sonic" },
                { id: 902, uid: "2", gameId: 500, name: "Sonic" },
            ],
            getGameProgress,
        });

        await processor.updateRetroAchievementsPlaytimeInfo(job);

        expect(saveImported).toHaveBeenCalledTimes(1);
        expect(saveImported.mock.calls[0][0]).toEqual([
            expect.objectContaining({
                gameId: 500,
                platformId: RETROACHIEVEMENTS_PLATFORM_IDS[1],
                totalPlaytimeSeconds: 4800,
            }),
        ]);
        expect(enqueue).toHaveBeenCalledTimes(1);
        expect(enqueue.mock.calls[0][2]).toHaveLength(2);
    });

    it("starts at most 150 playtime fetches per run and leaves the rest for the next refresh", async () => {
        const entries = Array.from({ length: 151 }, (_, index) =>
            entry({
                gameId: 2000 + index,
                title: `Game ${index}`,
                lastAwardedAt: null,
            }),
        );
        const externalGames = entries.map((item, index) => ({
            id: 3000 + index,
            uid: String(item.gameId),
            gameId: 1000 + index,
            name: item.title,
        }));
        const getGameProgress = jest
            .fn()
            .mockResolvedValue({ playtimeSeconds: 60 });
        const { processor, job, saveImported, updateProgress } = build({
            entries,
            externalGames,
            getGameProgress,
        });

        await processor.updateRetroAchievementsPlaytimeInfo(job);

        expect(getGameProgress).toHaveBeenCalledTimes(150);
        expect(saveImported).toHaveBeenCalledTimes(1);
        const saved = saveImported.mock.calls[0][0];
        expect(saved).toHaveLength(150);
        expect(saved.map((row: any) => row.gameId)).not.toContain(1150);
        expect(updateProgress).toHaveBeenCalledWith({ totalUpdatedGames: 150 });
    });

    it("saves fully fetched groups, rethrows a mid-run failure, and has already queued achievements", async () => {
        const getGameProgress = jest
            .fn()
            .mockResolvedValueOnce({ playtimeSeconds: 120 })
            .mockRejectedValueOnce(new Error("throttled"));
        const existing = new Map();
        const { processor, job, enqueue, saveImported } = build({
            entries: [
                entry({ gameId: 1, title: "First" }),
                entry({ gameId: 2, title: "Second" }),
            ],
            externalGames: [
                { id: 901, uid: "1", gameId: 500, name: "First" },
                { id: 902, uid: "2", gameId: 501, name: "Second" },
            ],
            existing,
            getGameProgress,
        });

        await expect(
            processor.updateRetroAchievementsPlaytimeInfo(job),
        ).rejects.toThrow("throttled");

        expect(enqueue).toHaveBeenCalledTimes(1);
        expect(enqueue.mock.calls[0][2]).toHaveLength(2);
        expect(saveImported).toHaveBeenCalledTimes(1);
        expect(saveImported).toHaveBeenCalledWith(
            [
                expect.objectContaining({
                    gameId: 500,
                    totalPlaytimeSeconds: 120,
                }),
            ],
            existing,
        );
    });

    it("does not hide the original error when saving fetched rows is refused", async () => {
        const getGameProgress = jest
            .fn()
            .mockResolvedValueOnce({ playtimeSeconds: 120 })
            .mockRejectedValueOnce(new Error("throttled"));
        const saveImported = jest
            .fn()
            .mockRejectedValue(new Error("attempt deadline exceeded"));
        const { processor, job } = build({
            entries: [
                entry({ gameId: 1, title: "First" }),
                entry({ gameId: 2, title: "Second" }),
            ],
            externalGames: [
                { id: 901, uid: "1", gameId: 500, name: "First" },
                { id: 902, uid: "2", gameId: 501, name: "Second" },
            ],
            getGameProgress,
            saveImported,
        });

        await expect(
            processor.updateRetroAchievementsPlaytimeInfo(job),
        ).rejects.toThrow("throttled");
    });

    it("registers unmapped RA games with their console platform", async () => {
        const registerUnmappedGames = jest.fn().mockResolvedValue(undefined);
        const saveImported = jest.fn();
        const { processor, job, getGameProgress, updateProgress } = build({
            entries: [entry()],
            externalGames: [],
            registerUnmappedGames,
            saveImported,
        });

        await processor.updateRetroAchievementsPlaytimeInfo(job);

        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.RetroAchievements,
            [
                {
                    sourceUid: "1441",
                    name: "Sonic",
                    platforms: ["Mega Drive"],
                },
            ],
            "user",
        );
        expect(getGameProgress).not.toHaveBeenCalled();
        expect(saveImported).not.toHaveBeenCalled();
        expect(updateProgress).toHaveBeenCalledWith({ totalUpdatedGames: 0 });
    });

    it("returns the empty outcome for an empty RA library", async () => {
        const { processor, job, saveImported, updateProgress } = build({
            entries: [],
            externalGames: [],
        });
        await expect(
            processor.updateRetroAchievementsPlaytimeInfo(job),
        ).resolves.toEqual({ outcome: "empty" });
        expect(saveImported).not.toHaveBeenCalled();
        expect(updateProgress).toHaveBeenCalledWith({ totalUpdatedGames: 0 });
    });
});
