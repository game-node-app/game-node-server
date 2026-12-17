import { BadRequestException, HttpException } from "@nestjs/common";
import { minutes } from "@nestjs/throttler";
import { EntityNotFoundError } from "typeorm";
import { GameRepositoryService } from "./game-repository.service";
import {
    FindGamesByCollectionTypeRequestDto,
    GameRepositoryCollectionType,
} from "./dto/game-repository-collection.dto";
import { Game } from "./entities/game.entity";
import { GameArtwork } from "./entities/game-artwork.entity";
import { GameGenre } from "./entities/game-genre.entity";
import { GameInvolvedCompany } from "./entities/game-involved-company.entity";
import { GameMode } from "./entities/game-mode.entity";
import { GamePlatform } from "./entities/game-platform.entity";
import { GamePlayerPerspective } from "./entities/game-player-perspective.entity";
import { GameScreenshot } from "./entities/game-screenshot.entity";
import { GameTheme } from "./entities/game-theme.entity";
import { MATURE_THEME_ID } from "../game-filter/game-filter.constants";
import { setCacheManager } from "../../utils/cacheable";

const game = (id: number, extra: Partial<Game> = {}) =>
    ({ id, name: `Game ${id}`, ...extra }) as Game;

type CacheStub = {
    get: jest.Mock;
    set: jest.Mock;
    mget: jest.Mock;
    mset: jest.Mock;
};

function cacheStub(): CacheStub {
    return {
        get: jest.fn(async () => null),
        set: jest.fn(async () => undefined),
        mget: jest.fn(async () => []),
        mset: jest.fn(async () => []),
    };
}

function createService(
    gameRepository: object,
    cache: object,
    dataSource: object = {},
) {
    return new GameRepositoryService(
        dataSource as never,
        {} as never,
        {} as never,
        gameRepository as never,
        cache as never,
    );
}

function fastGameRepoStub(
    rows: Game[] | (() => Promise<Game[]>),
    extra: Record<string, unknown> = {},
) {
    const getMany = jest.fn(
        typeof rows === "function" ? rows : async () => rows,
    );
    const qb: Record<string, jest.Mock> = {};
    for (const method of ["leftJoinAndSelect", "where"]) {
        qb[method] = jest.fn(() => qb);
    }
    qb.getMany = getMany;
    return {
        qb,
        getMany,
        repo: {
            createQueryBuilder: jest.fn(() => qb),
            find: jest.fn(async () => []),
            findOneOrFail: jest.fn(),
            ...extra,
        },
    };
}

function fixture(rawRows: unknown[]) {
    const getRawMany = jest.fn(async () => rawRows);
    const queryBuilder: any = {
        innerJoin: jest.fn(() => queryBuilder),
        select: jest.fn(() => queryBuilder),
        addSelect: jest.fn(() => queryBuilder),
        where: jest.fn(() => queryBuilder),
        getRawMany,
    };

    const service = createService(
        { createQueryBuilder: jest.fn(() => queryBuilder) },
        {},
    );

    return { service, queryBuilder };
}

function collectionFixture(result: [Game[], number] = [[], 0]) {
    const query: Record<string, jest.Mock> = {};
    for (const method of [
        "select",
        "where",
        "andWhere",
        "leftJoin",
        "addSelect",
        "leftJoinAndSelect",
        "orderBy",
        "addOrderBy",
        "offset",
        "limit",
        "whereInIds",
    ]) {
        query[method] = jest.fn(() => query);
    }
    // One mock serves both builders: the id page + count, then the hydrated page.
    query.getManyAndCount = jest.fn(async () => result);
    query.getMany = jest.fn(async () => result[0]);

    const gameRepository = { createQueryBuilder: jest.fn(() => query) };
    const cache = cacheStub();
    const service = createService(gameRepository, cache);

    return { service, query, cache, gameRepository };
}

function collectionDto(
    overrides: Partial<FindGamesByCollectionTypeRequestDto> = {},
): FindGamesByCollectionTypeRequestDto {
    return {
        collectionType: GameRepositoryCollectionType.UPCOMING,
        ...overrides,
    };
}

const findBound = (query: Record<string, jest.Mock>, operator: string) => {
    const call = query.andWhere.mock.calls.find(([sql]) =>
        sql.includes(operator),
    );
    return call?.[1];
};

describe("GameRepositoryService.findGameGenresByIds", () => {
    it("selects only the game and genre fields through the genres relation", async () => {
        const { service, queryBuilder } = fixture([
            { gameId: "1", genreId: "10", genreName: "RPG" },
        ]);

        const rows = await service.findGameGenresByIds([1, 2]);

        expect(queryBuilder.innerJoin).toHaveBeenCalledWith(
            "game.genres",
            "genre",
        );
        expect(queryBuilder.select).toHaveBeenCalledWith("game.id", "gameId");
        expect(queryBuilder.addSelect).toHaveBeenCalledTimes(2);
        expect(queryBuilder.addSelect).toHaveBeenCalledWith(
            "genre.id",
            "genreId",
        );
        expect(queryBuilder.addSelect).toHaveBeenCalledWith(
            "genre.name",
            "genreName",
        );
        expect(queryBuilder.where).toHaveBeenCalledWith(
            "game.id IN (:...gameIds)",
            { gameIds: [1, 2] },
        );
        // MySQL returns bigint columns as strings.
        expect(rows).toEqual([{ gameId: 1, genreId: 10, genreName: "RPG" }]);
    });
});

describe("GameRepositoryService.findGamesByCollectionType", () => {
    it("rejects malformed dates without reading the cache or the database", async () => {
        const { service, query, cache, gameRepository } = collectionFixture();

        await expect(
            service.findGamesByCollectionType(
                collectionDto({ from: "not-a-date" }),
            ),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
            service.findGamesByCollectionType(
                collectionDto({ to: "2025-02-30-nope" }),
            ),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(cache.get).not.toHaveBeenCalled();
        expect(gameRepository.createQueryBuilder).not.toHaveBeenCalled();
        expect(query.getManyAndCount).not.toHaveBeenCalled();
    });

    it("rejects inverted bounds without querying", async () => {
        const { service, gameRepository } = collectionFixture();

        await expect(
            service.findGamesByCollectionType(
                collectionDto({ from: "2025-02-01", to: "2025-01-01" }),
            ),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(gameRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("defaults upcoming to the start of today (UTC) without an upper bound", async () => {
        const { service, query } = collectionFixture();

        await service.findGamesByCollectionType(collectionDto());

        const { from } = findBound(query, ">= :from") as { from: Date };
        const expected = new Date();
        expected.setUTCHours(0, 0, 0, 0);
        expect(from.getTime()).toBe(expected.getTime());
        expect(findBound(query, "<= :to")).toBeUndefined();
        expect(query.orderBy).toHaveBeenCalledWith(
            "game.firstReleaseDate",
            "ASC",
        );
        expect(query.addOrderBy.mock.calls).toEqual([
            [
                "COALESCE(game.totalRatingCount, game.aggregatedRatingCount, 0)",
                "DESC",
            ],
            ["game.id", "ASC"],
        ]);
    });

    it("applies provided bounds inclusively", async () => {
        const { service, query } = collectionFixture();

        await service.findGamesByCollectionType(
            collectionDto({ from: "2025-05-01", to: "2025-05-30" }),
        );

        expect(findBound(query, ">= :from")?.from).toEqual(
            new Date("2025-05-01"),
        );
        expect(findBound(query, "<= :to")?.to).toEqual(new Date("2025-05-30"));
    });

    it("defaults recently released to the trailing 30 days through today (UTC)", async () => {
        const { service, query } = collectionFixture();
        const before = Date.now();

        await service.findGamesByCollectionType(
            collectionDto({
                collectionType: GameRepositoryCollectionType.RECENTLY_RELEASED,
            }),
        );

        const after = Date.now();
        const from = findBound(query, ">= :from")!.from as Date;
        const to = findBound(query, "<= :to")!.to as Date;
        const thirtyDays = 30 * 24 * 60 * 60 * 1000;
        expect(from.getTime()).toBeGreaterThanOrEqual(before - thirtyDays);
        expect(from.getTime()).toBeLessThanOrEqual(after - thirtyDays);
        expect(to.getUTCHours()).toBe(23);
        expect(to.getUTCMinutes()).toBe(59);
        expect(to.getUTCSeconds()).toBe(59);
    });

    it("allows bounds to override both recently released defaults", async () => {
        const { service, query } = collectionFixture();

        await service.findGamesByCollectionType(
            collectionDto({
                collectionType: GameRepositoryCollectionType.RECENTLY_RELEASED,
                from: "2025-03-01",
                to: "2025-03-31",
            }),
        );

        expect(findBound(query, ">= :from")?.from).toEqual(
            new Date("2025-03-01"),
        );
        expect(findBound(query, "<= :to")?.to).toEqual(new Date("2025-03-31"));
    });

    it("excludes mature games with NOT EXISTS and keeps unthemed games eligible", async () => {
        const { service, query } = collectionFixture();

        await service.findGamesByCollectionType(collectionDto());

        expect(query.where).toHaveBeenCalledWith(
            "NOT EXISTS (SELECT 1 FROM game_themes_game_theme mature WHERE mature.gameId = game.id AND mature.gameThemeId = :matureThemeId)",
            { matureThemeId: MATURE_THEME_ID },
        );
        // A join-based theme filter would drop games without themes.
        expect(query.where.mock.calls[0][0]).not.toContain(
            "JOIN game_themes_game_theme",
        );
    });

    it("projects only the lean game fields", async () => {
        const { service, query } = collectionFixture();

        await service.findGamesByCollectionType(collectionDto());

        expect(query.select).toHaveBeenCalledWith([
            "game.id",
            "game.name",
            "game.slug",
            "game.category",
            "game.status",
            "game.firstReleaseDate",
            "game.summary",
        ]);
    });

    it("projects slim cover and platform relations when requested", async () => {
        const { service, query } = collectionFixture();

        await service.findGamesByCollectionType(
            collectionDto({ relations: { cover: true, platforms: true } }),
        );

        expect(query.leftJoin).toHaveBeenCalledWith("game.cover", "cover");
        expect(query.addSelect).toHaveBeenCalledWith([
            "cover.id",
            "cover.imageId",
            "cover.url",
            "cover.width",
            "cover.height",
            "cover.gameId",
        ]);
        expect(query.leftJoin).toHaveBeenCalledWith(
            "game.platforms",
            "platforms",
        );
        expect(query.addSelect).toHaveBeenCalledWith([
            "platforms.id",
            "platforms.name",
            "platforms.abbreviation",
        ]);
    });

    it("joins other requested relations normally", async () => {
        const { service, query } = collectionFixture();

        await service.findGamesByCollectionType(
            collectionDto({ relations: { genres: true } }),
        );

        expect(query.leftJoinAndSelect).toHaveBeenCalledWith(
            "game.genres",
            "genres",
        );
    });

    it("serves repeated identical queries from cache", async () => {
        const { service, cache, gameRepository } = collectionFixture();
        const cached: [Game[], number] = [[game(1)], 1];
        cache.get.mockResolvedValueOnce(cached);

        const result = await service.findGamesByCollectionType(
            collectionDto({ offset: 0, limit: 20 }),
        );

        expect(result).toBe(cached);
        expect(gameRepository.createQueryBuilder).not.toHaveBeenCalled();
        expect(cache.get).toHaveBeenCalledWith(
            expect.stringContaining("game-repo:collection:v1:upcoming"),
        );
    });

    it("includes the UTC day bucket when bounds are omitted", async () => {
        const { service, cache } = collectionFixture();

        await service.findGamesByCollectionType(collectionDto());

        expect(cache.get.mock.calls[0][0]).toContain(
            new Date().toISOString().slice(0, 10),
        );
    });

    it("caches the normalized query for 15 minutes", async () => {
        const { service, cache, query } = collectionFixture([[game(1)], 1]);

        await service.findGamesByCollectionType(
            collectionDto({
                collectionType: GameRepositoryCollectionType.RECENTLY_RELEASED,
                from: "2025-03-01",
                to: "2025-03-31",
                offset: 10,
                limit: 5,
            }),
        );

        expect(query.offset).toHaveBeenCalledWith(10);
        expect(query.limit).toHaveBeenCalledWith(5);
        expect(cache.set).toHaveBeenCalledWith(
            expect.stringContaining(
                "game-repo:collection:v1:recently_released:2025-03-01:2025-03-31:fixed:10:5",
            ),
            [[game(1)], 1],
            minutes(15),
        );
    });

    it("pages and counts without joins, then hydrates the page in page order", async () => {
        const { service, query } = collectionFixture([
            [game(2), game(1), game(3)],
            7,
        ]);
        query.getMany.mockResolvedValueOnce([game(1), game(2)]);

        const [items, count] = await service.findGamesByCollectionType(
            collectionDto({ relations: { cover: true, platforms: true } }),
        );

        expect(query.leftJoin.mock.invocationCallOrder[0]).toBeGreaterThan(
            query.getManyAndCount.mock.invocationCallOrder[0],
        );
        expect(query.whereInIds).toHaveBeenCalledWith([2, 1, 3]);
        // Game 3 vanished between the two reads, so it is dropped.
        expect(items.map((item) => item.id)).toEqual([2, 1]);
        expect(count).toBe(7);
    });

    it("falls back to the database when the cache read fails", async () => {
        const { service, cache, query } = collectionFixture([[game(1)], 1]);
        cache.get.mockRejectedValueOnce(new Error("redis down"));

        const result = await service.findGamesByCollectionType(collectionDto());

        expect(result).toEqual([[game(1)], 1]);
        expect(query.getManyAndCount).toHaveBeenCalledTimes(1);
    });

    it("ignores cache write failures", async () => {
        const { service, cache } = collectionFixture([[game(1)], 1]);
        cache.set.mockRejectedValueOnce(new Error("redis down"));

        await expect(
            service.findGamesByCollectionType(collectionDto()),
        ).resolves.toEqual([[game(1)], 1]);
    });
});

describe("GameRepositoryService.findAllByIds", () => {
    it("rejects an empty gameIds list without reading the cache", async () => {
        const cache = cacheStub();
        const { repo } = fastGameRepoStub([]);
        const service = createService(repo, cache);

        await expect(
            service.findAllByIds({ gameIds: [] }),
        ).rejects.toMatchObject({ status: 400 });
        expect(cache.mget).not.toHaveBeenCalled();
    });

    it("queries only missed ids and preserves the requested order", async () => {
        const cache = cacheStub();
        const { repo, qb } = fastGameRepoStub([game(3)]);
        cache.mget.mockResolvedValueOnce([game(1), null]);
        const service = createService(repo, cache);

        const result = await service.findAllByIds({
            gameIds: [1, 2, 3],
            relations: { cover: true },
        });

        expect(cache.mget).toHaveBeenCalledWith([
            'game-repo:v1:1:{"cover":true}',
            'game-repo:v1:2:{"cover":true}',
            'game-repo:v1:3:{"cover":true}',
        ]);
        expect(qb.leftJoinAndSelect).toHaveBeenCalledWith(
            "game.cover",
            "cover",
        );
        expect(qb.where).toHaveBeenCalledWith("game.id IN (:...ids)", {
            ids: [2, 3],
        });
        expect(result.map((item) => item.id)).toEqual([1, 3]);
        expect(cache.mset).toHaveBeenCalledWith([
            expect.objectContaining({ key: 'game-repo:v1:3:{"cover":true}' }),
        ]);
    });

    it("throws 404 when neither cache nor database has a requested game", async () => {
        const cache = cacheStub();
        cache.mget.mockResolvedValueOnce([null]);
        const { repo } = fastGameRepoStub([]);
        const service = createService(repo, cache);

        await expect(
            service.findAllByIds({ gameIds: [9] }),
        ).rejects.toMatchObject({ status: 404 });
    });

    it("treats cache read failures as misses", async () => {
        const cache = cacheStub();
        cache.mget.mockRejectedValueOnce(new Error("redis down"));
        const { repo, getMany } = fastGameRepoStub([game(4)]);
        const service = createService(repo, cache);

        const result = await service.findAllByIds({ gameIds: [4] });

        expect(result.map((item) => item.id)).toEqual([4]);
        expect(getMany).toHaveBeenCalledTimes(1);
    });

    it("shares cache keys for equivalent relation objects in any key order", async () => {
        const cache = cacheStub();
        cache.mget.mockResolvedValue([]);
        const { repo } = fastGameRepoStub([game(1)]);
        const dataSource = {
            query: jest.fn(async () => []),
            getRepository: jest.fn(() => ({ find: jest.fn(async () => []) })),
        };
        const service = createService(repo, cache, dataSource);

        await service.findAllByIds({
            gameIds: [1],
            relations: { cover: true, platforms: true },
        });
        await service.findAllByIds({
            gameIds: [1],
            relations: { platforms: true, cover: true },
        });

        expect(cache.mget.mock.calls[0][0]).toEqual(
            cache.mget.mock.calls[1][0],
        );
    });
});

describe("GameRepositoryService fast relation loader", () => {
    function fastRelationFixture(options: {
        games: Game[];
        staticEdges?: Array<{
            relation: string;
            gameId: number | string;
            targetId: number | string;
        }>;
        staticTables?: Map<unknown, Array<{ id: number; name: string }>>;
        screenshots?: { entities: GameScreenshot[]; raw?: any[] };
        artworks?: { entities: GameArtwork[]; raw?: any[] };
        involvedCompanies?: { entities: GameInvolvedCompany[]; raw?: any[] };
        entityPrefix?: string;
    }) {
        const cache = cacheStub();
        const { repo, qb } = fastGameRepoStub(options.games);
        const query = jest.fn(
            async (_sql: string, _params?: unknown[]) =>
                options.staticEdges ?? [],
        );
        const staticFindCalls = new Map<unknown, jest.Mock>();

        const makeRelationQb = (bundle?: { entities: any[]; raw?: any[] }) => {
            const rqb: Record<string, jest.Mock> = {};
            for (const method of [
                "where",
                "addSelect",
                "innerJoin",
                "leftJoinAndSelect",
            ]) {
                rqb[method] = jest.fn(() => rqb);
            }
            rqb.getMany = jest.fn(async () => bundle?.entities ?? []);
            rqb.getRawAndEntities = jest.fn(async () => ({
                entities: bundle?.entities ?? [],
                raw: bundle?.raw ?? [],
            }));
            return rqb;
        };

        const screenshotQb = makeRelationQb(options.screenshots);
        const artworkQb = makeRelationQb(options.artworks);
        const involvedQb = makeRelationQb(options.involvedCompanies);

        const getRepository = jest.fn((entity: unknown) => {
            if (entity === GameScreenshot)
                return { createQueryBuilder: jest.fn(() => screenshotQb) };
            if (entity === GameArtwork)
                return { createQueryBuilder: jest.fn(() => artworkQb) };
            if (entity === GameInvolvedCompany)
                return { createQueryBuilder: jest.fn(() => involvedQb) };
            let find = staticFindCalls.get(entity);
            if (!find) {
                find = jest.fn(
                    async () => options.staticTables?.get(entity) ?? [],
                );
                staticFindCalls.set(entity, find);
            }
            return { find };
        });

        const dataSource = {
            options: options.entityPrefix
                ? { entityPrefix: options.entityPrefix }
                : {},
            query,
            getRepository,
        };

        const service = createService(repo, cache, dataSource);
        return {
            service,
            repo,
            qb,
            query,
            getRepository,
            staticFindCalls,
            screenshotQb,
            artworkQb,
            involvedQb,
        };
    }

    it("hydrates the full game-detail relation set in 5 queries and reuses cached static lookup maps", async () => {
        const genre = { id: 12, name: "RPG" };
        const mode = { id: 1, name: "Single player" };
        const theme = { id: 17, name: "Fantasy" };
        const platform = { id: 6, name: "PC" };
        const screenshot = { id: 101, imageId: "sc1" } as GameScreenshot;
        const artwork = { id: 201, imageId: "aw1" } as GameArtwork;
        const involved = {
            id: 301,
            companyId: 70,
            developer: true,
            company: { id: 70, name: "Nintendo" },
        } as unknown as GameInvolvedCompany;

        const fx = fastRelationFixture({
            games: [game(1942, { cover: { id: 55 } as never })],
            staticEdges: [
                { relation: "genres", gameId: "1942", targetId: "12" },
                { relation: "gameModes", gameId: "1942", targetId: "1" },
                { relation: "themes", gameId: "1942", targetId: "17" },
                { relation: "platforms", gameId: "1942", targetId: "6" },
            ],
            staticTables: new Map<unknown, Array<{ id: number; name: string }>>(
                [
                    [GameGenre, [genre]],
                    [GameMode, [mode]],
                    [GameTheme, [theme]],
                    [GamePlatform, [platform]],
                ],
            ),
            screenshots: { entities: [screenshot] },
            artworks: { entities: [artwork] },
            involvedCompanies: { entities: [involved] },
            entityPrefix: "gi_",
        });

        const relations = {
            artworks: true,
            cover: true,
            gameModes: true,
            genres: true,
            involvedCompanies: { company: true },
            platforms: true,
            screenshots: true,
            themes: true,
        };

        const first = await fx.service.findOneByIdOrFail(1942, { relations });

        expect(fx.repo.findOneOrFail).not.toHaveBeenCalled();
        expect(fx.qb.leftJoinAndSelect).toHaveBeenCalledWith(
            "game.cover",
            "cover",
        );
        expect(fx.qb.where).toHaveBeenCalledWith("game.id = :id", { id: 1942 });
        expect(fx.query).toHaveBeenCalledTimes(1);
        expect(fx.query.mock.calls[0][0]).toContain(
            "gi_game_genres_game_genre",
        );
        expect(fx.query.mock.calls[0][0]).toContain("UNION ALL");
        expect(fx.involvedQb.innerJoin).toHaveBeenCalledWith(
            "gi_game_involved_companies_game_involved_company",
            "map",
            "map.gameInvolvedCompanyId = ic.id",
        );
        expect(fx.involvedQb.leftJoinAndSelect).toHaveBeenCalledWith(
            "ic.company",
            "company",
        );
        expect(first.genres).toEqual([genre]);
        expect(first.gameModes).toEqual([mode]);
        expect(first.themes).toEqual([theme]);
        expect(first.platforms).toEqual([platform]);
        expect(first.screenshots).toEqual([screenshot]);
        expect(first.artworks).toEqual([artwork]);
        expect(first.involvedCompanies).toEqual([involved]);

        // Second miss reuses the in-memory lookup tables without re-querying them.
        await fx.service.findOneByIdOrFail(1942, { relations });
        expect(fx.staticFindCalls.get(GameGenre)).toHaveBeenCalledTimes(1);
        expect(fx.staticFindCalls.get(GamePlatform)).toHaveBeenCalledTimes(1);
    });

    it("refreshes a cached static lookup table once when an edge references a new id", async () => {
        const genres = [{ id: 12, name: "RPG" }];
        const fx = fastRelationFixture({
            games: [game(1)],
            staticEdges: [{ relation: "genres", gameId: 1, targetId: 12 }],
            staticTables: new Map<unknown, Array<{ id: number; name: string }>>(
                [[GameGenre, genres]],
            ),
        });

        await fx.service.findOneByIdOrFail(1, { relations: { genres: true } });

        // Simulate IGDB sync adding a new genre after the in-memory map was cached.
        genres.push({ id: 99, name: "Roguelike" });
        fx.query.mockResolvedValueOnce([
            { relation: "genres", gameId: 1, targetId: 99 },
        ]);
        const updated = await fx.service.findOneByIdOrFail(1, {
            relations: { genres: true },
        });

        expect(fx.staticFindCalls.get(GameGenre)).toHaveBeenCalledTimes(2);
        expect(updated.genres).toEqual([{ id: 99, name: "Roguelike" }]);
    });

    it("groups multi-game relations accurately in findAllByIds including shared involvedCompanies", async () => {
        const sharedIc = { id: 500, companyId: 70 } as GameInvolvedCompany;
        const sc1 = { id: 10 } as GameScreenshot;
        const fx = fastRelationFixture({
            games: [game(1), game(2)],
            staticEdges: [{ relation: "genres", gameId: 2, targetId: 12 }],
            staticTables: new Map<unknown, Array<{ id: number; name: string }>>(
                [[GameGenre, [{ id: 12, name: "RPG" }]]],
            ),
            screenshots: {
                entities: [sc1],
                raw: [{ img_gameId: "1" }],
            },
            involvedCompanies: {
                entities: [sharedIc],
                raw: [
                    { ic_id: "500", map_gameId: "1" },
                    { ic_id: "500", map_gameId: "2" },
                ],
            },
        });

        const result = await fx.service.findAllByIds({
            gameIds: [1, 2],
            relations: {
                genres: true,
                screenshots: true,
                involvedCompanies: true,
            },
        });

        expect(result[0].genres).toEqual([]);
        expect(result[0].screenshots).toEqual([sc1]);
        expect(result[0].involvedCompanies).toEqual([sharedIc]);
        expect(result[1].genres).toEqual([{ id: 12, name: "RPG" }]);
        expect(result[1].screenshots).toEqual([]);
        expect(result[1].involvedCompanies).toEqual([sharedIc]);
    });

    it("throws EntityNotFoundError from findOneByIdOrFail when no game matches", async () => {
        const fx = fastRelationFixture({ games: [] });

        await expect(
            fx.service.findOneByIdOrFail(999_999, {
                relations: { cover: true },
            }),
        ).rejects.toBeInstanceOf(EntityNotFoundError);
    });

    it("falls back to TypeORM findOneOrFail and find for relations outside the fast path", async () => {
        const cache = cacheStub();
        const findOneOrFail = jest.fn(async () => game(7));
        const find = jest.fn(async () => [game(7)]);
        const { repo } = fastGameRepoStub([], { findOneOrFail, find });
        const service = createService(repo, cache);

        await service.findOneByIdOrFail(7, { relations: { videos: true } });
        await service.findOneByIdOrFail(7, {
            relations: { involvedCompanies: { company: { logo: true } } },
        });
        await service.findAllByIds({
            gameIds: [7],
            relations: { dlcs: true },
        });

        expect(repo.createQueryBuilder).not.toHaveBeenCalled();
        expect(findOneOrFail).toHaveBeenCalledTimes(2);
        expect(find).toHaveBeenCalledTimes(1);
    });
});

describe("GameRepositoryService per-game cache", () => {
    function memoryCache() {
        const store = new Map<string, unknown>();
        return {
            store,
            get: jest.fn(async (key: string) => store.get(key) ?? null),
            set: jest.fn(async (key: string, value: unknown) => {
                store.set(key, value);
                return value;
            }),
            mget: jest.fn(async (keys: string[]) =>
                keys.map((key) => store.get(key) ?? null),
            ),
            mset: jest.fn(
                async (entries: Array<{ key: string; value: unknown }>) => {
                    for (const entry of entries) {
                        store.set(entry.key, entry.value);
                    }
                    return entries;
                },
            ),
        };
    }

    it("warms batch reads from a single lookup with the same key", async () => {
        const cache = memoryCache();
        const repoGame = game(7, { cover: { id: 1 } as never });
        const { repo, getMany } = fastGameRepoStub([repoGame]);
        const service = createService(repo, cache);

        await service.findOneByIdOrFail(7, { relations: { cover: true } });
        const batch = await service.findAllByIds({
            gameIds: [7],
            relations: { cover: true },
        });

        expect(cache.mset).toHaveBeenCalledWith([
            expect.objectContaining({
                key: 'game-repo:v1:7:{"cover":true}',
                value: expect.objectContaining({ id: 7 }),
                ttl: minutes(5),
            }),
        ]);
        expect(getMany).toHaveBeenCalledTimes(1);
        expect(batch.map((item) => item.id)).toEqual([7]);
    });

    it("warms single lookups from a batch read", async () => {
        const cache = memoryCache();
        const { repo, getMany } = fastGameRepoStub([game(8)]);
        const service = createService(repo, cache);

        await service.findAllByIds({ gameIds: [8] });
        const single = await service.findOneByIdOrFail(8);

        expect(getMany).toHaveBeenCalledTimes(1);
        expect(single.id).toBe(8);
    });

    it("does not let callers mutate the shared cached game", async () => {
        const cache = memoryCache();
        const repoGame = game(5, { cover: { id: 1 } as never });
        const { repo } = fastGameRepoStub([repoGame]);
        const service = createService(repo, cache);

        const first = await service.findOneByIdOrFail(5, {
            relations: { cover: true },
        });
        first.cover = { id: 2 } as never;

        const second = await service.findOneByIdOrFail(5, {
            relations: { cover: true },
        });
        expect(second.cover).toEqual({ id: 1 });
    });

    it("caches single lookups for 5 minutes", async () => {
        const cache = cacheStub();
        const { repo } = fastGameRepoStub([game(3)]);
        const service = createService(repo, cache);

        await service.findOneByIdOrFail(3);

        expect(cache.mset).toHaveBeenCalledWith([
            expect.objectContaining({
                key: "game-repo:v1:3:{}",
                value: expect.objectContaining({ id: 3 }),
                ttl: minutes(5),
            }),
        ]);
    });
});

describe("GameRepositoryService.findRelatedGames", () => {
    function relatedFixture(
        edges: Array<{ relation: string; relatedGameId: string | number }>,
        games: Game[] = [],
        franchise: {
            id: string | number;
            name: string | null;
            slug: string | null;
        } | null = null,
        franchiseGameIds: Array<string | number> = [],
    ) {
        const query: Record<string, jest.Mock> = {};
        for (const method of ["select", "leftJoin", "addSelect", "where"]) {
            query[method] = jest.fn(() => query);
        }
        query.getMany = jest.fn(async () => games);

        const dataSource = {
            query: jest.fn(async (...[sql]: [string, unknown[]]) => {
                if (sql.includes("INNER JOIN game_franchise")) {
                    return franchise ? [franchise] : [];
                }
                if (sql.includes("IDX_game_id_category_release")) {
                    return franchiseGameIds.map((gameId) => ({ gameId }));
                }
                return edges;
            }),
        };
        const gameRepository = { createQueryBuilder: jest.fn(() => query) };
        const cache = cacheStub();
        const service = new GameRepositoryService(
            dataSource as never,
            {} as never,
            {} as never,
            gameRepository as never,
            cache as never,
        );

        return { service, dataSource, query, gameRepository, cache };
    }

    it("skips the game lookup when no relation edges exist and caches empty buckets", async () => {
        const { service, dataSource, gameRepository, cache } = relatedFixture(
            [],
        );

        const result = await service.findRelatedGames(7035);

        expect(dataSource.query).toHaveBeenCalledTimes(2);
        expect(dataSource.query.mock.calls[0][1]).toEqual(Array(11).fill(7035));
        expect(gameRepository.createQueryBuilder).not.toHaveBeenCalled();
        expect(result.expandedGames).toEqual([]);
        expect(result.expandedGameOf).toEqual([]);
        expect(result.franchise).toBeNull();
        expect(result.franchiseGames).toEqual([]);
        expect(cache.set).toHaveBeenCalledWith(
            "game-repo:related:v2:7035",
            result,
            minutes(5),
        );
    });

    it("adds the first franchise and up to 12 of its other games using the covering index and one batch game+cover lookup", async () => {
        const main = game(100, {
            category: 0,
            firstReleaseDate: new Date("2001-01-01"),
        });
        const remaster = game(101, {
            category: 9,
            firstReleaseDate: new Date("2021-01-01"),
        });
        const { service, dataSource, query } = relatedFixture(
            [],
            [remaster, main],
            { id: "77", name: "Franchise", slug: "franchise" },
            ["100", "101"],
        );

        const result = await service.findRelatedGames(7035);

        expect(result.franchise).toEqual({
            id: 77,
            name: "Franchise",
            slug: "franchise",
        });
        // Preserves the SQL top-12 order even if the batch PK lookup returns rows out of order.
        expect(result.franchiseGames).toEqual([main, remaster]);
        expect(dataSource.query.mock.calls[1][0]).toContain(
            "FROM game_franchises_game_franchise map",
        );
        expect(dataSource.query.mock.calls[1][0]).toContain(
            "ORDER BY franchise.id ASC",
        );
        expect(dataSource.query.mock.calls[1][1]).toEqual([7035]);
        expect(dataSource.query.mock.calls[2][0]).toContain(
            "USE INDEX (IDX_game_id_category_release)",
        );
        expect(dataSource.query.mock.calls[2][0]).toContain("LIMIT 12");
        expect(dataSource.query.mock.calls[2][1]).toEqual([
            "77",
            7035,
            0,
            9,
            8,
            10,
        ]);
        expect(query.where).toHaveBeenCalledWith("game.id IN (:...ids)", {
            ids: [100, 101],
        });
        expect(query.select).toHaveBeenCalledWith(
            expect.not.arrayContaining(["game.summary", "game.storyline"]),
        );
        expect(query.leftJoin).toHaveBeenCalledWith("game.cover", "cover");
    });

    it("deduplicates related ids into one lean game+cover query and maps each bucket", async () => {
        const expanded = game(106850, { name: "Ketsui Deathtiny" });
        const similar = game(9000, { name: "DoDonPachi" });
        const { service, query } = relatedFixture(
            [
                { relation: "expandedGames", relatedGameId: "106850" },
                { relation: "similarGames", relatedGameId: "106850" },
                { relation: "similarGames", relatedGameId: "9000" },
            ],
            [expanded, similar],
        );

        const result = await service.findRelatedGames(7035);

        expect(query.where).toHaveBeenCalledWith("game.id IN (:...ids)", {
            ids: [106850, 9000],
        });
        expect(query.select).toHaveBeenCalledWith(
            expect.not.arrayContaining(["game.summary", "game.storyline"]),
        );
        expect(query.leftJoin).toHaveBeenCalledWith("game.cover", "cover");
        expect(result.expandedGames).toEqual([expanded]);
        expect(result.similarGames).toEqual([expanded, similar]);
        expect(result.remasters).toEqual([]);
    });

    it("returns cached related games without hitting the database", async () => {
        const cached = {
            similarGames: [],
            dlcs: [],
            dlcOf: [],
            expansions: [],
            expansionOf: [],
            expandedGames: [game(106850)],
            expandedGameOf: [],
            remakes: [],
            remakeOf: [],
            remasters: [],
            remasterOf: [],
        };
        const { service, dataSource, cache } = relatedFixture([]);
        cache.get.mockResolvedValueOnce(cached);

        await expect(service.findRelatedGames(7035)).resolves.toBe(cached);
        expect(dataSource.query).not.toHaveBeenCalled();
    });
});

describe("GameRepositoryService join-table helpers", () => {
    function dataSourceFixture(queryImpl: jest.Mock) {
        const dataSource = { query: queryImpl };
        const service = new GameRepositoryService(
            dataSource as never,
            {} as never,
            {} as never,
            {} as never,
            cacheStub() as never,
        );
        return { service, dataSource };
    }

    it("findGameIdsWithTheme deduplicates and batches over 1000 ids on game_themes_game_theme", async () => {
        const query = jest
            .fn()
            .mockResolvedValueOnce([{ gameId: "42" }])
            .mockResolvedValueOnce([{ gameId: "1001" }]);
        const { service } = dataSourceFixture(query);
        const ids = Array.from({ length: 1001 }, (_, i) => i + 1);
        ids.push(42);

        await expect(
            service.findGameIdsWithTheme(ids, MATURE_THEME_ID),
        ).resolves.toEqual([42, 1001]);

        expect(query).toHaveBeenCalledTimes(2);
        expect(query.mock.calls[0][0]).toContain("FROM game_themes_game_theme");
        expect(query.mock.calls[0][1]).toHaveLength(1001);
        expect(query.mock.calls[0][1][0]).toBe(MATURE_THEME_ID);
        expect(query.mock.calls[1][1]).toEqual([MATURE_THEME_ID, 1001]);
    });

    it("countGameRelationByIds merges batch counts for themes and genres without querying on empty input", async () => {
        const query = jest
            .fn()
            .mockResolvedValueOnce([
                { id: "12", cnt: "4" },
                { id: "31", cnt: "2" },
            ])
            .mockResolvedValueOnce([{ id: "12", cnt: "1" }]);
        const { service } = dataSourceFixture(query);

        expect(await service.countGameRelationByIds([], "genres")).toEqual(
            new Map(),
        );
        expect(query).not.toHaveBeenCalled();

        const ids = Array.from({ length: 1001 }, (_, i) => i + 1);
        const counts = await service.countGameRelationByIds(ids, "genres");

        expect(counts).toEqual(
            new Map([
                [12, 5],
                [31, 2],
            ]),
        );
        expect(query).toHaveBeenCalledTimes(2);
        expect(query.mock.calls[0][0]).toContain("FROM game_genres_game_genre");
        expect(query.mock.calls[0][0]).toContain("GROUP BY gameGenreId");
    });
});

describe("GameRepositoryService.getResource", () => {
    function resourceFixture() {
        const find = jest.fn(async () => [{ id: 1, name: "Item" }]);
        const getRepository = jest.fn(() => ({ find }));
        const cache = cacheStub();
        setCacheManager(cache as never);
        const service = new GameRepositoryService(
            { getRepository } as never,
            {} as never,
            {} as never,
            {} as never,
            cache as never,
        );
        return { service, getRepository, find, cache };
    }

    afterEach(() => {
        setCacheManager(null as never);
    });

    it.each([
        ["platforms", GamePlatform],
        ["genres", GameGenre],
        ["themes", GameTheme],
        ["gameModes", GameMode],
        ["playerPerspectives", GamePlayerPerspective],
    ] as const)("loads allowed lookup resource %s", async (name, entity) => {
        const { service, getRepository, find } = resourceFixture();

        await expect(service.getResource(name)).resolves.toEqual([
            { id: 1, name: "Item" },
        ]);
        expect(getRepository).toHaveBeenCalledWith(entity);
        expect(find).toHaveBeenCalledTimes(1);
    });

    it.each([
        "dlcs",
        "expansions",
        "expandedGames",
        "similarGames",
        "remasters",
        "remakes",
        "externalGames",
        "screenshots",
        "artworks",
        "videos",
        "cover",
        "alternativeNames",
        "gameLocalizations",
        "involvedCompanies",
        "keywords",
        "franchises",
        "gameEngines",
        "toString",
        "constructor",
        "__proto__",
        "",
    ])(
        "rejects %s without querying the cache or database",
        async (resourceName) => {
            const { service, getRepository, cache } = resourceFixture();

            const error = await service
                .getResource(resourceName as never)
                .catch((err) => err);

            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getStatus()).toBe(400);
            expect(cache.get).not.toHaveBeenCalled();
            expect(getRepository).not.toHaveBeenCalled();
        },
    );

    it("rejects missing or non-string resource names without touching cache or database", async () => {
        const { service, getRepository, cache } = resourceFixture();

        for (const bad of [undefined, null, ["genres"], 123]) {
            const error = await service
                .getResource(bad as never)
                .catch((err) => err);
            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getStatus()).toBe(400);
        }

        expect(cache.get).not.toHaveBeenCalled();
        expect(getRepository).not.toHaveBeenCalled();
    });
});
