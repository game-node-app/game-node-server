import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { DataSource, Repository } from "typeorm";
import {
    addTransactionalDataSource,
    deleteDataSourceByName,
    initializeTransactionalContext,
    StorageDriver,
} from "typeorm-transactional";
import { createBaselineTables } from "../../test/baseline-schema";
import { setCacheManager } from "../utils/cacheable";
import { AddPlaytimeStreamState1800500000000 } from "../migrations/1800500000000-AddPlaytimeStreamState";
import { AddPlaytimeHistoryObservedGame1802100000000 } from "../migrations/1802100000000-AddPlaytimeHistoryObservedGame";
import { UserPlaytime } from "./entity/user-playtime.entity";
import { UserPlaytimeHistory } from "./entity/user-playtime-history.entity";
import { UserPlaytimeStreamAlias } from "./entity/user-playtime-stream-alias.entity";
import { UserPlaytimeStreamState } from "./entity/user-playtime-stream-state.entity";
import { PlaytimeHistoryService } from "./playtime-history.service";
import { PlaytimeService } from "./playtime.service";
import { UserPlaytimeSource } from "./playtime.constants";
import {
    resolvePlaytimeStreams,
    type RawPlaytimeStreamEntry,
} from "./playtime-streams";

const PC = 6;
const PS4 = 48;
const PS5 = 167;
const XBOX_ONE = 49;
const XBOX_SERIES = 169;
const SWITCH = 130;
const SWITCH_2 = 508;

describe("playtime stream identity on disposable MySQL", () => {
    const database = `playtime_streams_test_${randomUUID().replaceAll("-", "")}`;
    let source: DataSource;
    let admin: DataSource;
    let historyRepository: Repository<UserPlaytimeHistory>;
    let currentRepository: Repository<UserPlaytime>;
    let history: PlaytimeHistoryService;
    let playtimes: PlaytimeService;

    beforeAll(async () => {
        setCacheManager({
            get: jest.fn().mockResolvedValue(undefined),
            set: jest.fn().mockResolvedValue(undefined),
        } as any);
        const options = {
            type: "mysql" as const,
            host: "127.0.0.1",
            port: testEnvironment(process.env).mysql.port,
            username: "root",
            password: "igdb-test-root",
            timezone: "Z",
            connectTimeout: 5000,
        };
        initializeTransactionalContext({
            storageDriver: StorageDriver.ASYNC_LOCAL_STORAGE,
        });
        admin = await new DataSource(options).initialize();
        await admin.query(`CREATE DATABASE \`${database}\``);
        source = await new DataSource({
            ...options,
            database,
            entities: [resolve(__dirname, "..", "**/*.entity.ts")],
        }).initialize();
        addTransactionalDataSource(source);
        await createBaselineTables(source, [
            "user_playtime",
            "user_playtime_history",
        ]);
        // On its own, so that no foreign key asks for a row of each fixture user.
        await createBaselineTables(source, ["profile"]);
        await createBaselineTables(source, ["game_platform"]);
        const runner = source.createQueryRunner();
        try {
            await runner.query("SET SESSION sql_mode = ''");
            await runner.query("INSERT INTO game_platform (id) VALUES (?)", [
                PC,
            ]);
            await runner.query("SET SESSION sql_mode = DEFAULT");
            await new AddPlaytimeStreamState1800500000000().up(runner);
            await new AddPlaytimeHistoryObservedGame1802100000000().up(runner);
        } finally {
            await runner.release();
        }
        historyRepository = source.getRepository(UserPlaytimeHistory);
        currentRepository = source.getRepository(UserPlaytime);
        history = new PlaytimeHistoryService(historyRepository, {} as any);
        playtimes = new PlaytimeService(currentRepository, history);
    });

    afterAll(async () => {
        deleteDataSourceByName("default");
        if (source?.isInitialized) await source.destroy();
        if (admin?.isInitialized) {
            await admin.query(`DROP DATABASE \`${database}\``);
            await admin.destroy();
        }
    });

    const withFrozenNow = async (now: Date, work: () => Promise<unknown>) => {
        jest.useFakeTimers({
            doNotFake: [
                "nextTick",
                "setImmediate",
                "clearImmediate",
                "setTimeout",
                "clearTimeout",
                "setInterval",
                "clearInterval",
                "queueMicrotask",
                "performance",
                "hrtime",
            ],
        });
        try {
            jest.setSystemTime(now);
            await work();
        } finally {
            jest.useRealTimers();
        }
    };

    const importAt = async (
        userId: string,
        sourceName: UserPlaytimeSource,
        rawEntries: RawPlaytimeStreamEntry[],
        when: Date,
    ) => {
        const streams = resolvePlaytimeStreams(sourceName, rawEntries);
        const byGame = Map.groupBy(streams, (stream) => stream.gameId);
        const inputs = [...byGame].flatMap(([, gameStreams]) =>
            [
                ...Map.groupBy(
                    gameStreams,
                    (stream) => `${stream.gameId}:${stream.platformId}`,
                ),
            ].map(([key, localStreams]) => {
                const [gameId, platformId] = key.split(":").map(Number);
                return {
                    profileUserId: userId,
                    gameId,
                    platformId,
                    source: sourceName,
                    totalPlaytimeSeconds: localStreams.reduce(
                        (total, stream) => total + stream.totalPlaytimeSeconds,
                        0,
                    ),
                    recentPlaytimeSeconds: undefined,
                    firstPlayedDate: null,
                    lastPlayedDate: null,
                    totalPlayCount: 0,
                    streams: localStreams,
                };
            }),
        );
        const gameIds = [...byGame.keys()];
        await withFrozenNow(when, async () => {
            const existing = await playtimes.findForImport(
                userId,
                sourceName,
                gameIds,
            );
            await playtimes.saveImported(inputs, existing);
        });
    };

    const periodTotal = async (
        userId: string,
        startDate: Date,
        endDate: Date,
        sourceName?: UserPlaytimeSource,
    ) => {
        const rows = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate,
            endDate,
            source: sourceName,
        });
        return rows.reduce(
            (total, row) => total + row.totalPlaytimeInPeriodSeconds,
            0,
        );
    };

    const rowsFor = async (userId: string) =>
        (
            await currentRepository.find({
                where: { profileUserId: userId },
                order: { platformId: "ASC", gameId: "ASC" },
            })
        ).map((row) => ({
            ...row,
            gameId: Number(row.gameId),
            platformId: Number(row.platformId),
        }));

    it("ignores a newly mapped Steam app's lifetime without creating a period delta", async () => {
        const userId = randomUUID();
        const first = new Date("2026-11-01T12:00:00Z");
        const second = new Date("2026-11-02T12:00:00Z");
        const app = (uid: string, seconds: number): RawPlaytimeStreamEntry => ({
            streamKey: uid,
            aliasKey: uid,
            gameId: 501,
            platformId: PC,
            totalPlaytimeSeconds: seconds,
        });
        await importAt(
            userId,
            UserPlaytimeSource.STEAM,
            [app("42", 3600)],
            first,
        );
        await importAt(
            userId,
            UserPlaytimeSource.STEAM,
            [app("42", 3600), app("43", 21660)],
            second,
        );

        expect(await historyRepository.countBy({ profileUserId: userId })).toBe(
            1,
        );
        expect(await periodTotal(userId, first, second)).toBe(0);
        const [current] = await rowsFor(userId);
        expect(current.totalPlaytimeSeconds).toBe(25260);
    });

    describe("Steam totals submitted by GameNode Desktop", () => {
        const app = (
            gameId: number,
            totalPlaytimeSeconds: number,
            uid = `${gameId}`,
        ): RawPlaytimeStreamEntry => ({
            streamKey: uid,
            aliasKey: uid,
            gameId,
            platformId: PC,
            totalPlaytimeSeconds,
        });
        const submitAt = (
            userId: string,
            gameId: number,
            totalPlaytimeSeconds: number,
            dates: { firstPlayedDate?: Date; lastPlayedDate?: Date },
            when: Date,
        ) =>
            withFrozenNow(when, async () => {
                await playtimes.submit(userId, {
                    gameId,
                    platformId: PC,
                    source: UserPlaytimeSource.STEAM,
                    totalPlaytimeSeconds,
                    lastPlayedDate: dates.lastPlayedDate,
                    firstPlayedDate: dates.firstPlayedDate,
                });
            });

        it("counts the time from before the first sync once the dates prove the year", async () => {
            const userId = randomUUID();
            const synced = new Date("2026-11-03T18:00:00Z");
            const submitted = new Date("2026-12-30T12:00:00Z");
            const yearStart = new Date("2026-01-01T00:00:00Z");
            const recentStart = new Date("2026-10-20T18:00:00Z");
            await importAt(
                userId,
                UserPlaytimeSource.STEAM,
                [app(510, 276_600)],
                synced,
            );
            expect(await periodTotal(userId, yearStart, submitted)).toBe(0);

            const firstPlayedDate = new Date("2026-03-05T18:00:00Z");
            const lastPlayedDate = new Date("2026-12-09T01:30:00Z");
            await submitAt(
                userId,
                510,
                276_600,
                { firstPlayedDate, lastPlayedDate },
                submitted,
            );

            expect(await periodTotal(userId, yearStart, submitted)).toBe(
                276_600,
            );
            // The first sync saw no play in the 14 days before it.
            expect(await periodTotal(userId, recentStart, submitted)).toBe(0);
            expect(await periodTotal(userId, yearStart, firstPlayedDate)).toBe(
                0,
            );
            const [current] = await rowsFor(userId);
            expect(current).toMatchObject({ firstPlayedDate, lastPlayedDate });

            await submitAt(
                userId,
                510,
                276_600,
                { firstPlayedDate: new Date("2024-03-05T18:00:00Z") },
                submitted,
            );
            expect(await periodTotal(userId, yearStart, submitted)).toBe(0);
        });

        it("counts growth once and keeps the real played date at the next sync", async () => {
            const userId = randomUUID();
            const first = new Date("2026-12-01T12:00:00Z");
            const submitted = new Date("2026-12-10T21:35:00Z");
            const lastPlayedDate = new Date("2026-12-10T21:31:53Z");
            const next = new Date("2026-12-11T05:00:00Z");
            const later = new Date("2026-12-12T05:00:00Z");
            await importAt(
                userId,
                UserPlaytimeSource.STEAM,
                [app(511, 3_600)],
                first,
            );
            await submitAt(userId, 511, 5_400, { lastPlayedDate }, submitted);
            await importAt(
                userId,
                UserPlaytimeSource.STEAM,
                [app(511, 5_400)],
                next,
            );

            expect(await periodTotal(userId, first, next)).toBe(1_800);
            expect((await rowsFor(userId))[0]).toMatchObject({
                totalPlaytimeSeconds: 5_400,
                lastPlayedDate,
            });

            await importAt(
                userId,
                UserPlaytimeSource.STEAM,
                [app(511, 6_000)],
                later,
            );
            expect(await periodTotal(userId, first, later)).toBe(2_400);
        });

        it("replaces a guessed date with an earlier real one", async () => {
            const userId = randomUUID();
            const lastPlayedDate = new Date("2026-12-10T21:31:53Z");
            await importAt(
                userId,
                UserPlaytimeSource.STEAM,
                [app(512, 3_600)],
                new Date("2026-12-01T12:00:00Z"),
            );
            await importAt(
                userId,
                UserPlaytimeSource.STEAM,
                [app(512, 5_400)],
                new Date("2026-12-11T05:00:00Z"),
            );
            await submitAt(
                userId,
                512,
                5_400,
                { lastPlayedDate },
                new Date("2026-12-26T12:00:00Z"),
            );
            await importAt(
                userId,
                UserPlaytimeSource.STEAM,
                [app(512, 5_400)],
                new Date("2026-12-26T13:00:00Z"),
            );
            expect((await rowsFor(userId))[0].lastPlayedDate).toEqual(
                lastPlayedDate,
            );
        });

        it("does not turn a mapping jump into play when only the dates are new", async () => {
            const userId = randomUUID();
            const first = new Date("2026-11-01T12:00:00Z");
            const mapped = new Date("2026-11-02T12:00:00Z");
            const submitted = new Date("2026-12-30T12:00:00Z");
            await importAt(
                userId,
                UserPlaytimeSource.STEAM,
                [app(513, 3_600, "a")],
                first,
            );
            await importAt(
                userId,
                UserPlaytimeSource.STEAM,
                [app(513, 3_600, "a"), app(513, 21_660, "b")],
                mapped,
            );
            await submitAt(
                userId,
                513,
                25_260,
                {
                    firstPlayedDate: new Date("2020-01-01T00:00:00Z"),
                    lastPlayedDate: new Date("2021-01-01T00:00:00Z"),
                },
                submitted,
            );
            expect(await periodTotal(userId, first, submitted)).toBe(0);
        });
    });

    it("consolidates Silksong across Switch and Switch 2 and counts returns per alias", async () => {
        const userId = randomUUID();
        const first = new Date("2026-12-11T12:00:00Z");
        const second = new Date("2026-12-18T12:00:00Z");
        const third = new Date("2026-12-20T12:00:00Z");
        const silksong = (
            platformId: number,
            total: number,
            lastPlayedDate: Date,
        ): RawPlaytimeStreamEntry => ({
            streamKey: "0100SILKSONG",
            aliasKey: `0100SILKSONG:${platformId}`,
            gameId: 700,
            platformId,
            totalPlaytimeSeconds: total,
            firstPlayedDate: new Date("2024-09-04T00:00:00Z"),
            lastPlayedDate,
        });
        const mac = silksong(SWITCH, 171_840, first);
        await importAt(userId, UserPlaytimeSource.NSWITCH, [mac], first);
        await importAt(
            userId,
            UserPlaytimeSource.NSWITCH,
            [mac, silksong(SWITCH_2, 172_620, second)],
            second,
        );

        expect(await rowsFor(userId)).toEqual([
            expect.objectContaining({
                platformId: SWITCH_2,
                totalPlaytimeSeconds: 172_620,
            }),
        ]);
        expect(await periodTotal(userId, first, second)).toBe(780);
        const switch2History = await historyRepository.find({
            where: {
                profileUserId: userId,
                platformId: SWITCH_2,
            },
            order: { id: "ASC" },
        });
        expect(switch2History.map((row) => row.totalPlaytimeSeconds)).toEqual([
            0, 780,
        ]);

        await importAt(
            userId,
            UserPlaytimeSource.NSWITCH,
            [
                silksong(SWITCH, 172_740, third),
                silksong(SWITCH_2, 172_620, second),
            ],
            third,
        );
        expect(await rowsFor(userId)).toEqual([
            expect.objectContaining({
                platformId: SWITCH,
                totalPlaytimeSeconds: 172_740,
            }),
        ]);
        expect(await periodTotal(userId, second, third)).toBe(120);
    });

    it("keeps independent Switch and Switch 2 histories additive", async () => {
        const userId = randomUUID();
        const first = new Date("2026-11-01T12:00:00Z");
        const second = new Date("2026-11-02T12:00:00Z");
        const fortnite = (
            platformId: number,
            total: number,
            firstPlayedDate: Date,
            lastPlayedDate: Date,
        ): RawPlaytimeStreamEntry => ({
            streamKey: "0100FORTNITE",
            aliasKey: `0100FORTNITE:${platformId}`,
            gameId: 701,
            platformId,
            totalPlaytimeSeconds: total,
            firstPlayedDate,
            lastPlayedDate,
        });
        await importAt(
            userId,
            UserPlaytimeSource.NSWITCH,
            [
                fortnite(
                    SWITCH,
                    3600,
                    new Date("2020-01-01T00:00:00Z"),
                    new Date("2023-01-01T00:00:00Z"),
                ),
                fortnite(
                    SWITCH_2,
                    2400,
                    new Date("2024-01-01T00:00:00Z"),
                    new Date("2025-01-01T00:00:00Z"),
                ),
            ],
            first,
        );
        expect(await rowsFor(userId)).toEqual([
            expect.objectContaining({
                platformId: SWITCH,
                totalPlaytimeSeconds: 3600,
            }),
            expect.objectContaining({
                platformId: SWITCH_2,
                totalPlaytimeSeconds: 2400,
            }),
        ]);
        await importAt(
            userId,
            UserPlaytimeSource.NSWITCH,
            [
                fortnite(
                    SWITCH,
                    3600,
                    new Date("2020-01-01T00:00:00Z"),
                    new Date("2023-01-01T00:00:00Z"),
                ),
                fortnite(
                    SWITCH_2,
                    2500,
                    new Date("2024-01-01T00:00:00Z"),
                    new Date("2026-11-02T00:00:00Z"),
                ),
            ],
            second,
        );
        expect(await periodTotal(userId, first, second)).toBe(100);
    });

    it("moves an Xbox title to its preferred platform without duplicating lifetime", async () => {
        const userId = randomUUID();
        const first = new Date("2026-11-01T12:00:00Z");
        const second = new Date("2026-11-02T12:00:00Z");
        const third = new Date("2026-11-03T12:00:00Z");
        const xbox = (
            platformId: number,
            total: number,
            lastPlayedDate?: Date | null,
        ): RawPlaytimeStreamEntry => ({
            streamKey: "xbox-title",
            aliasKey: "xbox-title",
            gameId: 800,
            platformId,
            totalPlaytimeSeconds: total,
            lastPlayedDate,
        });
        const played = new Date("2026-10-30T12:00:00Z");
        await importAt(
            userId,
            UserPlaytimeSource.XBOX,
            [xbox(XBOX_ONE, 3600, played)],
            first,
        );
        await importAt(
            userId,
            UserPlaytimeSource.XBOX,
            [xbox(XBOX_SERIES, 3600, null)],
            second,
        );

        expect(await periodTotal(userId, first, second)).toBe(0);
        expect(await historyRepository.countBy({ profileUserId: userId })).toBe(
            1,
        );
        expect(await rowsFor(userId)).toEqual([
            expect.objectContaining({
                platformId: XBOX_SERIES,
                totalPlaytimeSeconds: 3600,
                lastPlayedDate: played,
            }),
        ]);

        await importAt(
            userId,
            UserPlaytimeSource.XBOX,
            [xbox(XBOX_SERIES, 3720, third)],
            third,
        );
        expect(await periodTotal(userId, second, third)).toBe(120);
        expect(await rowsFor(userId)).toEqual([
            expect.objectContaining({
                platformId: XBOX_SERIES,
                totalPlaytimeSeconds: 3720,
            }),
        ]);
    });

    it("sums independent PSN titles and deduplicates mirrored cross-generation copies", async () => {
        const userId = randomUUID();
        const first = new Date("2026-11-01T12:00:00Z");
        const second = new Date("2026-11-02T12:00:00Z");
        const psn = (
            titleId: string,
            gameId: number,
            platformId: number,
            totalPlaytimeSeconds: number,
            firstPlayedDate: Date,
            lastPlayedDate: Date,
        ): RawPlaytimeStreamEntry => ({
            streamKey: titleId,
            aliasKey: `${titleId}:${platformId}`,
            gameId,
            platformId,
            totalPlaytimeSeconds,
            firstPlayedDate,
            lastPlayedDate,
        });
        await importAt(
            userId,
            UserPlaytimeSource.PSN,
            [
                psn(
                    "CUSA-1",
                    900,
                    PS4,
                    3600,
                    new Date("2024-01-01T00:00:00Z"),
                    new Date("2024-06-01T00:00:00Z"),
                ),
                psn(
                    "CUSA-2",
                    900,
                    PS4,
                    2400,
                    new Date("2025-01-01T00:00:00Z"),
                    new Date("2025-06-01T00:00:00Z"),
                ),
                psn(
                    "CUSA-3",
                    901,
                    PS4,
                    7200,
                    new Date("2025-01-01T00:00:00Z"),
                    new Date("2025-12-01T00:00:00Z"),
                ),
                psn(
                    "PPSA-3",
                    901,
                    PS5,
                    7200,
                    new Date("2025-01-01T00:00:00Z"),
                    new Date("2025-12-01T00:00:00Z"),
                ),
            ],
            first,
        );
        expect(await rowsFor(userId)).toEqual([
            expect.objectContaining({
                gameId: 900,
                platformId: PS4,
                totalPlaytimeSeconds: 6000,
            }),
            expect.objectContaining({
                gameId: 901,
                platformId: PS5,
                totalPlaytimeSeconds: 7200,
            }),
        ]);
        expect(await historyRepository.countBy({ profileUserId: userId })).toBe(
            2,
        );

        await importAt(
            userId,
            UserPlaytimeSource.PSN,
            [
                psn(
                    "CUSA-1",
                    900,
                    PS4,
                    3660,
                    new Date("2024-01-01T00:00:00Z"),
                    new Date("2026-11-02T00:00:00Z"),
                ),
                psn(
                    "CUSA-2",
                    900,
                    PS4,
                    2400,
                    new Date("2025-01-01T00:00:00Z"),
                    new Date("2025-06-01T00:00:00Z"),
                ),
                psn(
                    "CUSA-3",
                    901,
                    PS4,
                    7500,
                    new Date("2025-01-01T00:00:00Z"),
                    new Date("2026-11-02T00:00:00Z"),
                ),
                psn(
                    "PPSA-3",
                    901,
                    PS5,
                    7500,
                    new Date("2025-01-01T00:00:00Z"),
                    new Date("2026-11-02T00:00:00Z"),
                ),
            ],
            second,
        );
        expect(await periodTotal(userId, first, second)).toBe(360);
    });

    it("does not count historical playtime from new Epic or RetroAchievements mappings", async () => {
        const userId = randomUUID();
        const first = new Date("2026-11-01T12:00:00Z");
        const second = new Date("2026-11-02T12:00:00Z");
        const epic = (
            streamKey: string,
            totalPlaytimeSeconds: number,
        ): RawPlaytimeStreamEntry => ({
            streamKey,
            aliasKey: streamKey,
            gameId: 1000,
            platformId: PC,
            totalPlaytimeSeconds,
        });
        await importAt(
            userId,
            UserPlaytimeSource.EPICGAMES,
            [epic("ns:old", 1000)],
            first,
        );
        await importAt(
            userId,
            UserPlaytimeSource.EPICGAMES,
            [epic("ns:old", 1000), epic("ns:new", 5000)],
            second,
        );
        expect(await periodTotal(userId, first, second)).toBe(0);

        const ra = (
            streamKey: string,
            totalPlaytimeSeconds: number,
        ): RawPlaytimeStreamEntry => ({
            streamKey,
            aliasKey: streamKey,
            gameId: 1001,
            platformId: 29,
            totalPlaytimeSeconds,
        });
        const raFirst = new Date("2026-11-03T12:00:00Z");
        const raSecond = new Date("2026-11-04T12:00:00Z");
        await importAt(
            userId,
            UserPlaytimeSource.RETROACHIEVEMENTS,
            [ra("1:1", 1000)],
            raFirst,
        );
        await importAt(
            userId,
            UserPlaytimeSource.RETROACHIEVEMENTS,
            [ra("1:1", 1000), ra("2:1", 2000)],
            raSecond,
        );
        expect(await periodTotal(userId, raFirst, raSecond)).toBe(0);
    });

    it("does not rewrite stream rows when provider dates differ only in sub-second precision", async () => {
        const userId = randomUUID();
        const first = new Date("2026-12-01T12:00:00Z");
        const second = new Date("2026-12-02T12:00:00Z");
        const entry: RawPlaytimeStreamEntry = {
            streamKey: "CUSA-SUBSEC",
            aliasKey: `CUSA-SUBSEC:${PS4}`,
            gameId: 1200,
            platformId: PS4,
            totalPlaytimeSeconds: 3600,
            firstPlayedDate: new Date("2024-01-01T00:00:00.789Z"),
            lastPlayedDate: new Date("2026-11-30T10:20:30.333Z"),
        };
        await importAt(userId, UserPlaytimeSource.PSN, [entry], first);
        const stateRepository = source.getRepository(UserPlaytimeStreamState);
        const aliasRepository = source.getRepository(UserPlaytimeStreamAlias);
        const stateSave = jest.spyOn(stateRepository, "save");
        const aliasSave = jest.spyOn(aliasRepository, "save");
        try {
            await importAt(userId, UserPlaytimeSource.PSN, [entry], second);
            expect(stateSave).not.toHaveBeenCalled();
            expect(aliasSave).not.toHaveBeenCalled();
        } finally {
            stateSave.mockRestore();
            aliasSave.mockRestore();
        }
    });

    it("counts a growing stream even when a removed stream keeps the aggregate total equal", async () => {
        const userId = randomUUID();
        const first = new Date("2026-11-01T12:00:00Z");
        const second = new Date("2026-11-02T12:00:00Z");
        const gog = (
            streamKey: string,
            totalPlaytimeSeconds: number,
        ): RawPlaytimeStreamEntry => ({
            streamKey,
            aliasKey: streamKey,
            gameId: 1100,
            platformId: PC,
            totalPlaytimeSeconds,
        });
        await importAt(
            userId,
            UserPlaytimeSource.GOG,
            [gog("a", 100), gog("b", 100)],
            first,
        );
        expect((await rowsFor(userId))[0].totalPlaytimeSeconds).toBe(200);
        await importAt(userId, UserPlaytimeSource.GOG, [gog("b", 200)], second);
        expect((await rowsFor(userId))[0].totalPlaytimeSeconds).toBe(200);
        expect(await periodTotal(userId, first, second)).toBe(100);
    });
});
