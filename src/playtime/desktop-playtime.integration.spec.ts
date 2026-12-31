import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { BadRequestException } from "@nestjs/common";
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
import { DesktopPlaytimeService } from "./desktop-playtime.service";
import { UserPlaytime } from "./entity/user-playtime.entity";
import { UserPlaytimeHistory } from "./entity/user-playtime-history.entity";
import { UserPlaytimeStreamState } from "./entity/user-playtime-stream-state.entity";
import { PlaytimeHistoryService } from "./playtime-history.service";
import { PlaytimeService } from "./playtime.service";
import { UserPlaytimeSource } from "./playtime.constants";

const PC = 6;
const LINUX = 3;
const GAME = 100;
const OTHER_GAME = 101;
const LAPTOP = "laptop-0001";
const TOWER = "tower-00001";
const DAY = 24 * 3600 * 1000;

describe("desktop playtime on disposable MySQL", () => {
    const database = `desktop_playtime_test_${randomUUID().replaceAll("-", "")}`;
    let source: DataSource;
    let admin: DataSource;
    let currentRepository: Repository<UserPlaytime>;
    let historyRepository: Repository<UserPlaytimeHistory>;
    let history: PlaytimeHistoryService;
    let playtimes: PlaytimeService;
    let desktop: DesktopPlaytimeService;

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
            "profile",
            "game",
            "game_platform",
            "user_playtime",
            "user_playtime_history",
        ]);
        const runner = source.createQueryRunner();
        try {
            await new AddPlaytimeStreamState1800500000000().up(runner);
            await new AddPlaytimeHistoryObservedGame1802100000000().up(runner);
            await runner.query("SET FOREIGN_KEY_CHECKS = 0");
            await runner.query("SET SESSION sql_mode = ''");
            for (const id of [GAME, OTHER_GAME])
                await runner.query("INSERT INTO game (id) VALUES (?)", [id]);
            for (const id of [PC, LINUX])
                await runner.query(
                    "INSERT IGNORE INTO game_platform (id) VALUES (?)",
                    [id],
                );
        } finally {
            await runner.query("SET FOREIGN_KEY_CHECKS = 1");
            await runner.query("SET SESSION sql_mode = DEFAULT");
            await runner.release();
        }
        currentRepository = source.getRepository(UserPlaytime);
        historyRepository = source.getRepository(UserPlaytimeHistory);
        history = new PlaytimeHistoryService(historyRepository, {} as any);
        playtimes = new PlaytimeService(currentRepository, history);
        desktop = new DesktopPlaytimeService(
            source.getRepository(UserPlaytimeStreamState),
            playtimes,
        );
    });

    afterAll(async () => {
        deleteDataSourceByName("default");
        if (source?.isInitialized) await source.destroy();
        if (admin?.isInitialized) {
            await admin.query(`DROP DATABASE \`${database}\``);
            await admin.destroy();
        }
    });

    const newUser = async () => {
        const userId = randomUUID();
        await source.query(
            "INSERT IGNORE INTO profile (userId, username) VALUES (?, ?)",
            [userId, userId.slice(0, 20)],
        );
        return userId;
    };
    const counter = (
        key: string,
        totalPlaytimeSeconds: number,
        gameId = GAME,
        platformId = PC,
    ) => ({
        key,
        gameId,
        platformId,
        totalPlaytimeSeconds,
        firstPlayedDate: new Date(Date.now() - DAY),
        lastPlayedDate: new Date(Date.now() - DAY / 2),
    });
    const send = (
        userId: string,
        deviceId: string,
        ...counters: ReturnType<typeof counter>[]
    ) => desktop.submit(userId, { deviceId, counters });
    const totals = async (userId: string) =>
        Object.fromEntries(
            (await currentRepository.findBy({ profileUserId: userId })).map(
                (row) => [
                    `${row.source}:${row.gameId}:${row.platformId}`,
                    row.totalPlaytimeSeconds,
                ],
            ),
        );
    const historyRows = (userId: string) =>
        historyRepository.countBy({ profileUserId: userId });
    const historySnapshot = async (userId: string) =>
        (await historyRepository.findBy({ profileUserId: userId }))
            .map((row) => [
                row.id,
                row.source,
                Number(row.gameId),
                Number(row.platformId),
                row.totalPlaytimeSeconds,
                row.createdAt.getTime(),
                row.updatedAt.getTime(),
            ])
            .sort((a, b) => Number(a[0]) - Number(b[0]));

    it("adds up two devices and leaves the device that did not write alone", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        await send(userId, TOWER, counter("a", 500));
        expect(await totals(userId)).toEqual({ "desktop:100:6": 1500 });
        await send(userId, LAPTOP, counter("a", 1200));
        expect(await totals(userId)).toEqual({ "desktop:100:6": 1700 });
        const { counters } = await desktop.find(userId);
        expect(
            counters.map((c) => [c.deviceId, c.key, c.totalPlaytimeSeconds]),
        ).toEqual([
            [LAPTOP, "a", 1200],
            [TOWER, "a", 500],
        ]);
    });

    it("changes nothing when a request is repeated", async () => {
        const userId = await newUser();
        const first = counter("a", 1000);
        await send(userId, LAPTOP, first);
        const grown = { ...first, totalPlaytimeSeconds: 1300 };
        await send(userId, LAPTOP, grown);
        const before = [await totals(userId), await historyRows(userId)];
        await send(userId, LAPTOP, grown);
        expect([await totals(userId), await historyRows(userId)]).toEqual(
            before,
        );
    });

    it("adds two local copies of one game", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 100), counter("b", 50));
        expect(await totals(userId)).toEqual({ "desktop:100:6": 150 });
    });

    it("corrects a total down and counts only later growth", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 10_000));
        await send(userId, LAPTOP, counter("a", 4000));
        expect(await totals(userId)).toEqual({ "desktop:100:6": 4000 });
        const start = new Date();
        await new Promise((done) => setTimeout(done, 5));
        await send(userId, LAPTOP, counter("a", 4100));
        const rows = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: start,
            endDate: new Date(Date.now() + 1000),
        });
        expect(rows.map((row) => row.totalPlaytimeInPeriodSeconds)).toEqual([
            100,
        ]);
    });

    it("moves a counter to another game without touching the other device", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        await send(userId, TOWER, counter("a", 500));
        const before = await historyRows(userId);
        await send(userId, LAPTOP, counter("a", 1000, OTHER_GAME));
        expect(await totals(userId)).toEqual({
            "desktop:100:6": 500,
            "desktop:101:6": 1000,
        });
        // A new match is no play time of its own.
        expect(await historyRows(userId)).toBe(before);
        await send(userId, TOWER, counter("a", 500, OTHER_GAME));
        expect(await totals(userId)).toEqual({ "desktop:101:6": 1500 });
    });

    it("moves desktop history with its counter to another game", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        const before = await historyRepository.findBy({
            profileUserId: userId,
        });
        expect(before).toHaveLength(1);
        await send(userId, LAPTOP, counter("a", 1000, OTHER_GAME));
        const after = await historyRepository.findBy({ profileUserId: userId });
        expect(after).toHaveLength(before.length);
        expect(
            after.map((row) => [
                Number(row.gameId),
                Number(row.platformId),
                row.totalPlaytimeSeconds,
                row.createdAt.getTime(),
            ]),
        ).toEqual([
            [
                OTHER_GAME,
                PC,
                before[0].totalPlaytimeSeconds,
                before[0].createdAt.getTime(),
            ],
        ]);
        const rows = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date(Date.now() - 2 * DAY),
            endDate: new Date(Date.now() + 1000),
        });
        expect(
            rows.map((row) => [row.gameId, row.totalPlaytimeInPeriodSeconds]),
        ).toEqual([[OTHER_GAME, 1000]]);
        const current = await currentRepository.findOneByOrFail({
            profileUserId: userId,
        });
        expect(current.recentPlaytimeSeconds).toBe(1000);
    });

    it("adds growth to the moved desktop history", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        await send(userId, LAPTOP, counter("a", 1300, OTHER_GAME));
        const rows = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date(Date.now() - 2 * DAY),
            endDate: new Date(Date.now() + 1000),
        });
        expect(
            rows.map((row) => [row.gameId, row.totalPlaytimeInPeriodSeconds]),
        ).toEqual([[OTHER_GAME, 1300]]);
    });

    it("keeps same-request growth on the new game's side of a move", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        await send(userId, LAPTOP, counter("a", 1300));
        await send(userId, LAPTOP, counter("a", 1500, OTHER_GAME));
        const rows = await historyRepository.findBy({ profileUserId: userId });
        expect(
            rows
                .map((row) => [
                    Number(row.gameId),
                    row.observedGameId === null
                        ? null
                        : Number(row.observedGameId),
                    row.totalPlaytimeSeconds,
                ])
                .sort((a, b) => Number(a[2]) - Number(b[2])),
        ).toEqual([
            [OTHER_GAME, GAME, 1000],
            [OTHER_GAME, GAME, 1300],
            [OTHER_GAME, null, 1500],
        ]);
        const start = new Date(Date.now() - 2 * DAY);
        const end = new Date(Date.now() + 1000);
        const defaultTotals = await history.getTotalPlaytimeForPeriod(
            { userId, startDate: start, endDate: end },
            { excludeInitialObservations: true },
        );
        expect(
            defaultTotals.map((row) => [
                row.gameId,
                row.totalPlaytimeInPeriodSeconds,
            ]),
        ).toEqual([[OTHER_GAME, 500]]);
        const observedTotals = await history.getTotalPlaytimeForPeriod(
            { userId, startDate: start, endDate: end },
            { excludeInitialObservations: true, byObservedGame: true },
        );
        expect(
            observedTotals
                .map((row) => [row.gameId, row.totalPlaytimeInPeriodSeconds])
                .sort((a, b) => Number(a[0]) - Number(b[0])),
        ).toEqual([
            [GAME, 300],
            [OTHER_GAME, 200],
        ]);
    });

    it("moves desktop history back when the counter returns", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        await send(userId, LAPTOP, counter("a", 1000, OTHER_GAME));
        await send(userId, LAPTOP, counter("a", 1000));
        expect(await historyRows(userId)).toBe(1);
        const rows = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date(Date.now() - 2 * DAY),
            endDate: new Date(Date.now() + 1000),
        });
        expect(
            rows.map((row) => [row.gameId, row.totalPlaytimeInPeriodSeconds]),
        ).toEqual([[GAME, 1000]]);
    });

    it("moves desktop history only when the old game has no stream left", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        await send(userId, TOWER, counter("a", 500));
        await send(userId, LAPTOP, counter("a", 1000, OTHER_GAME));
        let rows = await historyRepository.findBy({
            profileUserId: userId,
        });
        expect(
            rows.map((row) => [
                Number(row.gameId),
                Number(row.platformId),
                row.totalPlaytimeSeconds,
            ]),
        ).toEqual([[GAME, PC, 1000]]);
        let period = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date(Date.now() - 2 * DAY),
            endDate: new Date(Date.now() + 1000),
        });
        expect(
            period.map((row) => [
                row.gameId,
                row.platformId,
                row.totalPlaytimeInPeriodSeconds,
            ]),
        ).toEqual([[GAME, PC, 1000]]);
        await send(userId, TOWER, counter("a", 500, OTHER_GAME));
        rows = await historyRepository.findBy({ profileUserId: userId });
        expect(
            rows.map((row) => [
                Number(row.gameId),
                Number(row.platformId),
                row.totalPlaytimeSeconds,
            ]),
        ).toEqual([[OTHER_GAME, PC, 1000]]);
        period = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date(Date.now() - 2 * DAY),
            endDate: new Date(Date.now() + 1000),
        });
        expect(
            period.map((row) => [
                row.gameId,
                row.platformId,
                row.totalPlaytimeInPeriodSeconds,
            ]),
        ).toEqual([[OTHER_GAME, PC, 1000]]);
        expect(await totals(userId)).toEqual({ "desktop:101:6": 1500 });
    });

    it("does not move desktop history into a game that has it", async () => {
        const userId = await newUser();
        await send(
            userId,
            LAPTOP,
            counter("a", 1000),
            counter("b", 500, OTHER_GAME),
        );
        const before = await historyRepository.findBy({
            profileUserId: userId,
        });
        expect(before).toHaveLength(2);
        await send(userId, LAPTOP, counter("a", 1000, OTHER_GAME));
        const after = await historyRepository.findBy({ profileUserId: userId });
        expect(
            after.map((row) => [Number(row.gameId), row.totalPlaytimeSeconds]),
        ).toEqual(
            before.map((row) => [Number(row.gameId), row.totalPlaytimeSeconds]),
        );
    });

    it("moves desktop history on a platform change of one user only", async () => {
        const userId = await newUser();
        const other = await newUser();
        await send(userId, LAPTOP, counter("a", 1000, GAME, PC));
        await send(other, LAPTOP, counter("a", 1000, GAME, PC));
        await send(userId, LAPTOP, counter("a", 1000, GAME, LINUX));
        const rows = await historyRepository.findBy({ profileUserId: userId });
        expect(rows.map((row) => Number(row.platformId))).toEqual([LINUX]);
        const otherRows = await historyRepository.findBy({
            profileUserId: other,
        });
        expect(otherRows.map((row) => Number(row.platformId))).toEqual([PC]);
        const period = await history.getTotalPlaytimeForPeriod({
            userId,
            platformId: LINUX,
            startDate: new Date(Date.now() - 2 * DAY),
            endDate: new Date(Date.now() + 1000),
        });
        expect(
            period.map((row) => [
                row.gameId,
                row.platformId,
                row.totalPlaytimeInPeriodSeconds,
            ]),
        ).toEqual([[GAME, LINUX, 1000]]);
    });

    it("moves only the first desktop history when two old games share a new one", async () => {
        const userId = await newUser();
        await send(
            userId,
            LAPTOP,
            counter("a", 1000, GAME, PC),
            counter("b", 500, GAME, LINUX),
        );
        await send(
            userId,
            LAPTOP,
            counter("a", 1000, OTHER_GAME, PC),
            counter("b", 500, OTHER_GAME, PC),
        );
        const rows = await historyRepository.findBy({ profileUserId: userId });
        expect(
            rows
                .map((row) => [
                    Number(row.gameId),
                    Number(row.platformId),
                    row.totalPlaytimeSeconds,
                ])
                .sort((a, b) => Number(a[0]) - Number(b[0])),
        ).toEqual([
            [GAME, LINUX, 500],
            [OTHER_GAME, PC, 1000],
        ]);
        const period = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date(Date.now() - 2 * DAY),
            endDate: new Date(Date.now() + 1000),
        });
        expect(
            period
                .map((row) => [
                    row.gameId,
                    row.platformId,
                    row.totalPlaytimeInPeriodSeconds,
                ])
                .sort((a, b) => Number(a[0]) - Number(b[0])),
        ).toEqual([
            [GAME, LINUX, 500],
            [OTHER_GAME, PC, 1000],
        ]);
    });

    it("keeps desktop history when two counters swap games in one request", async () => {
        const userId = await newUser();
        await send(
            userId,
            LAPTOP,
            counter("a", 1000),
            counter("b", 500, OTHER_GAME),
        );
        const before = await historySnapshot(userId);
        expect(before).toHaveLength(2);
        await send(
            userId,
            LAPTOP,
            counter("a", 1000, OTHER_GAME),
            counter("b", 500),
        );
        expect(await historySnapshot(userId)).toEqual(before);
    });

    it("keeps desktop history when counters of one game go to two games", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000), counter("b", 500));
        const before = await historySnapshot(userId);
        expect(before).toHaveLength(1);
        await send(
            userId,
            LAPTOP,
            counter("a", 1000, OTHER_GAME, PC),
            counter("b", 500, OTHER_GAME, LINUX),
        );
        expect(await historySnapshot(userId)).toEqual(before);
    });

    it("keeps desktop history while another device holds a withdrawn counter", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        await send(userId, TOWER, counter("a", 500));
        await send(userId, TOWER, counter("a", 0));
        const before = await historySnapshot(userId);
        expect(before).toHaveLength(1);
        await send(userId, LAPTOP, counter("a", 1000, OTHER_GAME));
        expect(await historySnapshot(userId)).toEqual(before);
    });

    it("moves corrected desktop history and adds later growth to the new game", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        await send(userId, LAPTOP, counter("a", 600));
        await send(userId, LAPTOP, counter("a", 600, OTHER_GAME));
        const moved = await historyRepository.findBy({
            profileUserId: userId,
        });
        expect(
            moved.map((row) => [
                Number(row.gameId),
                Number(row.platformId),
                row.totalPlaytimeSeconds,
            ]),
        ).toEqual([[OTHER_GAME, PC, 1000]]);
        const periodBefore = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date(Date.now() - 2 * DAY),
            endDate: new Date(Date.now() + 1000),
        });
        const totalBefore = periodBefore.reduce(
            (sum, row) => sum + row.totalPlaytimeInPeriodSeconds,
            0,
        );
        expect(totalBefore).toBe(1000);
        await send(userId, LAPTOP, counter("a", 700, OTHER_GAME));
        const rows = await historyRepository.findBy({ profileUserId: userId });
        expect(
            rows
                .map((row) => [
                    Number(row.gameId),
                    Number(row.platformId),
                    row.totalPlaytimeSeconds,
                ])
                .sort((a, b) => Number(a[2]) - Number(b[2])),
        ).toEqual([
            [OTHER_GAME, PC, 1000],
            [OTHER_GAME, PC, 1100],
        ]);
        const periodAfter = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date(Date.now() - 2 * DAY),
            endDate: new Date(Date.now() + 1000),
        });
        const totalAfter = periodAfter.reduce(
            (sum, row) => sum + row.totalPlaytimeInPeriodSeconds,
            0,
        );
        expect(totalAfter - totalBefore).toBe(100);
    });

    it("keeps history when a store stream changes game", async () => {
        const userId = await newUser();
        const changed = new Date(Date.now() - DAY / 4);
        const importSteam = (gameId: number) =>
            playtimes.saveImported(
                [
                    {
                        profileUserId: userId,
                        source: UserPlaytimeSource.STEAM,
                        gameId,
                        platformId: PC,
                        totalPlaytimeSeconds: 1000,
                        firstPlayedDate: changed,
                        lastPlayedDate: changed,
                        recentPlaytimeSeconds: undefined,
                        totalPlayCount: 0,
                        streams: [
                            {
                                streamKey: "steam-1",
                                gameId,
                                platformId: PC,
                                totalPlaytimeSeconds: 1000,
                                firstPlayedDate: changed,
                                lastPlayedDate: changed,
                                aliases: [
                                    {
                                        aliasKey: "steam-1",
                                        platformId: PC,
                                        totalPlaytimeSeconds: 1000,
                                        firstPlayedDate: changed,
                                        lastPlayedDate: changed,
                                    },
                                ],
                            },
                        ],
                    },
                ],
                new Map(),
            );
        await importSteam(GAME);
        expect(await historyRows(userId)).toBe(1);
        await importSteam(OTHER_GAME);
        const rows = await historyRepository.findBy({ profileUserId: userId });
        expect(rows.map((row) => [row.source, Number(row.gameId)])).toEqual([
            [UserPlaytimeSource.STEAM, GAME],
        ]);
    });

    it("withdraws a counter and takes it back without new play time", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        await send(userId, TOWER, counter("a", 500));
        const before = await historyRows(userId);
        await send(userId, LAPTOP, counter("a", 0));
        expect(await totals(userId)).toEqual({ "desktop:100:6": 500 });
        await send(userId, TOWER, counter("a", 0));
        expect(await totals(userId)).toEqual({});
        expect((await desktop.find(userId)).counters).toEqual([]);
        await send(userId, LAPTOP, counter("a", 1000));
        expect(await totals(userId)).toEqual({ "desktop:100:6": 1000 });
        expect(await historyRows(userId)).toBe(before);
    });

    it("keeps the checkpoint when a withdrawn counter returns on another game", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 3600));
        await send(userId, LAPTOP, counter("a", 0));
        const before = await historyRows(userId);
        await send(userId, LAPTOP, counter("a", 3600, OTHER_GAME));
        expect(await totals(userId)).toEqual({ "desktop:101:6": 3600 });
        // Its time already moved with the counter, so no period estimate appears.
        expect(await historyRows(userId)).toBe(before);
        const rows = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date(Date.now() - DAY),
            endDate: new Date(),
        });
        // Its history moved with the counter, so the estimate is of the new game.
        expect(rows.map((row) => Number(row.gameId))).toEqual([OTHER_GAME]);
    });

    it("refuses a series total above the stored limit and changes nothing", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, counter("a", 1000));
        const before = [await totals(userId), await historyRows(userId)];
        await expect(
            send(userId, LAPTOP, counter("a", 2147483647), counter("b", 1)),
        ).rejects.toThrow(BadRequestException);
        expect([await totals(userId), await historyRows(userId)]).toEqual(
            before,
        );
    });

    it("answers for each counter and keeps the good ones", async () => {
        const userId = await newUser();
        const { results } = await send(
            userId,
            LAPTOP,
            counter("a", 100, 999_999),
            counter("b", 100),
            counter("c", 100, GAME, 999_999),
            counter("d", 0, 999_999),
        );
        expect(results).toEqual([
            { key: "a", status: "unknown_game" },
            { key: "b", status: "accepted" },
            { key: "c", status: "unknown_platform" },
            { key: "d", status: "accepted" },
        ] as any);
        expect(await totals(userId)).toEqual({ "desktop:100:6": 100 });
    });

    it("keeps platforms, stores and users apart", async () => {
        const userId = await newUser();
        const other = await newUser();
        await playtimes.submit(userId, {
            gameId: GAME,
            platformId: PC,
            source: UserPlaytimeSource.STEAM,
            totalPlaytimeSeconds: 7000,
            lastPlayedDate: null,
        });
        await send(
            userId,
            LAPTOP,
            counter("a", 100),
            counter("b", 50, GAME, LINUX),
        );
        expect(await totals(userId)).toEqual({
            "steam:100:6": 7000,
            "desktop:100:6": 100,
            "desktop:100:3": 50,
        });
        await send(other, LAPTOP, counter("a", 0));
        expect((await desktop.find(other)).counters).toEqual([]);
        expect((await desktop.find(userId)).counters).toHaveLength(2);
    });

    it("loses nothing when devices write at the same time", async () => {
        const userId = await newUser();
        const devices = Array.from({ length: 6 }, (_, n) => `device-${n}-xx`);
        await Promise.all(
            devices.map((device) => send(userId, device, counter("a", 100))),
        );
        await Promise.all(
            devices.map((device) => send(userId, device, counter("a", 250))),
        );
        expect(await totals(userId)).toEqual({ "desktop:100:6": 1500 });
    });

    it("counts the first total only in a period that holds all its sessions", async () => {
        const userId = await newUser();
        await send(userId, LAPTOP, {
            ...counter("a", 3600),
            firstPlayedDate: new Date(Date.now() - 4 * DAY),
            lastPlayedDate: new Date(Date.now() - 2 * DAY),
        });
        const since = async (days: number) =>
            (
                await history.getTotalPlaytimeForPeriod({
                    userId,
                    startDate: new Date(Date.now() - days * DAY),
                    endDate: new Date(),
                })
            ).map((row) => row.totalPlaytimeInPeriodSeconds);
        expect(await since(3)).toEqual([0]);
        expect(await since(5)).toEqual([3600]);
    });

    describe("next to RetroAchievements", () => {
        const RETRO = UserPlaytimeSource.RETROACHIEVEMENTS;
        /** The same write as an import of the connection. */
        const retro = async (
            userId: string,
            totalPlaytimeSeconds: number,
            platformId = PC,
            gameId = GAME,
        ) => {
            const values = {
                platformId,
                totalPlaytimeSeconds,
                lastPlayedDate: new Date(Date.now() - DAY / 4),
            };
            await playtimes.saveImported(
                [
                    {
                        profileUserId: userId,
                        source: RETRO,
                        gameId,
                        firstPlayedDate: undefined,
                        recentPlaytimeSeconds: undefined,
                        totalPlayCount: 0,
                        ...values,
                        streams: [
                            {
                                streamKey: `1:${platformId}`,
                                gameId,
                                ...values,
                                aliases: [{ aliasKey: "1", ...values }],
                            },
                        ],
                    },
                ],
                await playtimes.findForImport(userId, RETRO, [gameId]),
            );
        };
        const inPeriod = async (userId: string) =>
            (
                await history.getTotalPlaytimeForPeriod({
                    userId,
                    startDate: new Date(Date.now() - 2 * DAY),
                    endDate: new Date(Date.now() + 1000),
                })
            ).reduce((sum, row) => sum + row.totalPlaytimeInPeriodSeconds, 0);

        it("keeps only the larger total current, in both orders of arrival", async () => {
            const first = await newUser();
            await send(first, LAPTOP, counter("a", 1200));
            await retro(first, 1000);
            expect(await totals(first)).toEqual({ "desktop:100:6": 1200 });

            const second = await newUser();
            await retro(second, 1000);
            await send(second, LAPTOP, counter("a", 1200));
            expect(await totals(second)).toEqual({ "desktop:100:6": 1200 });
            await retro(second, 1500);
            expect(await totals(second)).toEqual({
                "retroachievements:100:6": 1500,
            });
            // The desktop still finds its own counter.
            expect((await desktop.find(second)).counters).toHaveLength(1);
        });

        it("counts equal totals once", async () => {
            const userId = await newUser();
            await send(userId, LAPTOP, counter("a", 1000));
            await retro(userId, 1000);
            expect(await totals(userId)).toEqual({
                "retroachievements:100:6": 1000,
            });
            await send(userId, LAPTOP, counter("a", 1000));
            expect(await totals(userId)).toEqual({
                "retroachievements:100:6": 1000,
            });
        });

        it("adds the totals of two platforms", async () => {
            const userId = await newUser();
            await send(userId, LAPTOP, counter("a", 1000));
            await retro(userId, 700, LINUX);
            expect(await totals(userId)).toEqual({
                "desktop:100:6": 1000,
                "retroachievements:100:3": 700,
            });
        });

        it("adds to a period only what the larger total grew", async () => {
            const userId = await newUser();
            await send(userId, LAPTOP, counter("a", 1000));
            await retro(userId, 900);
            expect(await inPeriod(userId)).toBe(1000);
            await send(userId, LAPTOP, counter("a", 1300));
            await retro(userId, 1250);
            expect(await inPeriod(userId)).toBe(1300);
            await retro(userId, 1500);
            expect(await inPeriod(userId)).toBe(1500);
            await send(userId, LAPTOP, counter("a", 1600));
            expect(await inPeriod(userId)).toBe(1600);
            const row = await currentRepository.findOneByOrFail({
                profileUserId: userId,
            });
            expect(row.source).toBe(UserPlaytimeSource.DESKTOP);
            expect(row.recentPlaytimeSeconds).toBe(1600);
        });

        it("gives a new connection with old time no part in the period", async () => {
            const userId = await newUser();
            await send(userId, LAPTOP, counter("a", 1200));
            await retro(userId, 90_000);
            expect(await totals(userId)).toEqual({
                "retroachievements:100:6": 90_000,
            });
            expect(await inPeriod(userId)).toBe(1200);
            await retro(userId, 90_600);
            expect(await inPeriod(userId)).toBe(1800);
        });

        it("counts the other source again after a correction or a withdrawal", async () => {
            const userId = await newUser();
            await retro(userId, 1000);
            await send(userId, LAPTOP, counter("a", 5000));
            await send(userId, LAPTOP, counter("a", 800));
            expect(await totals(userId)).toEqual({
                "retroachievements:100:6": 1000,
            });
            await send(userId, LAPTOP, counter("a", 5000));
            await send(userId, LAPTOP, counter("a", 0));
            expect(await totals(userId)).toEqual({
                "retroachievements:100:6": 1000,
            });
        });

        it("counts the other source again when a counter moves to another game", async () => {
            const userId = await newUser();
            await retro(userId, 1000);
            await send(userId, LAPTOP, counter("a", 5000));
            await send(userId, LAPTOP, counter("a", 5000, OTHER_GAME));
            expect(await totals(userId)).toEqual({
                "desktop:101:6": 5000,
                "retroachievements:100:6": 1000,
            });
        });

        it("keeps the last play of both, and knows when RetroAchievements saw one", async () => {
            const userId = await newUser();
            await retro(userId, 1000);
            await send(userId, LAPTOP, counter("a", 5000));
            const row = await currentRepository.findOneByOrFail({
                profileUserId: userId,
            });
            const seen = (
                await playtimes.findLastPlayedByStreams(userId, RETRO)
            ).get(`${GAME}:${PC}`);
            expect(row.lastPlayedDate).toEqual(seen!);
        });

        it("does not move desktop history next to a twin", async () => {
            const oldTwin = await newUser();
            await send(oldTwin, LAPTOP, counter("a", 1000));
            await retro(oldTwin, 500);
            await send(oldTwin, LAPTOP, counter("a", 1000, OTHER_GAME));
            expect(
                (
                    await historyRepository.findBy({
                        profileUserId: oldTwin,
                    })
                ).map((row) => [row.source, Number(row.gameId)]),
            ).toEqual([[UserPlaytimeSource.DESKTOP, GAME]]);
            const oldTwinPeriod = await history.getTotalPlaytimeForPeriod({
                userId: oldTwin,
                startDate: new Date(Date.now() - 2 * DAY),
                endDate: new Date(Date.now() + 1000),
            });
            expect(
                oldTwinPeriod
                    .filter((row) => row.totalPlaytimeInPeriodSeconds > 0)
                    .map((row) => [
                        row.gameId,
                        row.totalPlaytimeInPeriodSeconds,
                    ]),
            ).toEqual([[GAME, 1000]]);

            const newTwin = await newUser();
            await send(newTwin, LAPTOP, counter("a", 1000));
            await retro(newTwin, 500, PC, OTHER_GAME);
            await send(newTwin, LAPTOP, counter("a", 1000, OTHER_GAME));
            expect(
                (
                    await historyRepository.findBy({
                        profileUserId: newTwin,
                    })
                )
                    .map((row) => [row.source, Number(row.gameId)])
                    .sort(),
            ).toEqual(
                [
                    [UserPlaytimeSource.DESKTOP, GAME],
                    [UserPlaytimeSource.RETROACHIEVEMENTS, OTHER_GAME],
                ].sort(),
            );
            const newTwinPeriod = await history.getTotalPlaytimeForPeriod({
                userId: newTwin,
                startDate: new Date(Date.now() - 2 * DAY),
                endDate: new Date(Date.now() + 1000),
            });
            expect(
                newTwinPeriod
                    .filter((row) => row.totalPlaytimeInPeriodSeconds > 0)
                    .map((row) => [
                        row.gameId,
                        row.totalPlaytimeInPeriodSeconds,
                    ]),
            ).toEqual([[GAME, 1000]]);
        });

        it("moves desktop history when RetroAchievements has zero time at the new game", async () => {
            const userId = await newUser();
            await send(userId, LAPTOP, counter("a", 1000));
            await retro(userId, 0, PC, OTHER_GAME);
            await send(userId, LAPTOP, counter("a", 1000, OTHER_GAME));
            const rows = await historyRepository.findBy({
                profileUserId: userId,
            });
            expect(
                rows
                    .filter((row) => row.source === UserPlaytimeSource.DESKTOP)
                    .map((row) => [
                        Number(row.gameId),
                        row.totalPlaytimeSeconds,
                    ]),
            ).toEqual([[OTHER_GAME, 1000]]);
            const period = await history.getTotalPlaytimeForPeriod({
                userId,
                startDate: new Date(Date.now() - 2 * DAY),
                endDate: new Date(Date.now() + 1000),
            });
            expect(
                period
                    .filter((row) => row.totalPlaytimeInPeriodSeconds > 0)
                    .map((row) => [
                        row.source,
                        row.gameId,
                        row.totalPlaytimeInPeriodSeconds,
                    ]),
            ).toEqual([[UserPlaytimeSource.DESKTOP, OTHER_GAME, 1000]]);
        });

        it("keeps the larger one of a total that was sent by hand", async () => {
            const userId = await newUser();
            const submit = (totalPlaytimeSeconds: number) =>
                playtimes.submit(userId, {
                    gameId: GAME,
                    platformId: PC,
                    source: RETRO,
                    totalPlaytimeSeconds,
                    lastPlayedDate: null,
                });
            await send(userId, LAPTOP, counter("a", 1000));
            await submit(900);
            expect(await totals(userId)).toEqual({ "desktop:100:6": 1000 });
            await submit(1100);
            expect(await totals(userId)).toEqual({
                "retroachievements:100:6": 1100,
            });
        });
    });
});
