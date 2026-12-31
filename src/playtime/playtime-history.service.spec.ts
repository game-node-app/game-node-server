import { setCacheManager } from "../utils/cacheable";
import { UserPlaytimeSource } from "./playtime.constants";
import {
    PlaytimeHistoryService,
    provenFirstObservationSeconds,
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
    const query = jest.fn().mockResolvedValue([{ total: "3" }]);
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

describe("proven time of a first observation", () => {
    const at = (date: string) => new Date(`${date}T00:00:00Z`);
    const seconds = (
        observation: Partial<
            Parameters<typeof provenFirstObservationSeconds>[0]
        >,
        start = "2026-01-01",
        end = "2027-01-01",
    ) =>
        provenFirstObservationSeconds(
            {
                gameId: 1,
                source: UserPlaytimeSource.PSN,
                platformId: 167,
                observedAt: at("2026-11-16"),
                recentPlaytimeSeconds: 0,
                totalPlaytimeSeconds: 720_000,
                firstPlayedDate: null,
                lastPlayedDate: null,
                ...observation,
            },
            at(start),
            at(end),
        );
    const steam = { source: UserPlaytimeSource.STEAM };

    it("counts everything or nothing", () => {
        const lastPlayedDate = at("2026-11-10");
        expect(
            seconds({ firstPlayedDate: at("2026-03-01"), lastPlayedDate }),
        ).toBe(720_000);
        // 200 h in 2024 and a minute in 2026 must not become hours of 2026.
        expect(
            seconds({ firstPlayedDate: at("2024-01-01"), lastPlayedDate }),
        ).toBe(0);
        expect(seconds({ lastPlayedDate })).toBe(0);
        expect(seconds({ totalPlaytimeSeconds: -5 })).toBe(0);
    });

    it("ends at the observation and keeps adjacent windows apart", () => {
        const dates = {
            firstPlayedDate: at("2026-11-10"),
            lastPlayedDate: at("2026-11-20"),
        };
        expect(seconds(dates, "2026-11-10", "2026-11-16")).toBe(720_000);
        expect(seconds(dates, "2026-11-10", "2026-11-15")).toBe(0);
        const instant = {
            firstPlayedDate: at("2026-11-10"),
            lastPlayedDate: at("2026-11-10"),
        };
        expect(seconds(instant, "2026-11-01", "2026-11-10")).toBe(720_000);
        expect(seconds(instant, "2026-11-10", "2026-11-20")).toBe(0);
    });

    it("needs both dates inside when they contradict each other", () => {
        expect(
            seconds({
                firstPlayedDate: at("2027-02-01"),
                lastPlayedDate: at("2026-11-10"),
            }),
        ).toBe(0);
    });

    it("counts Steam recent time only with its 14 days inside", () => {
        const recent = { ...steam, recentPlaytimeSeconds: 3_600 };
        expect(seconds(recent, "2026-11-02", "2026-11-16")).toBe(3_600);
        expect(seconds(recent, "2026-11-03", "2026-11-17")).toBe(0);
        expect(seconds({ ...recent, totalPlaytimeSeconds: 40 })).toBe(40);
        expect(seconds({ ...recent, recentPlaytimeSeconds: -50 })).toBe(0);
    });

    it("uses Steam dates that arrive later", () => {
        const dates = {
            ...steam,
            observedAt: at("2027-01-10"),
            seriesFirstPlayedDate: at("2026-03-01"),
            seriesLastPlayedDate: at("2026-06-01"),
        };
        expect(seconds(dates)).toBe(720_000);
        expect(
            seconds({ ...dates, seriesFirstPlayedDate: at("2025-03-01") }),
        ).toBe(0);
        // Recent time contradicts an older last played date.
        expect(seconds({ ...dates, recentPlaytimeSeconds: 60 })).toBe(0);
    });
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
        "DATE_FORMAT(ph.createdAt, '%Y-%m-%d'), ph.gameId, ph.platformId",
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
