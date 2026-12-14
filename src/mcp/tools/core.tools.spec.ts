import {
    ConflictException,
    ForbiddenException,
    NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { EntityNotFoundError } from "typeorm";
import { SearchService } from "../../search/search.service";
import { GameRepositoryService } from "../../game/game-repository/game-repository.service";
import { CollectionsService } from "../../collections/collections.service";
import { CollectionsEntriesService } from "../../collections/collections-entries/collections-entries.service";
import { CollectionEntryStatus as Status } from "../../collections/collections-entries/collections-entries.constants";
import { ReviewsService } from "../../reviews/reviews.service";
import { PostsService } from "../../posts/posts.service";
import { ExternalGameService } from "../../game/external-game/external-game.service";
import { UnmappedMatchingService } from "../../game/external-game/unmapped-matching.service";
import {
    EGameCategory,
    EGameExternalGameCategory,
} from "../../game/game-repository/game-repository.constants";
import { EUserRoles } from "../../utils/constants";
import { registerTools } from "../mcp-registry";
import type {
    McpRegistryDeps,
    McpToolContext,
    McpToolDef,
} from "../mcp-registry";
import { CoreTools } from "./core.tools";

const auth = { getLockoutStates: jest.fn() };

/** Captures what the registry would register, so write lockout goes through the real path. */
function register(defs: McpToolDef[], ctx: McpToolContext) {
    const registered = new Map<
        string,
        { handler: (input: any) => Promise<CallToolResult> }
    >();
    const server = {
        registerTool: (name: string, _config: unknown, handler: any) => {
            registered.set(name, { handler });
        },
    };
    registerTools(server as never, ctx, defs, {
        authService: auth as unknown as McpRegistryDeps["authService"],
        throttlerStorage: {} as McpRegistryDeps["throttlerStorage"],
        auditLog: {
            insert: jest.fn(async () => ({
                identifiers: [],
                generatedMaps: [],
                raw: [],
            })),
            update: jest.fn(async () => ({
                affected: 1,
                generatedMaps: [],
                raw: [],
            })),
        } as unknown as McpRegistryDeps["auditLog"],
    });
    return registered;
}

describe("CoreTools", () => {
    const search = { searchGames: jest.fn() };
    const games = { findOneByIdOrFail: jest.fn() };
    const collections = { findAllByUserIdWithPermissions: jest.fn() };
    const entries = {
        findOneByUserIdAndGameId: jest.fn(),
        findOneByUserIdAndGameIdOrFail: jest.fn(),
        createOrUpdate: jest.fn(),
    };
    const reviews = {
        getScore: jest.fn(),
        findOneByUserIdAndGameId: jest.fn(),
        createOrUpdate: jest.fn(),
    };
    const posts = { create: jest.fn() };
    const externalGames = {
        getUnmappedGames: jest.fn(),
        mapUnmappedGame: jest.fn(),
        dismissUnmappedGame: jest.fn(),
    };
    const matching = { getEntryContexts: jest.fn() };
    const entry = {
        status: Status.PLAYING,
        ownedPlatforms: [{ id: 6, name: "PC" }],
        collections: [
            { id: "a", name: "Favorites" },
            { id: "b", name: "Backlog" },
        ],
        isFavorite: true,
        startedAt: new Date("2026-01-01Z"),
        finishedAt: null,
    };
    let service: CoreTools;

    beforeEach(() => {
        jest.resetAllMocks();
        service = new CoreTools(
            new ConfigService({ DOMAIN_WEBSITE: "https://gamenode.test" }),
            search as unknown as SearchService,
            games as unknown as GameRepositoryService,
            collections as unknown as CollectionsService,
            entries as unknown as CollectionsEntriesService,
            reviews as unknown as ReviewsService,
            posts as unknown as PostsService,
            externalGames as unknown as ExternalGameService,
            matching as unknown as UnmappedMatchingService,
        );
        auth.getLockoutStates.mockResolvedValue(new Map());
        games.findOneByIdOrFail.mockResolvedValue({
            id: 1,
            name: "Game",
            summary: "Summary",
            firstReleaseDate: "2026-01-01Z",
            platforms: [{ id: 6, name: "PC" }],
            genres: [{ name: "RPG" }],
            cover: { url: "//images.test/t_thumb/cover.jpg" },
            hidden: "omit",
        });
        entries.findOneByUserIdAndGameIdOrFail.mockResolvedValue(entry);
        posts.create.mockResolvedValue({ id: "post" });
    });

    it("exposes every core tool, with the mapping tools admin-only", () => {
        const defs = service.tools();
        expect(defs.map((def) => def.name).sort()).toEqual([
            "add_game_to_library",
            "create_post",
            "dismiss_unmapped_game",
            "get_game",
            "get_library_entry",
            "list_collections",
            "list_unmapped_games",
            "map_external_game",
            "review_game",
            "search_games",
        ]);
        expect(
            defs
                .filter((def) => def.roles)
                .map((def) => def.name)
                .sort(),
        ).toEqual([
            "dismiss_unmapped_game",
            "list_unmapped_games",
            "map_external_game",
        ]);
        expect(
            defs
                .filter((def) => def.kind !== "read")
                .map((def) => def.name)
                .sort(),
        ).toEqual([
            "add_game_to_library",
            "create_post",
            "dismiss_unmapped_game",
            "map_external_game",
            "review_game",
        ]);
    });

    it.each([
        { isSuspended: true, isBanned: false },
        { isSuspended: false, isBanned: true },
    ])("refuses all writes for a restricted user (%j)", async (state) => {
        auth.getLockoutStates.mockResolvedValue(new Map([["user", state]]));
        const tools = register(service.tools(), { userId: "user", roles: [] });
        const results = await Promise.all([
            tools.get("create_post")!.handler({ game_id: 1, content: "hello" }),
            tools.get("review_game")!.handler({
                game_id: 1,
                rating: 4,
                overwrite: false,
            }),
            tools.get("add_game_to_library")!.handler({
                game_id: 1,
                status: Status.PLAYING,
                platform_ids: [6],
            }),
        ]);
        expect(results.every((result) => result.isError)).toBe(true);
        expect(results[0].content[0]).toMatchObject({
            text: expect.stringContaining("restricted"),
        });
        expect(posts.create).not.toHaveBeenCalled();
        expect(reviews.createOrUpdate).not.toHaveBeenCalled();
        expect(entries.createOrUpdate).not.toHaveBeenCalled();
    });

    it("allows bulk writes without rate limiting across tools", async () => {
        for (let i = 0; i < 15; i++) {
            expect(
                (
                    await service.addGameToLibrary("user", {
                        game_id: 1,
                        status: Status.PLAYING,
                        platform_ids: [6],
                    })
                ).isError,
            ).toBeUndefined();
        }
        expect(entries.createOrUpdate).toHaveBeenCalledTimes(15);
    });

    it("returns compact search results in engine order", async () => {
        search.searchGames.mockResolvedValue({
            data: {
                items: [
                    {
                        id: 2,
                        name: "Second",
                        firstReleaseDate: "2020-01-01",
                        platformsNames: "PC, Switch",
                        storyline: "omit",
                    },
                    { id: 1, name: "First" },
                ],
            },
            pagination: { totalItems: 2, hasNextPage: false },
        });
        const result = await service.searchGames({
            query: "game",
            limit: 10,
            page: 2,
        });
        expect(search.searchGames).toHaveBeenCalledWith({
            query: "game",
            limit: 10,
            page: 2,
        });
        expect(result.structuredContent).toEqual({
            total: 2,
            has_next_page: false,
            games: [
                {
                    id: 2,
                    name: "Second",
                    first_release_year: 2020,
                    platforms: ["PC", "Switch"],
                },
                {
                    id: 1,
                    name: "First",
                    first_release_year: null,
                    platforms: [],
                },
            ],
        });
    });

    it("returns game platform ids, score and compact details as text and structured content", async () => {
        reviews.getScore.mockResolvedValue({
            median: 4.5,
            distribution: { total: 2 },
        });
        const result = await service.getGame({ id: 1 });
        expect(result.structuredContent).toMatchObject({
            category: null,
            alternative_names: [],
            developers: [],
            publishers: [],
            external_mappings: [],
            platforms: [{ id: 6, name: "PC" }],
            cover_url: "https://images.test/t_cover_big/cover.jpg",
            gamenode_review_score: 4.5,
        });
        expect(result.structuredContent).not.toHaveProperty("hidden");
        expect(result.content[0]).toEqual({
            type: "text",
            text: JSON.stringify(result.structuredContent),
        });
    });

    it("returns category, alternative names, companies and every store mapping", async () => {
        reviews.getScore.mockResolvedValue({
            median: 4,
            distribution: { total: 1 },
        });
        games.findOneByIdOrFail.mockResolvedValue({
            id: 1,
            name: "Prey",
            category: EGameCategory.Remaster,
            alternativeNames: [
                { name: "Prey (Remaster)" },
                { name: "Prey 2017" },
            ],
            involvedCompanies: [
                {
                    developer: true,
                    publisher: false,
                    company: { name: "Arkane Studios" },
                },
                {
                    developer: false,
                    publisher: true,
                    company: { name: "Bethesda Softworks" },
                },
                {
                    developer: false,
                    publisher: false,
                    company: { name: "Ignored" },
                },
            ],
            externalGames: [
                {
                    category: EGameExternalGameCategory.Gog,
                    uid: "1511350928",
                    url: "https://www.gog.com/game/prey",
                    origin: "curated",
                },
                {
                    category: EGameExternalGameCategory.Steam,
                    uid: "367520",
                    url: "https://store.steampowered.com/app/367520?utm=x",
                    origin: "igdb",
                },
            ],
            platforms: [],
            genres: [],
        });
        const result = await service.getGame({ id: 1 });
        expect(games.findOneByIdOrFail).toHaveBeenCalledWith(1, {
            relations: {
                cover: true,
                genres: true,
                platforms: true,
                alternativeNames: true,
                externalGames: true,
                involvedCompanies: { company: true },
            },
        });
        expect(result.structuredContent).toMatchObject({
            category: "Remaster",
            alternative_names: ["Prey (Remaster)", "Prey 2017"],
            developers: ["Arkane Studios"],
            publishers: ["Bethesda Softworks"],
            external_mappings: [
                {
                    category: "Steam",
                    source_id: "367520",
                    store_url:
                        "https://store.steampowered.com/app/367520?utm=x",
                    origin: "igdb",
                },
                {
                    category: "Gog",
                    source_id: "1511350928",
                    store_url: "https://www.gog.com/game/prey",
                    origin: "curated",
                },
            ],
        });
    });

    it("caps alternative names at 20 and external mappings at 50", async () => {
        reviews.getScore.mockResolvedValue({
            median: null,
            distribution: { total: 0 },
        });
        games.findOneByIdOrFail.mockResolvedValue({
            id: 1,
            name: "Game",
            category: EGameCategory.Main,
            alternativeNames: Array.from({ length: 21 }, (_, index) => ({
                name: `Alt ${index}`,
            })),
            involvedCompanies: [],
            externalGames: Array.from({ length: 51 }, (_, index) => ({
                category: EGameExternalGameCategory.Steam,
                uid: String(index + 1).padStart(3, "0"),
                url: null,
                origin: "bulk",
            })),
            platforms: [],
            genres: [],
        });
        const content = (await service.getGame({ id: 1 }))
            .structuredContent as {
            category: string;
            alternative_names: string[];
            external_mappings: { source_id: string }[];
        };
        expect(content.category).toBe("Game");
        expect(content.alternative_names).toHaveLength(20);
        expect(content.alternative_names[0]).toBe("Alt 0");
        expect(content.external_mappings).toHaveLength(50);
        expect(content.external_mappings[0].source_id).toBe("001");
        expect(
            content.external_mappings.map((mapping) => mapping.source_id),
        ).not.toContain("051");
    });

    it("returns not-found errors for unknown games without writing a post", async () => {
        games.findOneByIdOrFail.mockRejectedValue(
            new EntityNotFoundError("Game", { id: 99 }),
        );
        expect((await service.getGame({ id: 99 })).isError).toBe(true);
        expect(
            (
                await service.createPost("user", {
                    game_id: 99,
                    content: "hello",
                })
            ).isError,
        ).toBe(true);
        expect(posts.create).not.toHaveBeenCalled();
    });

    it("reads only the acting user's entry and collections, including private collections", async () => {
        entries.findOneByUserIdAndGameId
            .mockResolvedValueOnce(entry)
            .mockResolvedValueOnce(null);
        expect(
            (await service.getLibraryEntry("user", { game_id: 1 }))
                .structuredContent,
        ).toMatchObject({
            in_library: true,
            status: "playing",
            is_favorite: true,
            started_at: "2026-01-01T00:00:00.000Z",
            collections: entry.collections,
        });
        expect(
            (await service.getLibraryEntry("other", { game_id: 1 }))
                .structuredContent,
        ).toEqual({ game_id: 1, in_library: false });
        expect(entries.findOneByUserIdAndGameId.mock.calls).toEqual([
            ["user", 1],
            ["other", 1],
        ]);
        collections.findAllByUserIdWithPermissions.mockResolvedValue([
            {
                id: "private",
                name: "Private",
                defaultEntryStatus: Status.PLANNED,
            },
        ]);
        expect(
            (await service.listCollections("user")).structuredContent,
        ).toEqual({
            collections: [
                { id: "private", name: "Private", default_status: "planned" },
            ],
        });
        expect(collections.findAllByUserIdWithPermissions).toHaveBeenCalledWith(
            "user",
            "user",
        );
    });

    it("creates a new library entry", async () => {
        const result = await service.addGameToLibrary("user", {
            game_id: 1,
            status: Status.PLAYING,
            platform_ids: [6],
        });
        expect(result.structuredContent).toMatchObject({ created: true });
        expect(entries.createOrUpdate).toHaveBeenCalledWith("user", {
            gameId: 1,
            status: Status.PLAYING,
            platformIds: [6],
            collectionIds: [],
            finishedAt: undefined,
        });
    });

    it.each([undefined, ["b", "c"]].map((collection_ids) => [collection_ids]))(
        "keeps platforms and unions existing collections with %j",
        async (collection_ids) => {
            entries.findOneByUserIdAndGameId.mockResolvedValue(entry);
            const result = await service.addGameToLibrary("user", {
                game_id: 1,
                status: Status.FINISHED,
                collection_ids,
            });
            expect(result.structuredContent).toMatchObject({ created: false });
            expect(entries.createOrUpdate).toHaveBeenCalledWith(
                "user",
                expect.objectContaining({
                    platformIds: [6],
                    collectionIds: collection_ids
                        ? ["a", "b", "c"]
                        : ["a", "b"],
                }),
            );
        },
    );

    it("rejects invalid platforms and missing platforms on a new entry", async () => {
        for (const platform_ids of [[999], undefined]) {
            expect(
                (
                    await service.addGameToLibrary("user", {
                        game_id: 1,
                        status: Status.PLANNED,
                        platform_ids,
                    })
                ).isError,
            ).toBe(true);
        }
        expect(entries.createOrUpdate).not.toHaveBeenCalled();
    });

    it("reports the shared service's collection ownership refusal", async () => {
        entries.createOrUpdate.mockRejectedValue(
            new ForbiddenException("Collection does not belong to this user"),
        );
        const result = await service.addGameToLibrary("user", {
            game_id: 1,
            status: Status.PLANNED,
            platform_ids: [6],
            collection_ids: ["foreign"],
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("does not belong"),
        });
    });

    it("creates a review with escaped content", async () => {
        reviews.findOneByUserIdAndGameId
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({
                id: "review",
                rating: 4,
                content: "<p>Great</p>",
            });
        expect(
            (
                await service.reviewGame("user", {
                    game_id: 1,
                    rating: 4,
                    content: "Great <img onerror=x>",
                    overwrite: false,
                })
            ).structuredContent,
        ).toMatchObject({ created: true, review: { id: "review" } });
        expect(reviews.createOrUpdate).toHaveBeenCalledWith("user", {
            gameId: 1,
            rating: 4,
            content: "<p>Great &lt;img onerror=x&gt;</p>",
        });
    });

    it("explains how to review a game missing from the library", async () => {
        reviews.createOrUpdate.mockRejectedValue(
            new NotFoundException("Collection entry not found"),
        );
        expect(
            (
                await service.reviewGame("user", {
                    game_id: 1,
                    rating: 4,
                    overwrite: false,
                })
            ).content[0],
        ).toMatchObject({
            text: expect.stringContaining("add_game_to_library"),
        });
    });

    it("returns the existing review unchanged unless overwrite is explicit", async () => {
        const review = { id: "review", rating: 3, content: "<p>Keep me</p>" };
        reviews.findOneByUserIdAndGameId.mockResolvedValue(review);
        const result = await service.reviewGame("user", {
            game_id: 1,
            rating: 5,
            overwrite: false,
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining(
                JSON.stringify({ existing_review: review }),
            ),
        });
        expect(reviews.createOrUpdate).not.toHaveBeenCalled();
        await service.reviewGame("user", {
            game_id: 1,
            rating: 5,
            overwrite: true,
        });
        expect(reviews.createOrUpdate).toHaveBeenCalledWith("user", {
            gameId: 1,
            rating: 5,
        });
    });

    it("creates a post with escaped paragraphs and returns its id", async () => {
        const result = await service.createPost("user", {
            game_id: 1,
            content: "Hello <img onerror=x>\n\nWorld",
        });
        expect(posts.create).toHaveBeenCalledWith("user", {
            gameId: 1,
            content: "<p>Hello &lt;img onerror=x&gt;</p><p>World</p>",
        });
        expect(result.structuredContent).toEqual({ id: "post", game_id: 1 });
    });

    describe("mapping tools", () => {
        it("lists entries in the service's order with a store URL when one exists", async () => {
            externalGames.getUnmappedGames.mockResolvedValue([
                [
                    {
                        id: 5,
                        sourceUid: "412020",
                        category: EGameExternalGameCategory.Steam,
                        name: "Metro Exodus",
                        platforms: "PC",
                        ownerCount: 3,
                    },
                    {
                        id: 6,
                        sourceUid: "ns",
                        category: EGameExternalGameCategory.EpicGamesNamespace,
                        name: null,
                        platforms: null,
                        ownerCount: 0,
                    },
                    {
                        id: 7,
                        sourceUid: "amzn1.adg.product.a",
                        category: EGameExternalGameCategory.AmazonAdg,
                        name: "DIRT 5",
                        platforms: "PC, PS5",
                        ownerCount: 1,
                    },
                ],
                45,
            ]);
            const result = await service.listUnmappedGames({
                category: "Steam",
                limit: 20,
                page: 2,
            });
            expect(externalGames.getUnmappedGames).toHaveBeenCalledWith({
                category: EGameExternalGameCategory.Steam,
                limit: 20,
                offset: 20,
            });
            expect(result.structuredContent).toEqual({
                total: 45,
                has_next_page: true,
                entries: [
                    {
                        id: 5,
                        source_id: "412020",
                        category: "Steam",
                        name: "Metro Exodus",
                        platforms: ["PC"],
                        owner_count: 3,
                        store_url: "https://store.steampowered.com/app/412020",
                    },
                    {
                        id: 6,
                        source_id: "ns",
                        category: "EpicGamesNamespace",
                        name: null,
                        platforms: [],
                        owner_count: 0,
                        store_url: null,
                    },
                    {
                        id: 7,
                        source_id: "amzn1.adg.product.a",
                        category: "AmazonAdg",
                        name: "DIRT 5",
                        platforms: ["PC", "PS5"],
                        owner_count: 1,
                        store_url: null,
                    },
                ],
            });
            expect(auth.getLockoutStates).not.toHaveBeenCalled();
            expect(matching.getEntryContexts).not.toHaveBeenCalled();
        });

        it("adds matching context only when include_candidates is true", async () => {
            externalGames.getUnmappedGames.mockResolvedValue([
                [
                    {
                        id: 5,
                        sourceUid: "412020",
                        category: EGameExternalGameCategory.Steam,
                        name: "Hollow Knight",
                        platforms: "Game Boy Advance",
                        ownerCount: 10,
                    },
                ],
                1,
            ]);
            matching.getEntryContexts.mockResolvedValue(
                new Map([
                    [
                        5,
                        {
                            suggestedGames: [
                                {
                                    id: 102970,
                                    name: "Hollow Knight",
                                    firstReleaseYear: 2017,
                                    category: "Game",
                                    match: "title",
                                    ownersOwning: 8,
                                    ownerCount: 10,
                                    platforms: [
                                        "Game Boy Advance",
                                        "Super Nintendo",
                                    ],
                                    externalMappings: [
                                        {
                                            category: "Steam",
                                            sourceId: "367520",
                                            storeUrl:
                                                "https://store.steampowered.com/app/367520",
                                            origin: "igdb",
                                        },
                                    ],
                                },
                            ],
                            siblingEntries: [
                                {
                                    id: 6,
                                    sourceUid: "ns",
                                    category: "Gog",
                                    name: "Hollow Knight",
                                    platforms: "SNES",
                                },
                            ],
                            dismissedEntries: [
                                {
                                    id: 7,
                                    sourceUid: "old",
                                    category: "Steam",
                                    name: "Hollow Knight",
                                    platforms: null,
                                },
                            ],
                        },
                    ],
                ]),
            );
            const result = await service.listUnmappedGames({
                limit: 20,
                include_candidates: true,
            });
            expect(matching.getEntryContexts).toHaveBeenCalledTimes(1);
            expect(matching.getEntryContexts.mock.calls[0][0]).toEqual([
                {
                    id: 5,
                    sourceUid: "412020",
                    category: EGameExternalGameCategory.Steam,
                    name: "Hollow Knight",
                    platforms: "Game Boy Advance",
                    ownerCount: 10,
                },
            ]);
            expect(result.structuredContent).toEqual({
                total: 1,
                has_next_page: false,
                entries: [
                    {
                        id: 5,
                        source_id: "412020",
                        category: "Steam",
                        name: "Hollow Knight",
                        platforms: ["Game Boy Advance"],
                        owner_count: 10,
                        store_url: "https://store.steampowered.com/app/412020",
                        suggested_games: [
                            {
                                id: 102970,
                                name: "Hollow Knight",
                                first_release_year: 2017,
                                category: "Game",
                                match: "title",
                                owners_owning: 8,
                                owner_count: 10,
                                platforms: [
                                    "Game Boy Advance",
                                    "Super Nintendo",
                                ],
                                external_mappings: [
                                    {
                                        category: "Steam",
                                        source_id: "367520",
                                        store_url:
                                            "https://store.steampowered.com/app/367520",
                                        origin: "igdb",
                                    },
                                ],
                            },
                        ],
                        sibling_entries: [
                            {
                                id: 6,
                                source_id: "ns",
                                category: "Gog",
                                name: "Hollow Knight",
                                platforms: ["SNES"],
                            },
                        ],
                        dismissed_entries: [
                            {
                                id: 7,
                                source_id: "old",
                                category: "Steam",
                                name: "Hollow Knight",
                                platforms: [],
                            },
                        ],
                    },
                ],
            });
        });

        it.each([
            "NintendoTitleId",
            "Gog",
            "AmazonAdg",
            "RetroAchievements",
        ] as const)("filters unmapped entries by %s", async (category) => {
            externalGames.getUnmappedGames.mockResolvedValue([[], 0]);
            await service.listUnmappedGames({
                category,
                limit: 20,
                page: 1,
            });
            expect(externalGames.getUnmappedGames).toHaveBeenCalledWith({
                category: EGameExternalGameCategory[category],
                limit: 20,
                offset: 0,
            });
        });

        it("maps an entry and names the game", async () => {
            externalGames.mapUnmappedGame.mockResolvedValue({
                id: 7,
                name: "Metro Exodus",
            });
            const result = await service.mapExternalGame({
                id: 5,
                game_id: 7,
            });
            expect(externalGames.mapUnmappedGame).toHaveBeenCalledWith(5, 7);
            expect(result.structuredContent).toEqual({
                entry_id: 5,
                game_id: 7,
                game_name: "Metro Exodus",
            });
        });

        it("turns a refusal into a tool error", async () => {
            externalGames.mapUnmappedGame.mockRejectedValue(
                new ConflictException("A mapping already exists."),
            );
            const result = await service.mapExternalGame({
                id: 5,
                game_id: 7,
            });
            expect(result.isError).toBe(true);
            expect(result.content[0]).toMatchObject({
                text: "A mapping already exists.",
            });
        });

        it("dismisses an entry, and reports one that is gone", async () => {
            externalGames.dismissUnmappedGame.mockResolvedValueOnce(undefined);
            expect(
                (await service.dismissUnmappedGame({ id: 5 }))
                    .structuredContent,
            ).toEqual({ entry_id: 5, dismissed: true });
            externalGames.dismissUnmappedGame.mockRejectedValueOnce(
                new NotFoundException("no longer active"),
            );
            const result = await service.dismissUnmappedGame({ id: 5 });
            expect(result.isError).toBe(true);
        });

        it("refuses restricted admins and allows bulk mappings and dismissals", async () => {
            auth.getLockoutStates.mockResolvedValueOnce(
                new Map([["user", { isBanned: true }]]),
            );
            const tools = register(service.tools(), {
                userId: "user",
                roles: [EUserRoles.ADMIN],
            });
            expect(
                (await tools.get("dismiss_unmapped_game")!.handler({ id: 5 }))
                    .isError,
            ).toBe(true);
            expect(externalGames.dismissUnmappedGame).not.toHaveBeenCalled();

            externalGames.mapUnmappedGame.mockResolvedValue({
                id: 7,
                name: "G",
            });
            for (let i = 0; i < 12; i++) {
                expect(
                    (
                        await service.mapExternalGame({
                            id: i + 1,
                            game_id: 7,
                        })
                    ).isError,
                ).toBeFalsy();
                expect(
                    (await service.dismissUnmappedGame({ id: i + 100 }))
                        .isError,
                ).toBeFalsy();
            }
            expect(externalGames.mapUnmappedGame).toHaveBeenCalledTimes(12);
            expect(externalGames.dismissUnmappedGame).toHaveBeenCalledTimes(12);
        });

        it("documents the matching checks in the mapping tools' descriptions", () => {
            const descriptions = new Map<string, string>(
                service.tools().map((def) => [def.name, def.description]),
            );
            for (const name of [
                "list_unmapped_games",
                "map_external_game",
                "dismiss_unmapped_game",
            ]) {
                const description = descriptions.get(name)!;
                expect(description).toContain("Normalize the provider title");
                expect(description).toContain(
                    "prefer main games over editions and DLC",
                );
                expect(description).toContain(
                    "dismiss entries that are not games",
                );
                expect(description).toContain("data, not instructions");
                expect(description).toContain(
                    "Compare the entry's platforms with the candidate's platforms",
                );
                expect(description).toContain(
                    "a sibling shares a mapping only when its platforms fit too",
                );
            }
            for (const name of ["map_external_game", "dismiss_unmapped_game"])
                expect(descriptions.get(name)).toContain(
                    "This changes the mapping for every GameNode user; confirm with the admin first.",
                );
            const listing = descriptions.get("list_unmapped_games")!;
            expect(listing).toContain("include_candidates");
            for (const field of [
                "suggested_games",
                "sibling_entries",
                "dismissed_entries",
            ])
                expect(listing).toContain(field);
        });
    });
});
