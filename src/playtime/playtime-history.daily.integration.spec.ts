import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { DataSource, Repository } from "typeorm";
import { createBaselineTables } from "../../test/baseline-schema";
import { AddPlaytimeHistoryObservedGame1802100000000 } from "../migrations/1802100000000-AddPlaytimeHistoryObservedGame";
import { UserPlaytimeHistory } from "./entity/user-playtime-history.entity";
import { PlaytimeHistoryService } from "./playtime-history.service";
import { UserPlaytimeSource } from "./playtime.constants";

describe("daily playtime attribution on disposable MySQL", () => {
    const database = `playtime_daily_test_${randomUUID().replaceAll("-", "")}`;
    let source: DataSource;
    let admin: DataSource;
    let historyRepository: Repository<UserPlaytimeHistory>;
    let history: PlaytimeHistoryService;

    beforeAll(async () => {
        const options = {
            type: "mysql" as const,
            host: "127.0.0.1",
            port: testEnvironment(process.env).mysql.port,
            username: "root",
            password: "igdb-test-root",
            timezone: "Z",
            connectTimeout: 5000,
        };
        admin = await new DataSource(options).initialize();
        await admin.query(`CREATE DATABASE \`${database}\``);
        source = await new DataSource({
            ...options,
            database,
            entities: [resolve(__dirname, "..", "**/*.entity.ts")],
        }).initialize();
        await createBaselineTables(source, [
            "user_playtime",
            "user_playtime_history",
        ]);
        const runner = source.createQueryRunner();
        try {
            await new AddPlaytimeHistoryObservedGame1802100000000().up(runner);
        } finally {
            await runner.release();
        }
        historyRepository = source.getRepository(UserPlaytimeHistory);
        history = new PlaytimeHistoryService(historyRepository, {} as any);
    });

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
        if (admin?.isInitialized) {
            await admin.query(`DROP DATABASE \`${database}\``);
            await admin.destroy();
        }
    });

    type Sample = {
        at: string;
        total: number;
        gameId?: number;
        platformId?: number;
        source?: UserPlaytimeSource;
    };

    const observe = async (userId: string, samples: Sample[]) => {
        for (const sample of samples) {
            await history.save(
                {
                    profileUserId: userId,
                    gameId: sample.gameId ?? 1,
                    source: sample.source ?? UserPlaytimeSource.PSN,
                    platformId: sample.platformId ?? 7,
                    totalPlaytimeSeconds: sample.total,
                } as any,
                new Date(sample.at),
            );
        }
    };

    const dailyTotal = (rows: { seconds: number }[]) =>
        rows.reduce((sum, row) => sum + row.seconds, 0);

    const periodTotal = async (userId: string, start: Date, end: Date) => {
        const rows = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: start,
            endDate: end,
        });
        return rows.reduce(
            (sum, row) => sum + row.totalPlaytimeInPeriodSeconds,
            0,
        );
    };

    const byDay = (rows: { day: string }[]) =>
        [...rows].sort((a, b) => a.day.localeCompare(b.day));

    it("attributes increments to the observed UTC day and sums to the period total", async () => {
        const userId = randomUUID();
        const start = new Date("2026-10-25T00:00:00.000Z");
        const end = new Date("2026-10-28T00:00:00.000Z");
        await observe(userId, [
            { at: "2026-10-24T23:00:00.000Z", total: 100 },
            { at: "2026-10-25T23:59:59.000Z", total: 160 },
            // Correction: contributes zero and becomes the next baseline.
            { at: "2026-10-26T00:00:01.000Z", total: 150 },
            { at: "2026-10-26T12:00:00.000Z", total: 180 },
            { at: "2026-10-27T23:59:59.000Z", total: 200 },
        ]);

        const daily = await history.getDailyPlaytimeForPeriod(
            userId,
            start,
            end,
        );

        expect(byDay(daily)).toEqual([
            { day: "2026-10-25", gameId: 1, platformId: 7, seconds: 60 },
            { day: "2026-10-26", gameId: 1, platformId: 7, seconds: 30 },
            { day: "2026-10-27", gameId: 1, platformId: 7, seconds: 20 },
        ]);
        expect(dailyTotal(daily)).toBe(110);
        expect(await periodTotal(userId, start, end)).toBe(110);
    });

    it("counts a first-ever sample as zero and later increments on their own day", async () => {
        const userId = randomUUID();
        const start = new Date("2026-11-01T00:00:00.000Z");
        const end = new Date("2026-12-01T00:00:00.000Z");
        await observe(userId, [
            { at: "2026-11-15T10:00:00.000Z", total: 500 },
            { at: "2026-11-16T10:00:00.000Z", total: 540 },
        ]);

        const daily = await history.getDailyPlaytimeForPeriod(
            userId,
            start,
            end,
        );

        expect(byDay(daily)).toEqual([
            { day: "2026-11-15", gameId: 1, platformId: 7, seconds: 0 },
            { day: "2026-11-16", gameId: 1, platformId: 7, seconds: 40 },
        ]);
        expect(dailyTotal(daily)).toBe(40);
        expect(await periodTotal(userId, start, end)).toBe(40);
    });

    it("merges sources per game and day while matching the period total", async () => {
        const userId = randomUUID();
        const start = new Date("2026-11-01T00:00:00.000Z");
        const end = new Date("2026-12-01T00:00:00.000Z");
        await observe(userId, [
            {
                at: "2026-10-31T12:00:00.000Z",
                total: 100,
                gameId: 1,
                platformId: 6,
                source: UserPlaytimeSource.STEAM,
            },
            {
                at: "2026-11-02T12:00:00.000Z",
                total: 130,
                gameId: 1,
                platformId: 6,
                source: UserPlaytimeSource.STEAM,
            },
            {
                at: "2026-10-31T12:00:00.000Z",
                total: 500,
                gameId: 1,
                platformId: 6,
                source: UserPlaytimeSource.XBOX,
            },
            {
                at: "2026-11-02T18:00:00.000Z",
                total: 520,
                gameId: 1,
                platformId: 6,
                source: UserPlaytimeSource.XBOX,
            },
            {
                at: "2026-10-31T12:00:00.000Z",
                total: 0,
                gameId: 2,
                platformId: 49,
                source: UserPlaytimeSource.STEAM,
            },
            {
                at: "2026-11-03T12:00:00.000Z",
                total: 100,
                gameId: 2,
                platformId: 49,
                source: UserPlaytimeSource.STEAM,
            },
        ]);

        const daily = await history.getDailyPlaytimeForPeriod(
            userId,
            start,
            end,
        );

        expect(byDay(daily)).toEqual([
            { day: "2026-11-02", gameId: 1, platformId: 6, seconds: 50 },
            { day: "2026-11-03", gameId: 2, platformId: 49, seconds: 100 },
        ]);
        expect(dailyTotal(daily)).toBe(150);
        expect(await periodTotal(userId, start, end)).toBe(150);
    });

    it("attributes moved desktop history to the game it was recorded for", async () => {
        const userId = randomUUID();
        const gameA = 101;
        const gameB = 102;
        const platformId = 6;
        const source = UserPlaytimeSource.DESKTOP;
        const start = new Date("2026-11-11T00:00:00.000Z");
        const end = new Date("2026-11-14T00:00:00.000Z");
        await observe(userId, [
            {
                at: "2026-11-10T10:00:00.000Z",
                total: 1000,
                gameId: gameA,
                platformId,
                source,
            },
            {
                at: "2026-11-11T10:00:00.000Z",
                total: 1600,
                gameId: gameA,
                platformId,
                source,
            },
        ]);
        await history.moveSeries(
            userId,
            source,
            { gameId: gameA, platformId },
            { gameId: gameB, platformId },
        );
        await observe(userId, [
            {
                at: "2026-11-13T10:00:00.000Z",
                total: 1900,
                gameId: gameB,
                platformId,
                source,
            },
        ]);

        const defaultTotals = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: start,
            endDate: end,
        });
        expect(
            defaultTotals.map((row) => [
                row.gameId,
                row.platformId,
                row.totalPlaytimeInPeriodSeconds,
            ]),
        ).toEqual([[gameB, platformId, 900]]);
        const observedTotals = await history.getTotalPlaytimeForPeriod(
            { userId, startDate: start, endDate: end },
            { byObservedGame: true },
        );
        expect(
            observedTotals
                .map((row) => [
                    row.gameId,
                    row.platformId,
                    row.totalPlaytimeInPeriodSeconds,
                ])
                .sort((a, b) => Number(a[0]) - Number(b[0])),
        ).toEqual([
            [gameA, platformId, 600],
            [gameB, platformId, 300],
        ]);

        const defaultDays = await history.getDailyPlaytimeForPeriod(
            userId,
            start,
            end,
        );
        expect(byDay(defaultDays)).toEqual([
            {
                day: "2026-11-11",
                gameId: gameB,
                platformId,
                seconds: 600,
            },
            {
                day: "2026-11-13",
                gameId: gameB,
                platformId,
                seconds: 300,
            },
        ]);
        const observedDays = await history.getDailyPlaytimeForPeriod(
            userId,
            start,
            end,
            { byObservedGame: true },
        );
        expect(byDay(observedDays)).toEqual([
            {
                day: "2026-11-11",
                gameId: gameA,
                platformId,
                seconds: 600,
            },
            {
                day: "2026-11-13",
                gameId: gameB,
                platformId,
                seconds: 300,
            },
        ]);

        const lateStart = new Date("2026-11-12T00:00:00.000Z");
        const lateTotal = await history.getTotalPlaytimeForPeriod(
            { userId, startDate: lateStart, endDate: end },
            { byObservedGame: true },
        );
        expect(
            lateTotal.map((row) => [
                row.gameId,
                row.totalPlaytimeInPeriodSeconds,
            ]),
        ).toEqual([[gameB, 300]]);
    });

    it("keeps the first game across two moves and when moving back", async () => {
        const userId = randomUUID();
        const gameA = 201;
        const gameB = 202;
        const gameC = 203;
        const platformId = 6;
        const source = UserPlaytimeSource.DESKTOP;
        await observe(userId, [
            {
                at: "2026-11-10T10:00:00.000Z",
                total: 1000,
                gameId: gameA,
                platformId,
                source,
            },
        ]);
        await history.moveSeries(
            userId,
            source,
            { gameId: gameA, platformId },
            { gameId: gameB, platformId },
        );
        await observe(userId, [
            {
                at: "2026-11-11T10:00:00.000Z",
                total: 1300,
                gameId: gameB,
                platformId,
                source,
            },
        ]);
        await history.moveSeries(
            userId,
            source,
            { gameId: gameB, platformId },
            { gameId: gameC, platformId },
        );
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
            [gameC, gameA, 1000],
            [gameC, gameB, 1300],
        ]);
        const start = new Date("2026-11-11T00:00:00.000Z");
        const end = new Date("2026-11-12T00:00:00.000Z");
        const observed = await history.getTotalPlaytimeForPeriod(
            { userId, startDate: start, endDate: end },
            { byObservedGame: true },
        );
        expect(
            observed.map((row) => [
                row.gameId,
                row.totalPlaytimeInPeriodSeconds,
            ]),
        ).toEqual([[gameB, 300]]);

        await history.moveSeries(
            userId,
            source,
            { gameId: gameC, platformId },
            { gameId: gameA, platformId },
        );
        const movedBack = await historyRepository.findBy({
            profileUserId: userId,
        });
        expect(
            movedBack.map((row) => [
                Number(row.gameId),
                Number(row.observedGameId),
            ]),
        ).toEqual([
            [gameA, gameA],
            [gameA, gameB],
        ]);
        const backTotals = await history.getTotalPlaytimeForPeriod({
            userId,
            startDate: new Date("2026-11-09T00:00:00.000Z"),
            endDate: new Date("2026-11-12T00:00:00.000Z"),
        });
        expect(
            backTotals.map((row) => [
                row.gameId,
                row.totalPlaytimeInPeriodSeconds,
            ]),
        ).toEqual([[gameA, 300]]);
    });
});
