import { Game } from "../entities/game.entity";
import { CatalogPageCompanyRole } from "./catalog-pages.constants";
import { GameCatalogPagesService } from "./catalog-pages.service";

type CacheStub = { get: jest.Mock; set: jest.Mock };

function createQueryBuilderStub(result: unknown) {
    const qb: Record<string, jest.Mock> = {};
    for (const method of [
        "select",
        "leftJoin",
        "leftJoinAndSelect",
        "addSelect",
        "where",
        "orderBy",
        "limit",
    ]) {
        qb[method] = jest.fn(() => qb);
    }
    qb.getMany = jest.fn(async () => result);
    qb.getOne = jest.fn(async () => result);
    return qb;
}

function createService(
    cache: CacheStub,
    options?: {
        pageRows?: Array<{ id: number }>;
        countRows?: Array<{ total: number }>;
        games?: Game[];
        company?: unknown;
        subsidiaries?: unknown[];
        companyCountRows?: Array<{
            developedCount: number;
            publishedCount: number;
            eligibleCount: number;
        }>;
        franchiseRows?: Array<{
            id: number;
            name: string;
            slug: string;
            gameCount: number;
        }>;
    },
) {
    const games = options?.games ?? ([{ id: 1, name: "Game 1" }] as Game[]);
    const gameQb = createQueryBuilderStub(games);
    const companyQb = createQueryBuilderStub(options?.company ?? null);
    const subsidiariesQb = createQueryBuilderStub(options?.subsidiaries ?? []);
    const createCompanyQb = jest
        .fn()
        .mockReturnValueOnce(companyQb)
        .mockReturnValueOnce(subsidiariesQb);

    const dataSourceQuery = jest.fn();
    if (options?.company !== undefined) {
        dataSourceQuery.mockResolvedValueOnce(
            options.companyCountRows ?? [
                { developedCount: 0, publishedCount: 0, eligibleCount: 0 },
            ],
        );
        if (options.franchiseRows !== undefined) {
            dataSourceQuery.mockResolvedValueOnce(options.franchiseRows);
        }
    } else {
        dataSourceQuery.mockResolvedValueOnce(options?.pageRows ?? [{ id: 1 }]);
        if (options?.countRows !== undefined) {
            dataSourceQuery.mockResolvedValueOnce(options.countRows);
        }
    }

    const dataSource = {
        query: dataSourceQuery,
        getRepository: jest.fn(() => ({
            createQueryBuilder: createCompanyQb,
        })),
    };
    const service = new GameCatalogPagesService(
        dataSource as never,
        { createQueryBuilder: jest.fn(() => gameQb) } as never,
        cache as never,
    );
    return {
        service,
        games,
        dataSourceQuery,
        createCompanyQb,
        companyQb,
        subsidiariesQb,
    };
}

const noopCache = (): CacheStub => ({
    get: jest.fn(async () => null),
    set: jest.fn(async () => undefined),
});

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

describe("GameCatalogPagesService query elision", () => {
    it("skips COUNT(DISTINCT) when the first page has fewer rows than limit", async () => {
        const { service, games, dataSourceQuery } = createService(noopCache(), {
            pageRows: [{ id: 1 }],
        });

        await expect(
            service.findCompanyGames(70, CatalogPageCompanyRole.Any, 0, 20),
        ).resolves.toEqual([games, 1]);
        expect(dataSourceQuery).toHaveBeenCalledTimes(1);
    });

    it("skips COUNT(DISTINCT) on a non-empty partial tail page", async () => {
        const { service, games, dataSourceQuery } = createService(noopCache(), {
            pageRows: [{ id: 1 }],
        });

        await expect(
            service.findCompanyGames(70, CatalogPageCompanyRole.Any, 20, 20),
        ).resolves.toEqual([games, 21]);
        expect(dataSourceQuery).toHaveBeenCalledTimes(1);
    });

    it("runs COUNT(DISTINCT) when the page is full", async () => {
        const pageRows = [{ id: 1 }, { id: 2 }];
        const games = [
            { id: 1, name: "Game 1" },
            { id: 2, name: "Game 2" },
        ] as Game[];
        const { service, dataSourceQuery } = createService(noopCache(), {
            pageRows,
            countRows: [{ total: 42 }],
            games,
        });

        await expect(
            service.findCompanyGames(70, CatalogPageCompanyRole.Any, 0, 2),
        ).resolves.toEqual([games, 42]);
        expect(dataSourceQuery).toHaveBeenCalledTimes(2);
    });

    it("runs COUNT(DISTINCT) when a non-zero offset returns no rows", async () => {
        const { service, dataSourceQuery } = createService(noopCache(), {
            pageRows: [],
            countRows: [{ total: 12 }],
            games: [],
        });

        await expect(service.findFranchiseGames(5, 40, 20)).resolves.toEqual([
            [],
            12,
        ]);
        expect(dataSourceQuery).toHaveBeenCalledTimes(2);
    });

    it("skips the franchise query when a company has fewer than 2 eligible games", async () => {
        const { service, dataSourceQuery, createCompanyQb, subsidiariesQb } =
            createService(noopCache(), {
                company: {
                    id: 70,
                    name: "Indie Co",
                    slug: "indie-co",
                    logo: null,
                    parent: null,
                },
                subsidiaries: [],
                companyCountRows: [
                    { developedCount: 1, publishedCount: 1, eligibleCount: 1 },
                ],
            });

        const details = await service.findCompanyDetails(70);
        expect(details.developedCount).toBe(1);
        expect(details.publishedCount).toBe(1);
        expect(details.franchises).toEqual([]);
        expect(dataSourceQuery).toHaveBeenCalledTimes(1);
        expect(createCompanyQb).toHaveBeenCalledTimes(2);
        expect(subsidiariesQb.limit).toHaveBeenCalledWith(50);
    });

    it("queries franchises when a company has at least 2 eligible games", async () => {
        const { service, dataSourceQuery } = createService(noopCache(), {
            company: {
                id: 70,
                name: "Big Co",
                slug: "big-co",
                logo: null,
                parent: null,
            },
            subsidiaries: [],
            companyCountRows: [
                { developedCount: 2, publishedCount: 1, eligibleCount: 2 },
            ],
            franchiseRows: [
                { id: 5, name: "Mario", slug: "mario", gameCount: 2 },
            ],
        });

        const details = await service.findCompanyDetails(70);
        expect(details.franchises).toEqual([
            { id: 5, name: "Mario", slug: "mario", gameCount: 2 },
        ]);
        expect(dataSourceQuery).toHaveBeenCalledTimes(2);
    });
});
