import { BadRequestException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { StatisticsRankingService } from "./statistics-ranking.service";
import { StatisticsSourceType } from "./statistics.constants";
import { setCacheManager } from "../utils/cacheable";

const reviewFilter = "targetId IN (SELECT statisticsTargetId FROM review)";

describe("StatisticsRankingService score scope", () => {
    function refreshSql(
        sourceType: StatisticsSourceType.GAME | StatisticsSourceType.REVIEW,
        period: string,
    ) {
        const query = jest.fn().mockResolvedValue([]);
        const dataSource = {
            query,
            transaction: (
                _isolation: string,
                run: (tx: unknown) => Promise<void>,
            ) => run({ query }),
        } as unknown as DataSource;
        return (new StatisticsRankingService(dataSource) as any)
            .refreshKey(sourceType, "popular", period)
            .then(() => query.mock.calls[0][0] as string);
    }

    it.each(["all", "week"])(
        "limits every review score part to review targets (%s)",
        async (period) => {
            const sql = await refreshSql(StatisticsSourceType.REVIEW, period);
            const parts =
                sql.match(
                    /FROM (metric_total|metric_hour|statistics_event) WHERE/g,
                ) ?? [];
            expect(parts.length).toBeGreaterThan(0);
            expect(sql.split(reviewFilter).length - 1).toBe(parts.length);
        },
    );

    it("leaves game score parts unfiltered", async () => {
        expect(
            await refreshSql(StatisticsSourceType.GAME, "week"),
        ).not.toContain(reviewFilter);
    });
});

describe("StatisticsRankingService refresh writes", () => {
    it("writes the read rows in chunks with one computedAt, then drops older rows", async () => {
        const rows = Array.from({ length: 1001 }, (_, i) => ({
            targetId: i + 1,
            score: 1,
            position: i + 1,
        }));
        const txQuery = jest.fn().mockResolvedValue(undefined);
        const dataSource = {
            query: jest.fn().mockResolvedValue(rows),
            transaction: (
                _isolation: string,
                run: (tx: unknown) => Promise<void>,
            ) => run({ query: txQuery }),
        } as unknown as DataSource;
        await (new StatisticsRankingService(dataSource) as any).refreshKey(
            StatisticsSourceType.GAME,
            "popular",
            "week",
        );

        const [first, second, cleanup] = txQuery.mock.calls;
        expect(first[1][0]).toHaveLength(1000);
        expect(second[1][0]).toHaveLength(1);
        const asOf = first[1][0][0][5];
        expect(second[1][0][0]).toEqual([
            "game:popular:week",
            1001,
            1,
            1001,
            expect.anything(),
            asOf,
        ]);
        expect(cleanup).toEqual([
            "DELETE FROM ranking_score WHERE rankingKey = ? AND computedAt < ?",
            ["game:popular:week", asOf],
        ]);
    });

    it("refreshes only day and week keys when long periods are skipped", async () => {
        const service = new StatisticsRankingService({} as DataSource);
        const refreshKey = jest
            .spyOn(service as any, "refreshKey")
            .mockResolvedValue(undefined);
        await service.refreshCommonScores(false);
        expect(
            refreshKey.mock.calls.map((call) => call.join(":")).sort(),
        ).toEqual([
            "game:popular:day",
            "game:popular:week",
            "game:recent:week",
            "review:popular:day",
            "review:popular:week",
            "review:recent:week",
        ]);
    });
});

describe("StatisticsRankingService public ranking cache", () => {
    function fixture(spyOnReads = true) {
        const values = new Map<string, unknown>();
        const set = jest.fn(async (key: string, value: unknown) => {
            values.set(key, value);
        });
        setCacheManager({
            get: jest.fn(async (key: string) => values.get(key)),
            set,
        } as never);
        const dataSource = {
            transaction: (run: (manager: unknown) => Promise<unknown>) =>
                run({}),
        } as unknown as DataSource;
        const service = new StatisticsRankingService(dataSource);
        const readRankings = jest.fn().mockResolvedValue({ items: [] });
        if (spyOnReads)
            jest.spyOn(service as any, "readRankings").mockImplementation(
                readRankings,
            );
        return { service, readRankings, set };
    }

    afterEach(() => {
        setCacheManager(null as never);
    });

    it("shares one entry between equivalent public game ranking pages", async () => {
        const { service, readRankings } = fixture();

        const first = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular",
            period: "week",
            criteria: { genres: [2, 1], platforms: [7] },
        } as any);
        const second = await service.findRankings("another-actor", {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular",
            period: "week",
            criteria: { platforms: [7, 7], genres: [1, 2, 2] },
        } as any);

        expect(second).toEqual(first);
        expect(readRankings).toHaveBeenCalledTimes(1);
    });

    it("never shares review rankings, which can depend on the actor", async () => {
        const { service, readRankings } = fixture();
        const request = {
            sourceType: StatisticsSourceType.REVIEW,
            mode: "popular",
            period: "week",
            excludeOwn: true,
        };

        await service.findRankings("first-actor", request as any);
        await service.findRankings("second-actor", request as any);

        expect(readRankings).toHaveBeenCalledTimes(2);
    });

    it("still rejects invalid filters without caching the failure", async () => {
        const { service, set } = fixture(false);
        const request = {
            sourceType: StatisticsSourceType.GAME,
            gameId: 1,
        };

        await expect(
            service.findRankings(undefined, request as any),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
            service.findRankings(undefined, request as any),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(set).not.toHaveBeenCalled();
    });
});
