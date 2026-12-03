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
