import { DataSource } from "typeorm";
import { StatisticsRankingService } from "./statistics-ranking.service";
import { StatisticsSourceType } from "./statistics.constants";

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
