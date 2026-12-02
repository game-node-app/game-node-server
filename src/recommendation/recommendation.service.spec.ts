import { RecommendationService } from "./recommendation.service";
import { RecommendationCriteria } from "./dto/get-recommendations.dto";

describe("RecommendationService", () => {
    function makeService(similarGames: any[]) {
        const gameRepositoryService = {
            findAllByIds: jest.fn().mockResolvedValue([{ id: 1, similarGames }]),
            findAllIdsWithFilters: jest.fn().mockResolvedValue([]),
        };
        const collectionsEntriesService = {
            findAllByUserIdWithPermissions: jest.fn().mockResolvedValue([
                [{ gameId: 1, finishedAt: new Date("2025-01-01T00:00:00Z") }],
                1,
            ]),
        };
        const gameFilterService = {
            removeMature: jest.fn().mockResolvedValue([1]),
        };
        return {
            service: new RecommendationService(
                gameRepositoryService as any,
                collectionsEntriesService as any,
                gameFilterService as any,
            ),
            gameRepositoryService,
        };
    }

    it("filters similar games using totalRatingCount with aggregatedRatingCount fallback", async () => {
        const { service } = makeService([
            { id: 10, aggregatedRatingCount: 0, totalRatingCount: 40 },
            { id: 11, aggregatedRatingCount: 3, totalRatingCount: null },
            { id: 12, aggregatedRatingCount: 0, totalRatingCount: 0 },
            { id: 13, aggregatedRatingCount: null, totalRatingCount: null },
        ]);

        const played = await service.getRecommendations("user-1", {
            criteria: RecommendationCriteria.PLAYED,
            limit: 10,
        });
        expect(played.gameIds.sort((a, b) => a - b)).toEqual([10, 11]);

        const finished = await service.getRecommendations("user-1", {
            criteria: RecommendationCriteria.FINISHED,
            limit: 10,
        });
        expect(finished.gameIds.sort((a, b) => a - b)).toEqual([10, 11]);
    });
});
