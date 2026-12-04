import { HttpException } from "@nestjs/common";
import { RecommendationService } from "./recommendation.service";
import { RecommendationCriteria } from "./dto/get-recommendations.dto";

describe("RecommendationService", () => {
    function makeService(similarGames: any[] = []) {
        const gameRepositoryService = {
            findAllByIds: jest
                .fn()
                .mockResolvedValue([{ id: 1, similarGames }]),
            findAllIdsWithFilters: jest.fn().mockResolvedValue([]),
            countGameRelationByIds: jest
                .fn()
                .mockResolvedValue(new Map<number, number>()),
        };
        const collectionsEntriesService = {
            findGameIdsForUser: jest.fn().mockResolvedValue([1]),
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
            collectionsEntriesService,
            gameFilterService,
        };
    }

    it("filters similar games using totalRatingCount with aggregatedRatingCount fallback", async () => {
        const { service, collectionsEntriesService } = makeService([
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
        expect(
            collectionsEntriesService.findGameIdsForUser,
        ).toHaveBeenCalledWith("user-1");

        const finished = await service.getRecommendations("user-1", {
            criteria: RecommendationCriteria.FINISHED,
            limit: 10,
        });
        expect(finished.gameIds.sort((a, b) => a - b)).toEqual([10, 11]);
        expect(
            collectionsEntriesService.findGameIdsForUser,
        ).toHaveBeenCalledWith("user-1", { finishedOnly: true });
    });

    it("returns an empty list when all library games are filtered out as mature", async () => {
        const { service, gameFilterService, gameRepositoryService } =
            makeService();
        gameFilterService.removeMature.mockResolvedValueOnce([]);

        await expect(
            service.getRecommendations("user-1", {
                criteria: RecommendationCriteria.PLAYED,
                limit: 10,
            }),
        ).resolves.toEqual({ gameIds: [] });
        expect(gameRepositoryService.findAllByIds).not.toHaveBeenCalled();
    });

    it("counts library themes and genres via join-table aggregation instead of loading full games", async () => {
        const { service, gameRepositoryService, collectionsEntriesService } =
            makeService();
        collectionsEntriesService.findGameIdsForUser.mockResolvedValue([
            1, 2, 3,
        ]);
        gameRepositoryService.countGameRelationByIds
            .mockResolvedValueOnce(new Map([[17, 2]]))
            .mockResolvedValueOnce(new Map([[12, 3]]));
        gameRepositoryService.findAllIdsWithFilters
            .mockResolvedValueOnce([{ id: 100 }])
            .mockResolvedValueOnce([{ id: 200 }]);

        const byTheme = await service.getRecommendations("user-1", {
            criteria: RecommendationCriteria.THEME,
            limit: 5,
        });
        expect(byTheme).toEqual({ gameIds: [100], criteriaId: 17 });
        expect(
            gameRepositoryService.countGameRelationByIds,
        ).toHaveBeenNthCalledWith(1, [1, 2, 3], "themes");

        const byGenre = await service.getRecommendations("user-1", {
            criteria: RecommendationCriteria.GENRE,
            limit: 5,
        });
        expect(byGenre).toEqual({ gameIds: [200], criteriaId: 12 });
        expect(
            gameRepositoryService.countGameRelationByIds,
        ).toHaveBeenNthCalledWith(2, [1, 2, 3], "genres");
        expect(gameRepositoryService.findAllByIds).not.toHaveBeenCalled();
    });

    it("throws 404 for theme/genre recommendations when the library is empty", async () => {
        const { service, collectionsEntriesService } = makeService();
        collectionsEntriesService.findGameIdsForUser.mockResolvedValue([]);

        await expect(
            service.getRecommendations("user-1", {
                criteria: RecommendationCriteria.GENRE,
                limit: 5,
            }),
        ).rejects.toThrow(HttpException);
    });
});
