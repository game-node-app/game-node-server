import { GameFilterService } from "./game-filter.service";
import { MATURE_THEME_ID } from "./game-filter.constants";

describe("GameFilterService.removeMature", () => {
    it("drops mature games via the join table and preserves input order", async () => {
        const gameRepositoryService = {
            findGameIdsWithTheme: jest.fn().mockResolvedValue([20, 40]),
            findAllByIds: jest.fn(),
        };
        const service = new GameFilterService(gameRepositoryService as any);

        await expect(
            service.removeMature([30, 20, 10, 40, 10]),
        ).resolves.toEqual([30, 10, 10]);
        expect(gameRepositoryService.findGameIdsWithTheme).toHaveBeenCalledWith(
            [30, 20, 10, 40, 10],
            MATURE_THEME_ID,
        );
        expect(gameRepositoryService.findAllByIds).not.toHaveBeenCalled();
    });

    it("returns an empty array without querying when given no game ids", async () => {
        const gameRepositoryService = {
            findGameIdsWithTheme: jest.fn(),
        };
        const service = new GameFilterService(gameRepositoryService as any);

        await expect(service.removeMature([])).resolves.toEqual([]);
        expect(
            gameRepositoryService.findGameIdsWithTheme,
        ).not.toHaveBeenCalled();
    });
});
