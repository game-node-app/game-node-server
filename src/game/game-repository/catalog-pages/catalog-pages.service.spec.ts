import { Game } from "../entities/game.entity";
import { CatalogPageCompanyRole } from "./catalog-pages.constants";
import { GameCatalogPagesService } from "./catalog-pages.service";

type CacheStub = { get: jest.Mock; set: jest.Mock };

function createService(cache: CacheStub) {
    const games = [{ id: 1, name: "Game 1" }] as Game[];
    const query: Record<string, jest.Mock> = {};
    for (const method of ["select", "leftJoin", "addSelect", "where"]) {
        query[method] = jest.fn(() => query);
    }
    query.getMany = jest.fn(async () => games);
    const dataSource = {
        query: jest
            .fn()
            .mockResolvedValueOnce([{ id: 1 }])
            .mockResolvedValueOnce([{ total: 1 }]),
    };
    const service = new GameCatalogPagesService(
        dataSource as never,
        { createQueryBuilder: jest.fn(() => query) } as never,
        cache as never,
    );
    return { service, games };
}

describe("GameCatalogPagesService fail-open cache", () => {
    it("returns the database page when the cache read fails", async () => {
        const { service, games } = createService({
            get: jest.fn(async () => {
                throw new Error("cache down");
            }),
            set: jest.fn(async () => undefined),
        });

        await expect(
            service.findCompanyGames(70, CatalogPageCompanyRole.Any),
        ).resolves.toEqual([games, 1]);
    });

    it("returns the database page when the cache write fails", async () => {
        const { service, games } = createService({
            get: jest.fn(async () => null),
            set: jest.fn(async () => {
                throw new Error("cache down");
            }),
        });

        await expect(service.findFranchiseGames(5)).resolves.toEqual([
            games,
            1,
        ]);
    });
});
