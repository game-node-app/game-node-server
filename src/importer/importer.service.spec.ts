import { ConnectionProviderRegistry } from "../connection/connection-provider.registry";
import { ImporterService } from "./importer.service";
import {
    EImporterErrorCode,
    EImporterOrderBy,
    EImporterSource,
} from "./importer.constants";
import {
    connectionToImporterSource,
    importerToConnectionSource,
} from "./importer.util";
import { EConnectionType } from "../connection/connections.constants";
import { EGameExternalGameCategory } from "../game/game-repository/game-repository.constants";
import { setCacheManager } from "../utils/cacheable";
import { ImporterSearchService } from "./importer-search/importer-search.service";
import { BadRequestException, HttpException } from "@nestjs/common";
import {
    LibraryPrivateSyncError,
    ProviderSyncError,
} from "../sync/provider-sync.error";
import { ImporterBatchImportService } from "./importer-batch-import.service";
import { CollectionEntryStatus } from "../collections/collections-entries/collections-entries.constants";

function buildImporterService(
    overrides: {
        processed?: any;
        ignored?: any;
        search?: any;
        connections?: any;
        steam?: any;
        externalGames?: any;
        psn?: any;
        xbox?: any;
        gamePlatforms?: any;
        registry?: ConnectionProviderRegistry;
        collection?: any;
        games?: any;
        epic?: any;
        nintendo?: any;
        gog?: any;
        amazon?: any;
        retroAchievements?: any;
    } = {},
) {
    return new ImporterService(
        overrides.processed ?? ({ findBy: async () => [] } as any),
        overrides.ignored ?? ({ findBy: async () => [] } as any),
        overrides.search ?? new ImporterSearchService({} as any),
        overrides.connections ??
            ({
                findOneByUserIdAndTypeOrFail: async (
                    _userId: string,
                    type: string,
                ) => ({ id: 1, sourceUserId: "source-user", type }),
            } as any),
        overrides.steam ?? ({} as any),
        overrides.externalGames ??
            ({ getExternalGamesForSourceIds: async () => [] } as any),
        overrides.psn ?? ({} as any),
        overrides.xbox ?? ({} as any),
        overrides.gamePlatforms ??
            ({ getGamePlatformsMap: async () => new Map() } as any),
        overrides.registry ?? new ConnectionProviderRegistry(),
        overrides.collection ?? ({ find: async () => [] } as any),
        overrides.games ?? ({ find: async () => [] } as any),
        overrides.epic ?? ({} as any),
        overrides.nintendo ?? ({} as any),
        overrides.gog ?? ({} as any),
        overrides.amazon ?? ({} as any),
        overrides.retroAchievements ?? ({} as any),
    );
}

test("PSN discovery keeps first-source platform order and filters processed identities", async () => {
    setCacheManager({
        get: jest.fn(),
        set: jest.fn().mockResolvedValue(undefined),
    } as any);
    const service = new ImporterService(
        {
            findBy: jest.fn().mockResolvedValue([{ gameExternalGameId: 2 }]),
        } as any,
        { findBy: jest.fn().mockResolvedValue([]) } as any,
        {} as any,
        {
            findOneByUserIdAndTypeOrFail: jest
                .fn()
                .mockResolvedValue({ sourceUserId: "account" }),
        } as any,
        {} as any,
        {
            getExternalGamesForSourceIds: jest.fn().mockResolvedValue([
                { id: 1, gameId: 1, uid: "a" },
                { id: 2, gameId: 2, uid: "b" },
            ]),
        } as any,
        {
            getAllGames: jest.fn().mockResolvedValue([
                { concept: { id: "a" }, category: "ps4_game" },
                { concept: { id: "a" }, category: "ps5_native_game" },
                { concept: { id: "b" }, category: "ps4_game" },
            ]),
        } as any,
        {} as any,
        {
            getGamePlatformsMap: jest.fn().mockResolvedValue(
                new Map([
                    ["PS4", { id: 48 }],
                    ["PS5", { id: 167 }],
                ]),
            ),
        } as any,
        new ConnectionProviderRegistry(),
        { find: jest.fn().mockResolvedValue([]) } as any,
        { find: jest.fn().mockResolvedValue([{ id: 1, cover: null }]) } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
    );
    const [games, count] = await service.findUnprocessedEntries(
        "user",
        EImporterSource.PSN,
        {} as any,
    );
    expect(count).toBe(1);
    expect(games[0]).toMatchObject({ id: 1, preferredPlatformId: 48 });
    const all = await service.findProviderCandidates(
        "user",
        EImporterSource.PSN,
        true,
    );
    expect(all.map((game) => game.id)).toEqual([1, 2]);
    expect(service.validateCandidateIds(all, [2, 2])).toHaveLength(1);
    expect(() => service.validateCandidateIds(all, [3])).toThrow(
        "Invalid importer candidate",
    );
});

test("discovery executes a registered handler without provider branches", async () => {
    const registry = new ConnectionProviderRegistry();
    const service = new ImporterService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        registry,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
    );
    const handler = jest.fn().mockResolvedValue([{ id: 1, gameId: 10 }]);
    registry.register({
        ...registry.get("steam"),
        type: "future" as any,
        syncHandlers: { fetchLibraryGames: handler },
    });
    await expect(
        service.findUnprocessedCandidates("user", "future" as any),
    ).resolves.toEqual([{ id: 1, gameId: 10 }]);
    expect(handler).toHaveBeenCalledWith("user");
    registry.get("future").syncHandlers = {};
    await expect(
        service.findUnprocessedCandidates("user", "future" as any),
    ).rejects.toMatchObject({ status: 400 });
});

test("candidate validation is restricted to the user's selected provider snapshot", async () => {
    const registry = new ConnectionProviderRegistry();
    const service = new ImporterService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        registry,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
    );
    registry.register({
        ...registry.get("steam"),
        syncHandlers: {
            fetchLibraryGames: async (user) =>
                (user === "owner"
                    ? [
                          { id: 1, gameId: 10 },
                          { id: 2, gameId: 10 },
                      ]
                    : [{ id: 3, gameId: 11 }]) as any,
        },
    });
    registry.register({
        ...registry.get("psn"),
        syncHandlers: {
            fetchLibraryGames: async () => [{ id: 4, gameId: 12 }] as any,
        },
    });
    const snapshot = await service.findProviderCandidates(
        "owner",
        EImporterSource.STEAM,
        true,
    );
    expect(
        service
            .validateCandidateIds(snapshot, [1, 2, 2])
            .map((entry) => entry.id),
    ).toEqual([1, 2]);
    expect(() => service.validateCandidateIds(snapshot, [3])).toThrow();
    expect(() => service.validateCandidateIds(snapshot, [4])).toThrow();
    expect(
        await service.findUnprocessedCandidates("owner", EImporterSource.STEAM),
    ).toHaveLength(1);
});

test("snapshot binds discovery to the selected connection account", async () => {
    const registry = new ConnectionProviderRegistry();
    const handler = jest.fn().mockResolvedValue([]);
    const service = new ImporterService(
        {} as any,
        {} as any,
        {} as any,
        {
            findOneByUserIdAndTypeOrFail: jest
                .fn()
                .mockResolvedValue({ id: 7, sourceUserId: "account" }),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        registry,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
    );
    registry.register({
        ...registry.get("steam"),
        syncHandlers: { fetchLibraryGames: handler },
    });
    const snapshot = await service.findProviderSnapshot(
        "owner",
        EImporterSource.STEAM,
    );
    expect(snapshot.connection).toMatchObject({
        id: 7,
        sourceUserId: "account",
    });
    expect(handler).toHaveBeenCalledWith("owner", true, "account");
});

test("listing filters the user's library before search and pagination and hydrates only the page", async () => {
    const registry = new ConnectionProviderRegistry();
    const findLibrary = jest.fn(async ({ where }) =>
        where.libraryUserId === "owner" ? [{ gameId: 1 }, { gameId: 2 }] : [],
    );
    const findGames = jest.fn(async ({ where }) =>
        where.id.value.map((id: number) => ({
            id,
            cover: id === 3 ? null : { id },
        })),
    );
    const searchRepository = {
        createQueryBuilder: () => {
            const builder = {
                select: () => builder,
                leftJoin: () => builder,
                where: () => builder,
                andWhere: () => builder,
                distinct: () => builder,
                getRawMany: async () => [{ id: 3 }],
            };
            return builder;
        },
    };
    const service = new ImporterService(
        {} as any,
        {} as any,
        new ImporterSearchService(searchRepository as any),
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        registry,
        { find: findLibrary } as any,
        { find: findGames } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
    );
    registry.register({
        ...registry.get("steam"),
        syncHandlers: {
            fetchLibraryGames: async () =>
                ["Alpha", "Beta", "Zzzzzzzzzz", "Delta"].map((name, index) => ({
                    id: index + 1,
                    gameId: index + 1,
                    name,
                })) as any,
        },
    });
    const [page, total] = await service.findUnprocessedEntries(
        "owner",
        EImporterSource.STEAM,
        { offset: 0, limit: 2 },
    );
    expect(total).toBe(4);
    expect(page.map((item) => item.isInLibrary)).toEqual([true, true]);
    const [filtered, filteredTotal] = await service.findUnprocessedEntries(
        "owner",
        EImporterSource.STEAM,
        { excludeInLibrary: true, search: "Zzzzzzzzzz" },
    );
    expect(filteredTotal).toBe(1);
    expect(filtered[0]).toMatchObject({
        id: 3,
        isInLibrary: false,
        game: { cover: null },
    });
    const [, otherTotal] = await service.findUnprocessedEntries(
        "other",
        EImporterSource.STEAM,
        { excludeInLibrary: true },
    );
    expect(otherTotal).toBe(4);
    expect(findLibrary).toHaveBeenCalledTimes(3);
    expect(findGames).toHaveBeenCalledTimes(3);
});

test("shared matching returns processed entries only when marked entries are included", async () => {
    const service = new ImporterService(
        {
            findBy: jest.fn().mockResolvedValue([{ gameExternalGameId: 2 }]),
        } as any,
        { findBy: jest.fn().mockResolvedValue([]) } as any,
        {} as any,
        {} as any,
        {
            getLibraryGames: jest
                .fn()
                .mockResolvedValue([
                    { game: { id: "a" } },
                    { game: { id: "b" } },
                ]),
        } as any,
        {
            getExternalGamesForSourceIds: jest.fn().mockResolvedValue([
                { id: 1, gameId: 1, uid: "a" },
                { id: 2, gameId: 2, uid: "b" },
            ]),
        } as any,
        {} as any,
        {} as any,
        {} as any,
        new ConnectionProviderRegistry(),
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
    );
    const ids = async (includeMarked: boolean) =>
        (
            await service.findProviderCandidates(
                "user",
                EImporterSource.STEAM,
                includeMarked,
                "steam-account",
            )
        ).map((item) => item.id);
    expect(await ids(false)).toEqual([1]);
    expect(await ids(true)).toEqual([1, 2]);
});

describe("Epic Games discovery", () => {
    const build = (mapped: any[], named: string[] = []) => {
        const getCatalogTitle = jest.fn().mockResolvedValue("Orphan Game");
        const registerUnmappedGames = jest.fn();
        const getExternalGamesForSourceIds = jest
            .fn()
            .mockResolvedValue(mapped);
        const service = new ImporterService(
            { findBy: jest.fn().mockResolvedValue([]) } as any,
            { findBy: jest.fn().mockResolvedValue([]) } as any,
            {} as any,
            {} as any,
            {} as any,
            {
                getExternalGamesForSourceIds,
                registerUnmappedGames,
                findNamedUnmappedUids: jest
                    .fn()
                    .mockResolvedValue(new Set(named)),
            } as any,
            {} as any,
            {} as any,
            {} as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {
                getLibraryItems: jest.fn().mockResolvedValue([
                    { namespace: "mapped", appName: "base" },
                    { namespace: "mapped", appName: "addon-1" },
                    { namespace: "mapped", appName: "addon-2" },
                    { namespace: "orphan", appName: "x", catalogItemId: "c1" },
                ]),
                getCatalogTitle,
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        return {
            service,
            registerUnmappedGames,
            getExternalGamesForSourceIds,
            getCatalogTitle,
        };
    };

    it("lists a base game and its add-ons once, on the PC platform", async () => {
        const { service, getExternalGamesForSourceIds } = build([
            { id: 1, gameId: 1, uid: "mapped" },
        ]);
        const items = await service.findProviderCandidates(
            "user",
            EImporterSource.EPIC_GAMES,
            false,
            "epic-account",
        );
        expect(items).toEqual([
            expect.objectContaining({ id: 1, preferredPlatformId: 6 }),
        ]);
        expect(getExternalGamesForSourceIds).toHaveBeenCalledWith(
            ["mapped", "orphan"],
            1001,
            false,
        );
    });

    it("registers namespaces without a mapping as unmapped and does not list them", async () => {
        const { service, registerUnmappedGames } = build([
            { id: 1, gameId: 1, uid: "mapped" },
        ]);
        const items = await service.findProviderCandidates(
            "user",
            EImporterSource.EPIC_GAMES,
            false,
            "epic-account",
        );
        expect(items.map((item) => item.id)).toEqual([1]);
        expect(registerUnmappedGames).toHaveBeenCalledTimes(1);
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            1001,
            [{ sourceUid: "orphan", name: "Orphan Game", platforms: ["PC"] }],
            "user",
        );
    });

    it("registers an unmapped namespace without a catalog call when it already has a name", async () => {
        const { service, registerUnmappedGames, getCatalogTitle } = build(
            [{ id: 1, gameId: 1, uid: "mapped" }],
            ["orphan"],
        );
        await service.findProviderCandidates(
            "user",
            EImporterSource.EPIC_GAMES,
            false,
            "epic-account",
        );
        expect(getCatalogTitle).not.toHaveBeenCalled();
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            1001,
            [{ sourceUid: "orphan", name: undefined, platforms: ["PC"] }],
            "user",
        );
    });
});

describe("Nintendo discovery", () => {
    const entry = (titleId: string, platform: string, last: string) => ({
        titleId,
        titleName: `Name ${titleId}`,
        platform,
        minutes: 10,
        lastPlayedAt: new Date(last),
    });
    const build = (mapped: any[], processedIds: number[] = []) => {
        const registerUnmappedGames = jest.fn();
        const getExternalGamesForSourceIds = jest
            .fn()
            .mockResolvedValue(mapped);
        const service = new ImporterService(
            {
                findBy: jest
                    .fn()
                    .mockResolvedValue(
                        processedIds.map((id) => ({ gameExternalGameId: id })),
                    ),
            } as any,
            { findBy: jest.fn().mockResolvedValue([]) } as any,
            {} as any,
            {} as any,
            {} as any,
            { getExternalGamesForSourceIds, registerUnmappedGames } as any,
            {} as any,
            {} as any,
            {} as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {} as any,
            {
                getPlayHistory: jest
                    .fn()
                    .mockResolvedValue([
                        entry("A", "HAC", "2026-01-01"),
                        entry("A", "BEE", "2026-06-01"),
                        entry("B", "HAC", "2026-02-01"),
                        entry("C", "HAC", "2026-03-01"),
                    ]),
            } as any,
            {} as any,
            {} as any,
            {} as any,
        );
        return { service, registerUnmappedGames };
    };
    const discover = (service: ImporterService, includeMarked = false) =>
        service.findProviderCandidates(
            "user",
            EImporterSource.NINTENDO,
            includeMarked,
            "nintendo-account",
        );

    it("lists a title played on both consoles once, on the console played last", async () => {
        const { service } = build([
            { id: 1, gameId: 1, uid: "A" },
            { id: 2, gameId: 2, uid: "B" },
        ]);
        const items = await discover(service);
        expect(
            items.map((item) => [item.id, item.preferredPlatformId]),
        ).toEqual([
            [1, 508],
            [2, 130],
        ]);
    });

    it("registers an unmapped title with its name and does not list it", async () => {
        const { service, registerUnmappedGames } = build([
            { id: 1, gameId: 1, uid: "A" },
        ]);
        const items = await discover(service);
        expect(items.map((item) => item.id)).toEqual([1]);
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            1002,
            [
                {
                    sourceUid: "B",
                    name: "Name B",
                    platforms: ["Nintendo Switch"],
                },
                {
                    sourceUid: "C",
                    name: "Name C",
                    platforms: ["Nintendo Switch"],
                },
            ],
            "user",
        );
    });

    it("hides processed entries unless they are included", async () => {
        const mapped = [
            { id: 1, gameId: 1, uid: "A" },
            { id: 2, gameId: 2, uid: "B" },
        ];
        const { service } = build(mapped, [2]);
        expect((await discover(service)).map((item) => item.id)).toEqual([1]);
        expect((await discover(service, true)).map((item) => item.id)).toEqual([
            1, 2,
        ]);
    });
});

describe("unmapped registration during discovery", () => {
    const build = (providers: { steam?: any; psn?: any; xbox?: any }) => {
        const registerUnmappedGames = jest.fn().mockResolvedValue(undefined);
        const service = new ImporterService(
            { findBy: jest.fn().mockResolvedValue([]) } as any,
            { findBy: jest.fn().mockResolvedValue([]) } as any,
            {} as any,
            {} as any,
            providers.steam ?? ({} as any),
            {
                getExternalGamesForSourceIds: jest.fn().mockResolvedValue([]),
                registerUnmappedGames,
            } as any,
            providers.psn ?? ({} as any),
            providers.xbox ?? ({} as any),
            {
                getGamePlatformsMap: jest.fn().mockResolvedValue(new Map()),
            } as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        return { service, registerUnmappedGames };
    };
    const discover = (service: ImporterService, source: EImporterSource) =>
        service.findProviderCandidates("user", source, false, "account");

    it("registers Steam apps once with their names and the user", async () => {
        const { service, registerUnmappedGames } = build({
            steam: {
                getLibraryGames: jest
                    .fn()
                    .mockResolvedValue([
                        { game: { id: 1, name: "Hollow Knight" } },
                        { game: { id: 2 } },
                    ]),
            },
        });
        await discover(service, EImporterSource.STEAM);
        expect(registerUnmappedGames).toHaveBeenCalledTimes(1);
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.Steam,
            [
                { sourceUid: "1", name: "Hollow Knight", platforms: ["PC"] },
                { sourceUid: "2", name: undefined, platforms: ["PC"] },
            ],
            "user",
        );
    });

    it("registers PSN concepts once with their names and the user", async () => {
        const { service, registerUnmappedGames } = build({
            psn: {
                getAllGames: jest.fn().mockResolvedValue([
                    {
                        concept: { id: 7 },
                        name: "Bloodborne",
                        category: "ps4_game",
                    },
                    {
                        concept: { id: 7 },
                        name: "Bloodborne",
                        category: "ps4_game",
                    },
                ]),
            },
        });
        await discover(service, EImporterSource.PSN);
        expect(registerUnmappedGames).toHaveBeenCalledTimes(1);
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.PlaystationStoreUs,
            [{ sourceUid: "7", name: "Bloodborne", platforms: ["PS4"] }],
            "user",
        );
    });

    it("registers Xbox products once with their names and the user", async () => {
        const { service, registerUnmappedGames } = build({
            xbox: {
                getAllGames: jest
                    .fn()
                    .mockResolvedValue([
                        { productId: "p1", name: "Halo", devices: [] },
                    ]),
            },
        });
        await discover(service, EImporterSource.XBOX);
        expect(registerUnmappedGames).toHaveBeenCalledTimes(1);
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.Microsoft,
            [{ sourceUid: "p1", name: "Halo", platforms: [] }],
            "user",
        );
    });
});

describe("PSN multi-platform unmapped concepts", () => {
    it("reports every mapped platform of one concept once in encounter order", async () => {
        const registerUnmappedGames = jest.fn();
        const service = new ImporterService(
            { findBy: jest.fn().mockResolvedValue([]) } as any,
            { findBy: jest.fn().mockResolvedValue([]) } as any,
            {} as any,
            {} as any,
            {} as any,
            {
                getExternalGamesForSourceIds: jest.fn().mockResolvedValue([]),
                registerUnmappedGames,
            } as any,
            {
                getAllGames: jest.fn().mockResolvedValue([
                    {
                        concept: { id: 7 },
                        name: "Cross-gen",
                        category: "ps4_game",
                    },
                    {
                        concept: { id: 7 },
                        name: "Cross-gen",
                        category: "ps5_native_game",
                    },
                    {
                        concept: { id: 7 },
                        name: "Cross-gen",
                        category: "ps4_game",
                    },
                    {
                        concept: { id: 7 },
                        name: "Cross-gen",
                        category: "pspc_game",
                    },
                    {
                        concept: { id: 8 },
                        name: "Unknown category",
                        category: "ps3_game",
                    },
                ]),
            } as any,
            {} as any,
            {
                getGamePlatformsMap: jest.fn().mockResolvedValue(new Map()),
            } as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        await service.findProviderCandidates(
            "user",
            EImporterSource.PSN,
            false,
            "account",
        );
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.PlaystationStoreUs,
            [
                {
                    sourceUid: "7",
                    name: "Cross-gen",
                    platforms: ["PS4", "PS5", "PC"],
                },
                { sourceUid: "8", name: "Unknown category" },
            ],
            "user",
        );
    });
});

describe("RetroAchievements discovery", () => {
    const entry = (overrides: object = {}) => ({
        gameId: 1441,
        title: "Sonic",
        consoleId: 1,
        consoleName: "Mega Drive",
        maxPossible: 100,
        numAwarded: 5,
        numAwardedHardcore: 3,
        lastAwardedAt: new Date("2026-12-01T10:20:30.000Z"),
        ...overrides,
    });
    const build = (
        entries: ReturnType<typeof entry>[],
        mapped: any[],
        failure?: Error,
        marked: { processed?: number[]; ignored?: number[] } = {},
    ) => {
        const registerUnmappedGames = jest.fn();
        const getExternalGamesForSourceIds = jest
            .fn()
            .mockResolvedValue(mapped);
        const getLibrary = failure
            ? jest.fn().mockRejectedValue(failure)
            : jest.fn().mockResolvedValue(entries);
        const connections = {
            findOneByUserIdAndTypeOrFail: jest.fn(
                async (_userId: string, type: string) => ({
                    sourceUserId: "ra-account",
                    type,
                }),
            ),
        };
        const service = new ImporterService(
            {
                findBy: jest.fn().mockResolvedValue(
                    (marked.processed ?? []).map((id) => ({
                        gameExternalGameId: id,
                    })),
                ),
            } as any,
            {
                findBy: jest.fn().mockResolvedValue(
                    (marked.ignored ?? []).map((id) => ({
                        gameExternalGameId: id,
                    })),
                ),
            } as any,
            {} as any,
            connections as any,
            {} as any,
            { getExternalGamesForSourceIds, registerUnmappedGames } as any,
            {} as any,
            {} as any,
            {} as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { getLibrary } as any,
        );
        const discover = (includeMarked = false, sourceUserId?: string) =>
            service.findProviderCandidates(
                "user",
                EImporterSource.RETROACHIEVEMENTS,
                includeMarked,
                sourceUserId,
            );
        return {
            service,
            discover,
            getLibrary,
            connections,
            registerUnmappedGames,
            getExternalGamesForSourceIds,
        };
    };

    it("lists candidates with console platform and last played metadata", async () => {
        const { discover, getLibrary, connections } = build(
            [
                entry(),
                entry({
                    gameId: 2,
                    title: "No awards",
                    consoleId: 102,
                    consoleName: "Standalone (PC)",
                    lastAwardedAt: null,
                }),
            ],
            [
                { id: 11, gameId: 101, uid: "1441" },
                { id: 12, gameId: 102, uid: "2" },
            ],
        );
        const items = await discover();
        expect(items).toMatchObject([
            {
                id: 11,
                gameId: 101,
                preferredPlatformId: 29,
                lastPlayedAt: "2026-12-01T10:20:30.000Z",
            },
            {
                id: 12,
                gameId: 102,
                preferredPlatformId: 6,
                lastPlayedAt: null,
            },
        ]);
        expect(items.map((item) => item.playtimeMinutes)).toEqual([
            undefined,
            undefined,
        ]);
        expect(getLibrary).toHaveBeenCalledWith("ra-account");
        expect(connections.findOneByUserIdAndTypeOrFail).toHaveBeenCalledWith(
            "user",
            EConnectionType.RETROACHIEVEMENTS,
        );
    });

    it("filters processed and ignored entries through the shared path", async () => {
        const { discover, getExternalGamesForSourceIds } = build(
            [entry({ gameId: 1 }), entry({ gameId: 2 }), entry({ gameId: 3 })],
            [
                { id: 1, gameId: 11, uid: "1" },
                { id: 2, gameId: 12, uid: "2" },
                { id: 3, gameId: 13, uid: "3" },
            ],
            undefined,
            { processed: [1], ignored: [2] },
        );
        expect((await discover()).map((item) => item.id)).toEqual([3]);
        expect((await discover(true)).map((item) => item.id)).toEqual([
            1, 2, 3,
        ]);
        expect(getExternalGamesForSourceIds).toHaveBeenCalledWith(
            ["1", "2", "3"],
            EGameExternalGameCategory.RetroAchievements,
            true,
        );
    });

    it("registers unmapped games with their title and console", async () => {
        const { discover, registerUnmappedGames } = build(
            [
                entry(),
                entry({
                    gameId: 2,
                    title: "No console name",
                    consoleName: "",
                }),
            ],
            [],
        );
        await discover();
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.RetroAchievements,
            [
                {
                    sourceUid: "1441",
                    name: "Sonic",
                    platforms: ["Mega Drive"],
                },
                { sourceUid: "2", name: "No console name" },
            ],
            "user",
        );
    });

    it("reports an unavailable server key as a service error, not a private library", async () => {
        const { discover } = build(
            [],
            [],
            new ProviderSyncError("unavailable", "key missing"),
        );
        const error = await discover().catch((caught) => caught);
        expect(error).not.toBeInstanceOf(BadRequestException);
        expect(error.getStatus()).toBe(503);
        expect(error.message).toBe("RetroAchievements is unavailable.");
        expect(error.message).not.toMatch(/private/i);
        expect(error.getResponse()).toEqual({
            statusCode: 503,
            errorCode: EImporterErrorCode.PROVIDER_UNAVAILABLE,
            message: "RetroAchievements is unavailable.",
        });
    });
});

describe("GOG discovery", () => {
    const build = (failure?: Error) => {
        const matched = jest.fn(async () => [
            { id: 1, gameId: 10, uid: "100" },
            { id: 2, gameId: 20, uid: "200" },
            { id: 3, gameId: 30, uid: "300" },
        ]);
        const gog = {
            getLibraryItems: failure
                ? jest.fn().mockRejectedValue(failure)
                : jest.fn().mockResolvedValue(["100", "200", "300", "400"]),
            registerUnmappedGames: jest.fn(),
        };
        const service = new ImporterService(
            { findBy: async () => [{ gameExternalGameId: 2 }] } as any,
            { findBy: async () => [{ gameExternalGameId: 3 }] } as any,
            {} as any,
            {
                findOneByUserIdAndTypeOrFail: async () => ({
                    sourceUserId: "123",
                }),
            } as any,
            {} as any,
            { getExternalGamesForSourceIds: matched } as any,
            {} as any,
            {} as any,
            {} as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            gog as any,
            {} as any,
            {} as any,
        );
        return { service, matched, gog };
    };
    it("imports only unprocessed mappings on PC and can include marked mappings", async () => {
        const { service, matched, gog } = build();
        const entries = await service.findProviderCandidates(
            "owner",
            EImporterSource.GOG,
        );
        expect(
            entries.map((item) => [item.id, item.preferredPlatformId]),
        ).toEqual([[1, 6]]);
        expect(
            (
                await service.findProviderCandidates(
                    "owner",
                    EImporterSource.GOG,
                    true,
                )
            ).map((item) => item.id),
        ).toEqual([1, 2, 3]);
        expect(matched).toHaveBeenCalledWith(
            ["100", "200", "300", "400"],
            EGameExternalGameCategory.Gog,
            true,
        );
        expect(gog.registerUnmappedGames).toHaveBeenCalledWith(
            expect.anything(),
            "owner",
            "123",
            ["400"],
        );
    });
    it("does not expose import candidates when a later library page fails", async () => {
        const { service, matched } = build(new Error("later page failed"));
        await expect(
            service.findProviderCandidates("owner", EImporterSource.GOG),
        ).rejects.toThrow("later page failed");
        expect(matched).not.toHaveBeenCalled();
    });
});

describe("Amazon Games discovery", () => {
    const product = (id: string) => `amzn1.adg.product.${id}`;
    const build = (
        entitlements: { productId: string; title?: string }[],
        failure?: Error,
    ) => {
        const matched = jest.fn(async () => [
            { id: 1, gameId: 10, uid: product("a") },
            { id: 2, gameId: 20, uid: product("b") },
            { id: 3, gameId: 30, uid: product("c") },
        ]);
        const registerUnmappedGames = jest.fn();
        const amazon = {
            getLibraryItems: failure
                ? jest.fn().mockRejectedValue(failure)
                : jest.fn().mockResolvedValue(entitlements),
        };
        const service = new ImporterService(
            { findBy: async () => [{ gameExternalGameId: 2 }] } as any,
            { findBy: async () => [{ gameExternalGameId: 3 }] } as any,
            {} as any,
            {
                findOneByUserIdAndTypeOrFail: async () => ({
                    sourceUserId: "account",
                }),
            } as any,
            {} as any,
            {
                getExternalGamesForSourceIds: matched,
                registerUnmappedGames,
            } as any,
            {} as any,
            {} as any,
            {} as any,
            new ConnectionProviderRegistry(),
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            amazon as any,
            {} as any,
        );
        return { service, matched, registerUnmappedGames, amazon };
    };
    const library = [
        { productId: product("a"), title: "Mapped A" },
        { productId: product("b"), title: "Mapped B" },
        { productId: product("c"), title: "Mapped C" },
        { productId: product("d"), title: "DIRT 5" },
    ];

    it("imports only unprocessed AmazonAdg mappings on PC and can include marked mappings", async () => {
        const { service, matched, amazon } = build(library);
        const entries = await service.findProviderCandidates(
            "owner",
            EImporterSource.AMAZON_GAMES,
        );
        expect(
            entries.map((item) => [item.id, item.preferredPlatformId]),
        ).toEqual([[1, 6]]);
        expect(
            (
                await service.findProviderCandidates(
                    "owner",
                    EImporterSource.AMAZON_GAMES,
                    true,
                )
            ).map((item) => item.id),
        ).toEqual([1, 2, 3]);
        expect(amazon.getLibraryItems).toHaveBeenCalledWith("owner", "account");
        expect(matched).toHaveBeenCalledWith(
            library.map((entitlement) => entitlement.productId),
            EGameExternalGameCategory.AmazonAdg,
            true,
        );
    });

    it("offers an owned entitlement without play data as a candidate", async () => {
        const { service, matched } = build([
            { productId: product("a"), title: "Never launched" },
        ]);
        matched.mockResolvedValue([{ id: 1, gameId: 10, uid: product("a") }]);
        const entries = await service.findProviderCandidates(
            "owner",
            EImporterSource.AMAZON_GAMES,
        );
        expect(entries.map((item) => item.id)).toEqual([1]);
    });

    it("registers unmapped products with their owner and entitlement titles", async () => {
        const { service, registerUnmappedGames } = build([
            { productId: product("a"), title: "Mapped A" },
            { productId: product("d"), title: "DIRT 5" },
            { productId: product("e") },
        ]);
        await service.findProviderCandidates(
            "owner",
            EImporterSource.AMAZON_GAMES,
        );
        expect(registerUnmappedGames).toHaveBeenCalledWith(
            EGameExternalGameCategory.AmazonAdg,
            [
                {
                    sourceUid: product("d"),
                    name: "DIRT 5",
                    platforms: ["PC"],
                },
                { sourceUid: product("e"), name: undefined, platforms: ["PC"] },
            ],
            "owner",
        );
    });

    it("does not expose candidates when a later library page fails", async () => {
        const { service, matched, registerUnmappedGames } = build(
            library,
            new Error("later page failed"),
        );
        await expect(
            service.findProviderCandidates(
                "owner",
                EImporterSource.AMAZON_GAMES,
            ),
        ).rejects.toThrow("later page failed");
        expect(matched).not.toHaveBeenCalled();
        expect(registerUnmappedGames).not.toHaveBeenCalled();
    });
});

test("Amazon Games maps to the amazongames importer source", () => {
    expect(connectionToImporterSource(EConnectionType.AMAZON_GAMES)).toBe(
        EImporterSource.AMAZON_GAMES,
    );
    expect(importerToConnectionSource(EImporterSource.AMAZON_GAMES)).toBe(
        EConnectionType.AMAZON_GAMES,
    );
});

test("RetroAchievements maps to the retroachievements importer source", () => {
    expect(connectionToImporterSource(EConnectionType.RETROACHIEVEMENTS)).toBe(
        EImporterSource.RETROACHIEVEMENTS,
    );
    expect(importerToConnectionSource(EImporterSource.RETROACHIEVEMENTS)).toBe(
        EConnectionType.RETROACHIEVEMENTS,
    );
});

describe("importer playtime metadata", () => {
    it("maps Steam minutes and the last played timestamp", async () => {
        const service = buildImporterService({
            steam: {
                getLibraryGames: jest.fn().mockResolvedValue([
                    {
                        game: { id: 1 },
                        minutes: 120,
                        lastPlayedTimestamp: 1700000000,
                    },
                    { game: { id: 2 }, minutes: 30, lastPlayedTimestamp: 0 },
                ]),
            },
            externalGames: {
                getExternalGamesForSourceIds: jest.fn().mockResolvedValue([
                    { id: 11, gameId: 101, uid: "1" },
                    { id: 12, gameId: 102, uid: "2" },
                ]),
            },
        });
        const items = await service.findProviderCandidates(
            "user",
            EImporterSource.STEAM,
            false,
            "account",
        );
        expect(
            items.map((item) => [
                item.id,
                item.playtimeMinutes,
                item.lastPlayedAt,
            ]),
        ).toEqual([
            [11, 120, new Date(1700000000 * 1000).toISOString()],
            [12, 30, null],
        ]);
    });

    it("sums PSN play duration per concept and keeps the latest play date", async () => {
        const service = buildImporterService({
            psn: {
                getAllGames: jest.fn().mockResolvedValue([
                    {
                        concept: { id: "a" },
                        category: "ps4_game",
                        name: "Bloodborne",
                        playDuration: "PT1H30M",
                        lastPlayedDateTime: "2024-02-01T00:00:00.000Z",
                    },
                    {
                        concept: { id: "a" },
                        category: "ps4_game",
                        name: "Bloodborne",
                        playDuration: "PT30M",
                        lastPlayedDateTime: "2024-05-01T00:00:00.000Z",
                    },
                ]),
            },
            externalGames: {
                getExternalGamesForSourceIds: jest
                    .fn()
                    .mockResolvedValue([{ id: 21, gameId: 201, uid: "a" }]),
            },
            gamePlatforms: {
                getGamePlatformsMap: jest
                    .fn()
                    .mockResolvedValue(new Map([["PS4", { id: 48 }]])),
            },
        });
        const items = await service.findProviderCandidates(
            "user",
            EImporterSource.PSN,
            false,
            "account",
        );
        expect(items[0]).toMatchObject({
            id: 21,
            playtimeMinutes: 120,
            lastPlayedAt: "2024-05-01T00:00:00.000Z",
        });
    });

    it("sums Nintendo minutes per title and keeps the latest play date", async () => {
        const service = buildImporterService({
            nintendo: {
                getPlayHistory: jest.fn().mockResolvedValue([
                    {
                        titleId: "0100",
                        titleName: "Game",
                        platform: "HAC",
                        minutes: 40,
                        lastPlayedAt: new Date("2024-01-01T00:00:00.000Z"),
                    },
                    {
                        titleId: "0100",
                        titleName: "Game",
                        platform: "BEE",
                        minutes: 20,
                        lastPlayedAt: new Date("2024-06-01T00:00:00.000Z"),
                    },
                ]),
            },
            externalGames: {
                getExternalGamesForSourceIds: jest
                    .fn()
                    .mockResolvedValue([{ id: 31, gameId: 301, uid: "0100" }]),
            },
        });
        const items = await service.findProviderCandidates(
            "user",
            EImporterSource.NINTENDO,
            false,
            "account",
        );
        expect(items[0]).toMatchObject({
            id: 31,
            playtimeMinutes: 60,
            lastPlayedAt: "2024-06-01T00:00:00.000Z",
            preferredPlatformId: 508,
        });
    });

    it("maps the Xbox last played date without playtime", async () => {
        const service = buildImporterService({
            xbox: {
                getAllGames: jest.fn().mockResolvedValue([
                    {
                        productId: "p1",
                        name: "Halo",
                        devices: ["XboxSeries"],
                        titleHistory: {
                            lastTimePlayed: "2024-03-01T00:00:00.000Z",
                        },
                    },
                ]),
            },
            externalGames: {
                getExternalGamesForSourceIds: jest
                    .fn()
                    .mockResolvedValue([{ id: 41, gameId: 401, uid: "p1" }]),
            },
            gamePlatforms: {
                getGamePlatformsMap: jest
                    .fn()
                    .mockResolvedValue(new Map([["Series X|S", { id: 500 }]])),
            },
        });
        const items = await service.findProviderCandidates(
            "user",
            EImporterSource.XBOX,
            false,
            "account",
        );
        expect(items[0]).toMatchObject({
            id: 41,
            playtimeMinutes: null,
            lastPlayedAt: "2024-03-01T00:00:00.000Z",
            preferredPlatformId: 500,
        });
    });

    it("throws a typed LIBRARY_PRIVATE error for a private Steam library", async () => {
        const service = buildImporterService({
            steam: {
                getLibraryGames: jest
                    .fn()
                    .mockRejectedValue(
                        new LibraryPrivateSyncError(
                            "Steam game details are private",
                        ),
                    ),
            },
        });
        const error = await service
            .findProviderCandidates(
                "user",
                EImporterSource.STEAM,
                false,
                "account",
            )
            .catch((caught) => caught);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.getResponse()).toMatchObject({
            statusCode: 400,
            errorCode: EImporterErrorCode.LIBRARY_PRIVATE,
        });
    });
});

describe("provider sync error mapping", () => {
    it.each([
        [
            new LibraryPrivateSyncError("PSN played games are private"),
            400,
            EImporterErrorCode.LIBRARY_PRIVATE,
        ],
        [
            new ProviderSyncError("unavailable", "PSN request unavailable"),
            503,
            EImporterErrorCode.PROVIDER_UNAVAILABLE,
        ],
        [
            new ProviderSyncError("incomplete", "Incomplete PSN response"),
            502,
            EImporterErrorCode.PROVIDER_SYNC_FAILED,
        ],
    ])("maps the PSN failure %s to %i %s", async (failure, status, code) => {
        const service = buildImporterService({
            psn: { getAllGames: jest.fn().mockRejectedValue(failure) },
        });
        const error = await service
            .findUnprocessedCandidates("user", EImporterSource.PSN)
            .catch((caught) => caught);
        expect(error.getStatus()).toBe(status);
        expect(error.getResponse()).toMatchObject({ errorCode: code });
    });

    const discoverWith = (failure: Error, source = EImporterSource.STEAM) => {
        const registry = new ConnectionProviderRegistry();
        const service = buildImporterService({ registry });
        registry.register({
            ...registry.get(source),
            syncHandlers: {
                fetchLibraryGames: jest.fn().mockRejectedValue(failure),
            },
        });
        return service.findProviderCandidates("user", source, false, "account");
    };

    it("maps reauth_required to a safe 409 without exposing raw provider details", async () => {
        const error = await discoverWith(
            new ProviderSyncError(
                "reauth_required",
                "token=super-secret raw message",
                new Error("upstream body secret"),
                401,
            ),
        ).catch((caught) => caught);
        expect(error).toBeInstanceOf(HttpException);
        expect(error.getStatus()).toBe(409);
        expect(error.getResponse()).toEqual({
            statusCode: 409,
            errorCode: EImporterErrorCode.REAUTH_REQUIRED,
            message:
                "Your connection needs to be reconnected before importing.",
        });
        expect(JSON.stringify(error.getResponse())).not.toContain("secret");
    });

    it("maps throttled to 429 and preserves retryAfterMs with a safe message", async () => {
        const error = await discoverWith(
            new ProviderSyncError(
                "throttled",
                "raw 429 payload with secret",
                new Error("upstream body secret"),
                429,
                7500,
            ),
        ).catch((caught) => caught);
        expect(error).toBeInstanceOf(HttpException);
        expect(error.getStatus()).toBe(429);
        expect(error.getResponse()).toEqual({
            statusCode: 429,
            errorCode: EImporterErrorCode.PROVIDER_THROTTLED,
            message: "The provider is limiting requests. Try again later.",
            retryAfterMs: 7500,
        });
        expect(JSON.stringify(error.getResponse())).not.toContain("secret");
    });

    it.each(["incomplete", "failed"] as const)(
        "maps %s to a safe 502",
        async (outcome) => {
            const error = await discoverWith(
                new ProviderSyncError(
                    outcome,
                    "raw provider failure with secret",
                    new Error("upstream body secret"),
                ),
            ).catch((caught) => caught);
            expect(error).toBeInstanceOf(HttpException);
            expect(error.getStatus()).toBe(502);
            expect(error.getResponse()).toEqual({
                statusCode: 502,
                errorCode: EImporterErrorCode.PROVIDER_SYNC_FAILED,
                message: "The provider sync failed. Try again later.",
            });
            expect(JSON.stringify(error.getResponse())).not.toContain("secret");
        },
    );

    it("maps unsupported to a safe 502", async () => {
        const error = await discoverWith(
            new ProviderSyncError(
                "unsupported",
                "raw unsupported with secret",
                new Error("upstream body secret"),
            ),
        ).catch((caught) => caught);
        expect(error).toBeInstanceOf(HttpException);
        expect(error.getStatus()).toBe(502);
        expect(error.getResponse()).toEqual({
            statusCode: 502,
            errorCode: EImporterErrorCode.PROVIDER_SYNC_FAILED,
            message: "The provider sync failed. Try again later.",
        });
    });

    it("rethrows ProviderSyncError unchanged when mapping is disabled", async () => {
        const failure = new ProviderSyncError("reauth_required", "raw failure");
        const registry = new ConnectionProviderRegistry();
        const service = buildImporterService({ registry });
        registry.register({
            ...registry.get("steam"),
            syncHandlers: {
                fetchLibraryGames: jest.fn().mockRejectedValue(failure),
            },
        });
        await expect(
            service.findProviderCandidates(
                "user",
                EImporterSource.STEAM,
                false,
                "account",
                false,
            ),
        ).rejects.toBe(failure);
        await expect(
            service.findUnprocessedCandidates(
                "user",
                EImporterSource.STEAM,
                false,
            ),
        ).rejects.toBe(failure);
    });

    it("keeps the raw private Steam outcome for background sync", async () => {
        const failure = new LibraryPrivateSyncError(
            "Steam game details are private",
        );
        const service = buildImporterService({
            steam: {
                getLibraryGames: jest.fn().mockRejectedValue(failure),
            },
        });
        await expect(
            service.findUnprocessedCandidates(
                "user",
                EImporterSource.STEAM,
                false,
            ),
        ).rejects.toBe(failure);
        const httpError = await service
            .findUnprocessedCandidates("user", EImporterSource.STEAM)
            .catch((caught) => caught);
        expect(httpError).toBeInstanceOf(BadRequestException);
        expect(httpError.getResponse()).toMatchObject({
            statusCode: 400,
            errorCode: EImporterErrorCode.LIBRARY_PRIVATE,
        });
    });

    it.each([
        [
            "Steam (API key missing)",
            EImporterSource.STEAM,
            "Steam API key is not configured",
        ],
        [
            "Xbox lock timeout",
            EImporterSource.XBOX,
            "Timeout acquiring Xbox token refresh lock",
        ],
        [
            "Epic lock timeout",
            EImporterSource.EPIC_GAMES,
            "Timeout acquiring Epic token refresh lock",
        ],
        [
            "GOG lock timeout",
            EImporterSource.GOG,
            "Timeout acquiring GOG token refresh lock",
        ],
        [
            "Amazon Games lock timeout",
            EImporterSource.AMAZON_GAMES,
            "Timeout acquiring Amazon Games token refresh lock",
        ],
    ])(
        "maps transient %s unavailable outcomes to 503 PROVIDER_UNAVAILABLE",
        async (_label, source, message) => {
            const failure = new ProviderSyncError("unavailable", message);
            const error = await discoverWith(failure, source).catch(
                (caught) => caught,
            );
            expect(error).toBeInstanceOf(HttpException);
            expect(error.getStatus()).toBe(503);
            expect(error.getResponse()).toEqual({
                statusCode: 503,
                errorCode: EImporterErrorCode.PROVIDER_UNAVAILABLE,
                message: "The provider is unavailable. Try again later.",
            });
        },
    );

    it("keeps the raw transient Xbox unavailable outcome for background sync", async () => {
        const failure = new ProviderSyncError(
            "unavailable",
            "Timeout acquiring Xbox token refresh lock",
        );
        const service = buildImporterService({
            xbox: {
                getAllGames: jest.fn().mockRejectedValue(failure),
            },
        });
        await expect(
            service.findUnprocessedCandidates(
                "user",
                EImporterSource.XBOX,
                false,
            ),
        ).rejects.toBe(failure);
        const httpError = await service
            .findUnprocessedCandidates("user", EImporterSource.XBOX)
            .catch((caught) => caught);
        expect(httpError).toBeInstanceOf(HttpException);
        expect(httpError.getStatus()).toBe(503);
        expect(httpError.getResponse()).toMatchObject({
            statusCode: 503,
            errorCode: EImporterErrorCode.PROVIDER_UNAVAILABLE,
        });
    });
});

describe("importer entries with summary", () => {
    const candidates = [
        {
            id: 1,
            gameId: 10,
            name: "Alpha",
            playtimeMinutes: 100,
            lastPlayedAt: "2024-01-01T00:00:00.000Z",
        },
        {
            id: 2,
            gameId: 20,
            name: "Beta",
            playtimeMinutes: 50,
            lastPlayedAt: "2024-02-01T00:00:00.000Z",
        },
        { id: 3, gameId: 30, name: "Gamma" },
        { id: 4, gameId: 40, name: "Delta" },
        { id: 5, gameId: 50, name: "Echo" },
        {
            id: 6,
            gameId: 50,
            name: "Echo Deluxe",
            playtimeMinutes: 25,
            lastPlayedAt: "2024-03-01T00:00:00.000Z",
        },
        { id: 7, gameId: 60, name: "Foxtrot" },
    ];
    const build = () => {
        const registry = new ConnectionProviderRegistry();
        const service = buildImporterService({
            registry,
            processed: {
                findBy: jest
                    .fn()
                    .mockResolvedValue([
                        { gameExternalGameId: 1 },
                        { gameExternalGameId: 2 },
                        { gameExternalGameId: 7 },
                    ]),
            } as any,
            ignored: {
                findBy: jest
                    .fn()
                    .mockResolvedValue([{ gameExternalGameId: 3 }]),
            } as any,
            collection: {
                find: jest.fn().mockResolvedValue([{ gameId: 10 }]),
            } as any,
            games: {
                find: jest.fn(async ({ where }: any) =>
                    where.id.value.map((id: number) => ({
                        id,
                        cover: null,
                    })),
                ),
            } as any,
        });
        registry.register({
            ...registry.get("steam"),
            syncHandlers: {
                fetchLibraryGames: async () => candidates as any,
            },
        });
        return service;
    };

    it("counts library, available and merges editions before search", async () => {
        const service = build();
        const result = await service.findEntriesWithSummary(
            "user",
            EImporterSource.STEAM,
            {},
        );
        expect(result.summary).toEqual({
            totalFound: 3,
            inLibraryCount: 1,
            availableCount: 2,
            hasPlaytime: true,
        });
        expect(result.data.map((item) => item.id)).toEqual([1, 5, 4]);
        expect(result.data[0]).toMatchObject({
            isInLibrary: true,
            game: { cover: null },
        });
        expect(result.data[1]).toMatchObject({
            playtimeMinutes: 25,
            lastPlayedAt: "2024-03-01T00:00:00.000Z",
            isInLibrary: false,
        });
    });

    it("keeps summary counts when the library filter hides entries", async () => {
        const service = build();
        const result = await service.findEntriesWithSummary(
            "user",
            EImporterSource.STEAM,
            { excludeInLibrary: true },
        );
        expect(result.summary).toMatchObject({
            totalFound: 3,
            inLibraryCount: 1,
            availableCount: 2,
        });
        expect(result.data.map((item) => item.id)).toEqual([5, 4]);
    });

    it("returns an empty page with zero pages when nothing is left to import", async () => {
        const registry = new ConnectionProviderRegistry();
        const service = buildImporterService({ registry });
        registry.register({
            ...registry.get("steam"),
            syncHandlers: { fetchLibraryGames: async () => [] },
        });
        const result = await service.findEntriesWithSummary(
            "user",
            EImporterSource.STEAM,
            {},
        );
        expect(result).toMatchObject({
            data: [],
            pagination: {
                totalItems: 0,
                totalPages: 0,
                hasNextPage: false,
            },
            summary: {
                totalFound: 0,
                inLibraryCount: 0,
                availableCount: 0,
                hasPlaytime: false,
            },
        });
    });
});

describe("importer ordering", () => {
    const candidates = [
        {
            id: 1,
            gameId: 10,
            name: "Aaa",
            playtimeMinutes: 10,
            lastPlayedAt: "2024-03-01T00:00:00.000Z",
        },
        {
            id: 2,
            gameId: 20,
            name: "Bbb",
            playtimeMinutes: 100,
            lastPlayedAt: "2024-01-01T00:00:00.000Z",
        },
        {
            id: 3,
            gameId: 30,
            name: "Ccc",
            playtimeMinutes: 50,
            lastPlayedAt: "2024-06-01T00:00:00.000Z",
        },
        {
            id: 4,
            gameId: 40,
            name: "Ddd",
            lastPlayedAt: "2024-02-01T00:00:00.000Z",
        },
    ];
    const ids = async (dto: {
        orderBy?: EImporterOrderBy;
    }): Promise<number[]> => {
        const registry = new ConnectionProviderRegistry();
        const service = buildImporterService({ registry });
        registry.register({
            ...registry.get("steam"),
            syncHandlers: {
                fetchLibraryGames: async () => candidates as any,
            },
        });
        const result = await service.findEntriesWithSummary(
            "user",
            EImporterSource.STEAM,
            dto,
        );
        return result.data.map((item) => item.id);
    };

    it("defaults to playtime when the source exposes it", async () => {
        expect(await ids({})).toEqual([2, 3, 1, 4]);
    });

    it("sorts by last played", async () => {
        expect(await ids({ orderBy: EImporterOrderBy.LAST_PLAYED })).toEqual([
            3, 1, 4, 2,
        ]);
    });

    it("sorts by name", async () => {
        expect(await ids({ orderBy: EImporterOrderBy.NAME })).toEqual([
            1, 2, 3, 4,
        ]);
    });
});

describe("batch import exclusions", () => {
    it("excludes an excluded candidate and its sibling editions", async () => {
        const candidates = [
            { id: 1, gameId: 10, uid: "a" },
            { id: 2, gameId: 10, uid: "b" },
            { id: 3, gameId: 20, uid: "c" },
            { id: 4, gameId: 30, uid: "d" },
        ];
        const service = new ImporterBatchImportService(
            {
                findProviderSnapshot: jest.fn().mockResolvedValue({
                    connection: {
                        id: 1,
                        sourceUserId: "account",
                        type: EConnectionType.STEAM,
                    },
                    candidates,
                }),
                getProcessedEntries: jest.fn().mockResolvedValue([]),
                validateCandidateIds: jest.fn(),
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        const commit = jest.fn().mockResolvedValue({
            entryIds: [],
            skippedCount: 0,
        });
        (service as any).commit = commit;
        await service.import("user", EImporterSource.STEAM, {
            importAll: true,
            excludeExternalGameIds: [1],
            status: CollectionEntryStatus.PLANNED,
        });
        expect(
            commit.mock.calls[0][2].map((candidate: any) => candidate.id),
        ).toEqual([3, 4]);
    });
});

describe("changeStatusBatch applyToAll", () => {
    it("skips excluded games, their siblings, marked entries and library games", async () => {
        const candidates = [
            { id: 1, gameId: 10 },
            { id: 2, gameId: 20 },
            { id: 3, gameId: 30 },
            { id: 6, gameId: 30 },
            { id: 4, gameId: 40 },
            { id: 5, gameId: 50 },
        ];
        const service = buildImporterService({
            processed: {
                findBy: jest
                    .fn()
                    .mockResolvedValue([{ gameExternalGameId: 2 }]),
            } as any,
            ignored: { findBy: jest.fn().mockResolvedValue([]) } as any,
            collection: {
                find: jest.fn().mockResolvedValue([{ gameId: 40 }]),
            } as any,
        });
        const connection = {
            id: 7,
            sourceUserId: "account",
            type: EConnectionType.STEAM,
        };
        (service as any).findProviderSnapshot = jest
            .fn()
            .mockResolvedValue({ connection, candidates });
        const commit = jest.fn().mockResolvedValue(undefined);
        (service as any).commitStatusBatch = commit;
        await service.changeStatusBatch("user", {
            source: EImporterSource.STEAM,
            applyToAll: true,
            excludeExternalGameIds: [3],
            status: "ignored",
        });
        expect(
            commit.mock.calls[0][2].map((candidate: any) => candidate.id),
        ).toEqual([1, 5]);
    });
});

describe("importer candidate snapshot cache", () => {
    const candidates = [
        { id: 1, gameId: 10, name: "Alpha", playtimeMinutes: 5 },
        { id: 2, gameId: 20, name: "Bravo", playtimeMinutes: 3 },
    ];
    const build = (
        fetchLibraryGames: jest.Mock,
        sourceUserIds: string[] = ["source-user"],
    ) => {
        const registry = new ConnectionProviderRegistry();
        let call = 0;
        const service = buildImporterService({
            registry,
            connections: {
                findOneByUserIdAndTypeOrFail: async (
                    _userId: string,
                    type: string,
                ) => ({
                    id: 1,
                    type,
                    sourceUserId:
                        sourceUserIds[
                            Math.min(call++, sourceUserIds.length - 1)
                        ],
                }),
            } as any,
        });
        registry.register({
            ...registry.get("steam"),
            syncHandlers: { fetchLibraryGames },
        });
        return service;
    };

    it("matches the provider library once for concurrent and follow-up pages", async () => {
        const fetchLibraryGames = jest.fn(async () => candidates as any);
        const service = build(fetchLibraryGames);
        const [first, second] = await Promise.all([
            service.findEntriesWithSummary("user", EImporterSource.STEAM, {
                limit: 1,
                offset: 0,
            }),
            service.findEntriesWithSummary("user", EImporterSource.STEAM, {
                limit: 1,
                offset: 1,
            }),
        ]);
        await service.findEntriesWithSummary("user", EImporterSource.STEAM, {
            limit: 1,
            offset: 0,
        });
        expect(fetchLibraryGames).toHaveBeenCalledTimes(1);
        expect(fetchLibraryGames).toHaveBeenCalledWith(
            "user",
            true,
            "source-user",
        );
        expect(first.data.map((item) => item.id)).toEqual([1]);
        expect(second.data.map((item) => item.id)).toEqual([2]);
    });

    it("does not cache provider failures", async () => {
        const fetchLibraryGames = jest
            .fn()
            .mockRejectedValueOnce(new Error("provider down"))
            .mockResolvedValue(candidates);
        const service = build(fetchLibraryGames);
        await expect(
            service.findEntriesWithSummary("user", EImporterSource.STEAM, {}),
        ).rejects.toThrow("provider down");
        const result = await service.findEntriesWithSummary(
            "user",
            EImporterSource.STEAM,
            {},
        );
        expect(result.summary?.totalFound).toBe(2);
        expect(fetchLibraryGames).toHaveBeenCalledTimes(2);
    });

    it("re-matches when the connected account changes", async () => {
        const fetchLibraryGames = jest.fn(async () => candidates as any);
        const service = build(fetchLibraryGames, ["account-a", "account-b"]);
        await service.findEntriesWithSummary("user", EImporterSource.STEAM, {});
        await service.findEntriesWithSummary("user", EImporterSource.STEAM, {});
        expect(fetchLibraryGames).toHaveBeenCalledTimes(2);
        expect(fetchLibraryGames).toHaveBeenLastCalledWith(
            "user",
            true,
            "account-b",
        );
    });
});
