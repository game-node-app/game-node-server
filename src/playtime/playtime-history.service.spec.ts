import { setCacheManager } from "../utils/cacheable";
import { UserPlaytimeSource } from "./playtime.constants";
import {
    PlaytimeHistoryService,
    findPreviousSyncAt,
    firstObservationSpread,
    spreadPlaytimeSeconds,
} from "./playtime-history.service";

beforeEach(() =>
    setCacheManager({
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn().mockResolvedValue(undefined),
    } as any),
);

test("stores the attempt observation time in the existing history timestamp", async () => {
    const insert = jest.fn();
    const service = new PlaytimeHistoryService({ insert } as any, {} as any);
    const observationAt = new Date("2026-10-25T12:00:00.000Z");
    const playtime = {
        profileUserId: "user",
        gameId: 1,
        source: "psn",
        platformId: 7,
        totalPlaytimeSeconds: 3600,
        lastPlayedDate: new Date("2026-10-01T10:20:30.000Z"),
    } as any;

    await service.save(playtime, observationAt);

    expect(insert).toHaveBeenCalledWith({
        ...playtime,
        id: undefined,
        createdAt: observationAt,
    });
});

test("counts sessions from the first positive observation and later increases", async () => {
    const query = jest.fn().mockResolvedValue([
        { source: "psn", platformId: 7, total: "2" },
        { source: "desktop", platformId: 19, total: "1" },
        { source: "retroachievements", platformId: 19, total: "1" },
    ]);
    const service = new PlaytimeHistoryService({ query } as any, {} as any);

    await expect(service.countSessionsForUserAndGame("user", 7)).resolves.toBe(
        3,
    );

    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("LAG(totalPlaytimeSeconds) OVER");
    expect(sql).toContain(
        "PARTITION BY source, platformId ORDER BY createdAt, id",
    );
    expect(sql).toContain("previous IS NULL AND totalPlaytimeSeconds > 0");
    expect(sql).toContain("totalPlaytimeSeconds > previous");
    expect(params).toEqual(["user", 7]);
});

test("period filtering uses observation time instead of provider played dates", async () => {
    const queryBuilder: any = {};
    const chain = jest.fn(() => queryBuilder);
    Object.assign(queryBuilder, {
        select: chain,
        addSelect: chain,
        groupBy: chain,
        addGroupBy: chain,
        where: chain,
        andWhere: chain,
        subQuery: chain,
        from: chain,
        useIndex: chain,
        orderBy: chain,
        addOrderBy: chain,
        limit: chain,
        getQuery: jest.fn(() => "(SELECT previous.totalPlaytimeSeconds)"),
        getRawMany: jest.fn().mockResolvedValue([]),
    });
    const createQueryBuilder = jest.fn(() => queryBuilder);
    const query = jest.fn().mockResolvedValue([]);
    const service = new PlaytimeHistoryService(
        { createQueryBuilder, query, manager: { createQueryBuilder } } as any,
        {} as any,
    );
    const startDate = new Date("2026-10-11T12:00:00.000Z");
    const endDate = new Date("2026-10-25T12:00:00.000Z");

    await service.getTotalPlaytimeForPeriod({
        userId: "user",
        source: "psn" as any,
        platformId: 7,
        startDate,
        endDate,
    });

    expect(queryBuilder.where).toHaveBeenCalledWith(
        "observation.createdAt > :startDate AND observation.createdAt <= :endDate",
        { startDate, endDate },
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        "observation.source = :source",
        { source: "psn" },
    );
    // The second query fetches first observations from the covering index with the same filters.
    expect(query).toHaveBeenCalledTimes(1);
    const [estimateSql, estimateParams] = query.mock.calls[0];
    expect(estimateSql).toContain("AND source = ?");
    expect(estimateSql).toContain("firstObs.platformId = ?");
    expect(estimateParams).toContain("psn");
    expect(estimateParams).toContain(7);
});

const day = 24 * 60 * 60 * 1000;

const steamSpread = (
    recentPlaytimeSeconds: number,
    totalPlaytimeSeconds: number,
    observedAt: Date,
    startDate: Date,
    endDate: Date,
) => {
    const spread = firstObservationSpread({
        gameId: 1,
        source: UserPlaytimeSource.STEAM,
        platformId: 6,
        observedAt,
        recentPlaytimeSeconds,
        totalPlaytimeSeconds,
        firstPlayedDate: null,
        lastPlayedDate: null,
        previousSyncAt: null,
    })!;
    return spreadPlaytimeSeconds(
        spread.amount,
        spread.from,
        spread.to,
        startDate,
        endDate,
    );
};

describe("first Steam observation estimate", () => {
    it("spreads the provider recent total over the 14 days before observation", () => {
        const endDate = new Date("2026-10-25T12:00:00Z");
        const startDate = new Date(endDate.getTime() - 7 * day);
        const observedAt = new Date(endDate.getTime() - 2 * day);

        expect(
            steamSpread(50_400, 1_000_000, observedAt, startDate, endDate),
        ).toBe(18_000);
    });

    it("keeps the previous window's overlap when the observation is after it", () => {
        const currentStart = new Date("2026-10-25T12:00:00Z");
        const previousStart = new Date(currentStart.getTime() - 7 * day);
        const observedAt = new Date(currentStart.getTime() + 10 * day);

        expect(
            steamSpread(
                50_400,
                1_000_000,
                observedAt,
                previousStart,
                currentStart,
            ),
        ).toBe(14_400);
    });

    it("clamps negative recent time and caps it to the lifetime total", () => {
        const endDate = new Date("2026-10-25T12:00:00Z");
        const startDate = new Date(endDate.getTime() - 14 * day);

        expect(steamSpread(-50, 1_000, endDate, startDate, endDate)).toBe(0);
        expect(steamSpread(500, 40, endDate, startDate, endDate)).toBe(40);
    });
});

describe("spreadPlaytimeSeconds", () => {
    const from = new Date("2026-11-01T00:00:00Z");
    const to = new Date("2026-11-11T00:00:00Z");

    it("keeps the part of a positive interval overlapping the window", () => {
        expect(
            spreadPlaytimeSeconds(
                1_000,
                from,
                to,
                new Date("2026-11-09T00:00:00Z"),
                new Date("2026-11-20T00:00:00Z"),
            ),
        ).toBe(200);
        expect(
            spreadPlaytimeSeconds(
                1_000,
                from,
                to,
                new Date("2026-11-11T00:00:00Z"),
                new Date("2026-11-20T00:00:00Z"),
            ),
        ).toBe(0);
    });

    it("conserves rounding between adjacent windows", () => {
        const middle = new Date(to.getTime() - 3 * day);
        const window = (start: Date, end: Date) =>
            spreadPlaytimeSeconds(101, from, to, start, end);

        expect(window(from, middle) + window(middle, to)).toBe(101);
        expect(
            window(new Date(from.getTime() - day), middle) +
                window(middle, new Date(to.getTime() + day)),
        ).toBe(101);
    });

    it("puts an empty or inverted interval at its end, excluding the window start", () => {
        const at = (start: Date, end: Date, start2 = to) =>
            spreadPlaytimeSeconds(500, start2, to, start, end);
        const before = new Date(to.getTime() - day);
        const after = new Date(to.getTime() + day);

        expect(at(before, to)).toBe(500);
        expect(at(to, after)).toBe(0);
        expect(at(before, to, after)).toBe(500);
        expect(at(to, after, after)).toBe(0);
    });
});

describe("first observation rules", () => {
    const observedAt = new Date("2026-11-16T15:10:00Z");
    const observation = {
        gameId: 1,
        source: UserPlaytimeSource.NSWITCH,
        platformId: 130,
        observedAt,
        recentPlaytimeSeconds: 0,
        totalPlaytimeSeconds: 7_200,
        firstPlayedDate: null,
        lastPlayedDate: null,
        previousSyncAt: null,
    };

    it("spreads from the first played date to the last played date", () => {
        const firstPlayedDate = new Date("2026-11-16T01:49:00Z");
        const lastPlayedDate = new Date("2026-11-16T11:38:00Z");

        expect(
            firstObservationSpread({
                ...observation,
                firstPlayedDate,
                lastPlayedDate,
            }),
        ).toEqual({ amount: 7_200, from: firstPlayedDate, to: lastPlayedDate });
        expect(
            firstObservationSpread({
                ...observation,
                firstPlayedDate,
                lastPlayedDate: new Date("2026-11-17T00:00:00Z"),
            }),
        ).toEqual({ amount: 7_200, from: firstPlayedDate, to: observedAt });
    });

    it("spreads Xbox games new to a syncing connection since the previous sync", () => {
        const previousSyncAt = new Date("2026-11-15T15:10:00Z");
        const xbox = {
            ...observation,
            source: UserPlaytimeSource.XBOX,
            previousSyncAt,
        };

        expect(firstObservationSpread(xbox)).toEqual({
            amount: 7_200,
            from: previousSyncAt,
            to: observedAt,
        });
        expect(
            firstObservationSpread({
                ...xbox,
                lastPlayedDate: new Date("2026-11-15T15:09:59Z"),
            }),
        ).toBeNull();
        expect(
            firstObservationSpread({ ...xbox, previousSyncAt: null }),
        ).toBeNull();
    });

    it("leaves sources without played dates at zero", () => {
        for (const source of [
            UserPlaytimeSource.EPICGAMES,
            UserPlaytimeSource.GOG,
            UserPlaytimeSource.EMULATOR,
        ]) {
            expect(
                firstObservationSpread({
                    ...observation,
                    source,
                    lastPlayedDate: observedAt,
                    previousSyncAt: new Date("2026-11-15T15:10:00Z"),
                }),
            ).toBeNull();
        }
    });
});

describe("findPreviousSyncAt", () => {
    const t1 = new Date("2026-11-10T12:00:00Z");
    const t2 = new Date("2026-11-12T12:00:00Z");
    const t3 = new Date("2026-11-14T12:00:00Z");

    it("returns the largest sync timestamp strictly before observedAt", () => {
        expect(findPreviousSyncAt([], t1)).toBeNull();
        expect(findPreviousSyncAt([t1, t2, t3], t1)).toBeNull();
        expect(findPreviousSyncAt([t1, t2, t3], t2)).toBe(t1);
        expect(findPreviousSyncAt([t1, t2, t3], t3)).toBe(t2);
        expect(
            findPreviousSyncAt([t1, t2, t3], new Date("2026-11-15T00:00:00Z")),
        ).toBe(t3);
        expect(
            findPreviousSyncAt([t1, t2, t3], new Date("2026-11-13T00:00:00Z")),
        ).toBe(t2);
    });
});

test("skips the Xbox sync-times query when no Xbox first-observation candidates exist, and fetches it once when they do", async () => {
    const queryBuilder = playtimeQueryBuilder();
    const query = jest.fn().mockResolvedValueOnce([]);
    const service = new PlaytimeHistoryService(
        {
            query,
            manager: { createQueryBuilder: () => queryBuilder },
        } as any,
        {} as any,
    );

    await service.getTotalPlaytimeForPeriod({
        userId: "user",
        startDate: new Date("2026-01-01T00:00:00Z"),
        endDate: new Date("2026-12-31T23:59:59Z"),
    });
    expect(query).toHaveBeenCalledTimes(1);

    const firstSync = new Date("2026-11-10T12:00:00Z");
    const secondSync = new Date("2026-11-14T12:00:00Z");
    query
        .mockResolvedValueOnce([
            {
                gameId: "12",
                source: UserPlaytimeSource.XBOX,
                platformId: "169",
                observedAt: secondSync,
                recentPlaytimeSeconds: 0,
                totalPlaytimeSeconds: 3_600,
                firstPlayedDate: null,
                lastPlayedDate: null,
            },
        ])
        .mockResolvedValueOnce([
            { createdAt: firstSync },
            { createdAt: secondSync },
        ]);

    const totals = await service.getTotalPlaytimeForPeriod({
        userId: "user",
        startDate: new Date("2026-11-12T12:00:00Z"),
        endDate: new Date("2026-11-14T12:00:00Z"),
    });

    expect(query).toHaveBeenCalledTimes(3);
    const [syncSql, syncParams] = query.mock.calls[2];
    expect(syncSql).toContain("SELECT DISTINCT createdAt");
    expect(syncSql).toContain("IDX_playtime_observation_window");
    expect(syncParams).toEqual(["user", UserPlaytimeSource.XBOX]);
    expect(totals).toEqual([
        {
            gameId: 12,
            source: UserPlaytimeSource.XBOX,
            platformId: 169,
            totalPlaytimeInPeriodSeconds: 1_800,
            estimatedPlaytimeSeconds: 1_800,
        },
    ]);
});

test("the Steam estimate query includes first observations after the window end", async () => {
    const endDate = new Date("2026-10-25T12:00:00Z");
    const startDate = new Date("2026-10-18T12:00:00Z");
    const observedAt = new Date("2026-11-04T12:00:00Z");
    const totalsQuery = playtimeQueryBuilder();
    const query = jest.fn().mockResolvedValue([
        {
            gameId: "1",
            source: "steam",
            platformId: "7",
            observedAt,
            recentPlaytimeSeconds: 50_400,
            totalPlaytimeSeconds: 1_000_000,
            firstPlayedDate: null,
            lastPlayedDate: null,
        },
    ]);
    const service = new PlaytimeHistoryService(
        {
            query,
            manager: { createQueryBuilder: () => totalsQuery },
        } as any,
        {} as any,
    );

    const totals = await service.getTotalPlaytimeForPeriod({
        userId: "user",
        startDate,
        endDate,
    });

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("GROUP BY gameId, source, platformId");
    expect(sql).toContain("ph.createdAt < ?");
    expect(params).toContainEqual(new Date(endDate.getTime() + 14 * day));
    expect(totals).toEqual([
        {
            gameId: 1,
            source: "steam",
            platformId: 7,
            totalPlaytimeInPeriodSeconds: 14_400,
            estimatedPlaytimeSeconds: 14_400,
        },
    ]);
});

test("daily period grouping attributes increments to the observed UTC day", async () => {
    const queryBuilder: any = {};
    const chain = jest.fn(() => queryBuilder);
    Object.assign(queryBuilder, {
        select: chain,
        addSelect: chain,
        groupBy: chain,
        addGroupBy: chain,
        where: chain,
        andWhere: chain,
        subQuery: chain,
        from: chain,
        useIndex: chain,
        orderBy: chain,
        addOrderBy: chain,
        limit: chain,
        getQuery: jest.fn(() => "(SELECT previous.totalPlaytimeSeconds)"),
        getRawMany: jest.fn().mockResolvedValue([
            {
                day: "2026-11-15",
                gameId: "3",
                platformId: "7",
                seconds: "120",
            },
        ]),
    });
    const service = new PlaytimeHistoryService(
        { manager: { createQueryBuilder: jest.fn(() => queryBuilder) } } as any,
        {} as any,
    );
    const start = new Date("2026-11-01T00:00:00.000Z");
    const end = new Date("2026-12-01T00:00:00.000Z");

    await expect(
        service.getDailyPlaytimeForPeriod("user", start, end),
    ).resolves.toEqual([
        { day: "2026-11-15", gameId: 3, platformId: 7, seconds: 120 },
    ]);
    expect(queryBuilder.groupBy).toHaveBeenCalledWith(
        "DATE_FORMAT(ph.createdAt, '%Y-%m-%d'), ph.gameId, ph.platformId, ph.source",
    );
    expect(queryBuilder.where).toHaveBeenCalledWith(
        "observation.createdAt > :startDate AND observation.createdAt <= :endDate",
        { startDate: start, endDate: end },
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        "observation.profileUserId = :userId",
        { userId: "user" },
    );
});

const playtimeQueryBuilder = (rows: unknown[] = []) => {
    const queryBuilder: any = {};
    const chain = jest.fn(() => queryBuilder);
    Object.assign(queryBuilder, {
        select: chain,
        addSelect: chain,
        groupBy: chain,
        addGroupBy: chain,
        where: chain,
        andWhere: chain,
        subQuery: chain,
        from: chain,
        useIndex: chain,
        orderBy: chain,
        addOrderBy: chain,
        limit: chain,
        getQuery: jest.fn(() => "(SELECT previous.totalPlaytimeSeconds)"),
        getRawMany: jest.fn().mockResolvedValue(rows),
    });
    return queryBuilder;
};

test("guild mode sums only observations with a prior baseline", async () => {
    const queryBuilder = playtimeQueryBuilder();
    const createQueryBuilder = jest.fn(() => queryBuilder);
    const query = jest.fn();
    const service = new PlaytimeHistoryService(
        { createQueryBuilder, query, manager: { createQueryBuilder } } as any,
        {} as any,
    );

    await service.getTotalPlaytimeForPeriod(
        {
            userId: "user",
            startDate: new Date("2026-11-01T00:00:00Z"),
            endDate: new Date("2026-12-01T00:00:00Z"),
        },
        { excludeInitialObservations: true },
    );

    // No first-observation estimate query: an initial lifetime import contributes zero.
    expect(createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();
    expect(queryBuilder.where).toHaveBeenCalledWith(
        expect.stringContaining("IS NOT NULL"),
    );
});

test("São Paulo day mode groups deltas by the fixed UTC-3 date", async () => {
    const queryBuilder = playtimeQueryBuilder();
    const service = new PlaytimeHistoryService(
        { manager: { createQueryBuilder: jest.fn(() => queryBuilder) } } as any,
        {} as any,
    );

    await service.getDailyPlaytimeForPeriod(
        "user",
        new Date("2026-11-01T00:00:00Z"),
        new Date("2026-12-01T00:00:00Z"),
        { excludeInitialObservations: true, saoPauloDays: true },
    );

    expect(queryBuilder.select).toHaveBeenCalledWith(
        "DATE_FORMAT(CONVERT_TZ(ph.createdAt, '+00:00', '-03:00'), '%Y-%m-%d')",
        "day",
    );
    expect(queryBuilder.groupBy).toHaveBeenCalledWith(
        expect.stringContaining("CONVERT_TZ(ph.createdAt, '+00:00', '-03:00')"),
    );
    expect(queryBuilder.where).toHaveBeenCalledWith(
        expect.stringContaining("IS NOT NULL"),
    );
});
