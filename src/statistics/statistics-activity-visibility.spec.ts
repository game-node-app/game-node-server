import { NotFoundException } from "@nestjs/common";
import { StatisticsService } from "./statistics.service";
import { StatisticsSourceType } from "./statistics.constants";

describe("StatisticsService activity visibility for obtained game achievements", () => {
    const activityId = "123e4567-e89b-12d3-a456-426614174000";

    it("rejects summary reads on obtained_game_achievement activities hidden from the viewer", async () => {
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                {
                    id: activityId,
                    postId: null,
                    reviewId: null,
                    collectionId: null,
                    collectionEntryId: null,
                    obtainedGameAchievementActivityId: 42,
                    statisticsTargetId: 99,
                },
            ])
            .mockResolvedValueOnce([]);

        const service = new StatisticsService(
            { manager: { query } } as any,
            {} as any,
        );

        await expect(
            service.findSummary(
                {
                    sourceType: StatisticsSourceType.ACTIVITY,
                    sourceId: activityId,
                },
                "stranger-1",
            ),
        ).rejects.toThrow(NotFoundException);

        expect(query).toHaveBeenNthCalledWith(
            2,
            expect.stringContaining(
                "FROM obtained_game_achievement_activity oga",
            ),
            [["42"], "stranger-1", "stranger-1"],
        );
    });
});
