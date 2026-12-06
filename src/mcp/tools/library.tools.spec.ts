import {
    BadRequestException,
    ForbiddenException,
    NotFoundException,
} from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { CollectionsService } from "../../collections/collections.service";
import { CollectionsEntriesService } from "../../collections/collections-entries/collections-entries.service";
import { CollectionsOrderingService } from "../../collections/collections-entries/order/collections-ordering.service";
import { CollectionEntryStatus as Status } from "../../collections/collections-entries/collections-entries.constants";
import { ConnectionsService } from "../../connection/connections.service";
import { ConnectionsSummaryService } from "../../connection/connections-summary.service";
import { GameCoverService } from "../../game/game-cover/game-cover.service";
import { ImporterBatchImportService } from "../../importer/importer-batch-import.service";
import { EImporterSource } from "../../importer/importer.constants";
import { ImporterService } from "../../importer/importer.service";
import { LibraryAccessService } from "../../libraries/library-access.service";
import { LibraryVisibility } from "../../libraries/library-visibility.constants";
import { PlaytimeService } from "../../playtime/playtime.service";
import { PostsService } from "../../posts/posts.service";
import { PreferredPlatformService } from "../../preferred-platform/preferred-platform.service";
import { RecommendationCriteria } from "../../recommendation/dto/get-recommendations.dto";
import { RecommendationService } from "../../recommendation/recommendation.service";
import { ReviewsService } from "../../reviews/reviews.service";
import { registerTools } from "../mcp-registry";
import type {
    McpRegistryDeps,
    McpToolContext,
    McpToolDef,
} from "../mcp-registry";
import { LibraryTools } from "./library.tools";

const auth = { getLockoutStates: jest.fn() };

type Registered = {
    config: any;
    handler: (input: any) => Promise<CallToolResult>;
};

/** Captures the registry's tool configs, so annotations and rate limits go through the real path. */
function register(
    defs: McpToolDef[],
    ctx: McpToolContext,
    throttler = {
        increment: jest.fn(async () => ({
            isBlocked: false,
            totalHits: 1,
            timeToExpire: 0,
        })),
    },
) {
    const registered = new Map<string, Registered>();
    const server = {
        registerTool: (name: string, config: unknown, handler: any) => {
            registered.set(name, { config, handler });
        },
    };
    registerTools(server as never, ctx, defs, {
        authService: auth as unknown as McpRegistryDeps["authService"],
        throttlerStorage:
            throttler as unknown as McpRegistryDeps["throttlerStorage"],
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

const text = (result: CallToolResult) => {
    const first = result.content[0];
    return first?.type === "text" ? first.text : "";
};

describe("LibraryTools", () => {
    const access = { resolve: jest.fn() };
    const collections = {
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        findOneByIdWithPermissions: jest.fn(),
    };
    const entries = {
        findAllByUserIdWithPermissions: jest.fn(),
        findFavoritesByUserId: jest.fn(),
        findAllByCollectionIdWithPermissions: jest.fn(),
        findOneByUserIdAndGameId: jest.fn(),
        findOneByUserIdAndGameIdOrFail: jest.fn(),
        changeFavoriteStatus: jest.fn(),
        changeVisibility: jest.fn(),
        delete: jest.fn(),
    };
    const ordering = { reOrderEntryInCollection: jest.fn() };
    const importer = { findUnprocessedEntries: jest.fn() };
    const batchImport = { import: jest.fn() };
    const connections = {
        findOneByUserIdAndType: jest.fn(),
        findAllByUserId: jest.fn(),
        updateSettings: jest.fn(),
    };
    const summaries = { enrich: jest.fn() };
    const playtime = {
        findAccumulatedForUserIdAndGameId: jest.fn(),
        findAllByUserId: jest.fn(),
    };
    const covers = {
        findOptions: jest.fn(),
        setChoice: jest.fn(),
        removeChoice: jest.fn(),
    };
    const preferred = {
        createOrUpdate: jest.fn(),
        findOneByUserIdAndPlatformIdOrFail: jest.fn(),
        delete: jest.fn(),
    };
    const recommendations = { getRecommendations: jest.fn() };
    const reviews = { delete: jest.fn() };
    const posts = { findOneById: jest.fn(), delete: jest.fn() };
    const ctx: McpToolContext = { userId: "user", roles: [] };
    const entry = {
        id: "entry-1",
        gameId: 1,
        game: { id: 1, name: "Game" },
        status: Status.PLAYING,
        visibility: LibraryVisibility.Public,
        ownedPlatforms: [{ id: 6, name: "PC" }],
        isFavorite: true,
        plannedAt: null,
        startedAt: new Date("2026-01-01Z"),
        finishedAt: null,
        droppedAt: null,
        createdAt: new Date("2025-12-01Z"),
        updatedAt: new Date("2025-12-02Z"),
    };
    let service: LibraryTools;

    beforeEach(() => {
        jest.resetAllMocks();
        service = new LibraryTools(
            access as unknown as LibraryAccessService,
            collections as unknown as CollectionsService,
            entries as unknown as CollectionsEntriesService,
            ordering as unknown as CollectionsOrderingService,
            importer as unknown as ImporterService,
            batchImport as unknown as ImporterBatchImportService,
            connections as unknown as ConnectionsService,
            summaries as unknown as ConnectionsSummaryService,
            playtime as unknown as PlaytimeService,
            covers as unknown as GameCoverService,
            preferred as unknown as PreferredPlatformService,
            recommendations as unknown as RecommendationService,
            reviews as unknown as ReviewsService,
            posts as unknown as PostsService,
        );
        auth.getLockoutStates.mockResolvedValue(new Map());
        access.resolve.mockResolvedValue({ canViewLibrary: true });
        summaries.enrich.mockImplementation(
            async (_userId: string, list: unknown[]) => list,
        );
    });

    it("exposes every library tool", () => {
        expect(
            service
                .tools()
                .map((def) => def.name)
                .sort(),
        ).toEqual([
            "create_collection",
            "delete_collection",
            "delete_post",
            "delete_review",
            "get_playtime",
            "get_recommendations",
            "import_games",
            "list_connections",
            "list_cover_options",
            "list_importable_games",
            "list_library",
            "manage_game_cover",
            "remove_game_from_library",
            "reorder_collection_entries",
            "set_library_entry_visibility",
            "set_library_favorite",
            "set_preferred_platforms",
            "update_collection",
            "update_connection_settings",
        ]);
    });

    it("refuses a followers-only library to a non-follower, with no entries", async () => {
        access.resolve.mockResolvedValue({ canViewLibrary: false });
        entries.findAllByUserIdWithPermissions.mockResolvedValue([[entry], 1]);

        const result = await service.listLibrary(ctx, {
            user_id: "other",
            favorites: false,
            limit: 20,
            offset: 0,
        });

        expect(access.resolve).toHaveBeenCalledWith("user", "other");
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("not visible");
        expect(result.structuredContent).toBeUndefined();
        expect(entries.findAllByUserIdWithPermissions).not.toHaveBeenCalled();
    });

    it("filters the acting user's own library by status", async () => {
        entries.findAllByUserIdWithPermissions.mockResolvedValue([[entry], 1]);

        const result = await service.listLibrary(ctx, {
            status: Status.PLAYING,
            favorites: false,
            limit: 10,
            offset: 0,
        });

        expect(entries.findAllByUserIdWithPermissions).toHaveBeenCalledWith(
            "user",
            "user",
            expect.objectContaining({
                status: ["playing"],
                limit: 10,
                offset: 0,
            }),
        );
        expect(result.structuredContent).toMatchObject({
            user_id: "user",
            total: 1,
            has_next_page: false,
            entries: [
                {
                    entry_id: "entry-1",
                    game_id: 1,
                    name: "Game",
                    status: "playing",
                    is_favorite: true,
                    platforms: [{ id: 6, name: "PC" }],
                    started_at: "2026-01-01T00:00:00.000Z",
                },
            ],
        });
    });

    it("filters by one of the target user's collections", async () => {
        collections.findOneByIdWithPermissions.mockResolvedValue({
            id: "c1",
            libraryUserId: "other",
        });
        entries.findAllByCollectionIdWithPermissions.mockResolvedValue([
            [entry],
            1,
        ]);

        await service.listLibrary(ctx, {
            user_id: "other",
            collection_id: "c1",
            favorites: false,
            limit: 20,
            offset: 0,
        });

        expect(
            entries.findAllByCollectionIdWithPermissions,
        ).toHaveBeenCalledWith("user", "c1", expect.objectContaining({}));
    });

    it("delegates favorites to the favorites listing", async () => {
        entries.findFavoritesByUserId.mockResolvedValue([[entry], 1]);

        await service.listLibrary(ctx, {
            favorites: true,
            limit: 20,
            offset: 0,
        });

        expect(entries.findFavoritesByUserId).toHaveBeenCalledWith(
            "user",
            "user",
            expect.objectContaining({}),
        );
    });

    it("refuses a collection from another library in list_library", async () => {
        collections.findOneByIdWithPermissions.mockResolvedValue({
            id: "c1",
            libraryUserId: "other",
        });

        const result = await service.listLibrary(ctx, {
            collection_id: "c1",
            favorites: false,
            limit: 20,
            offset: 0,
        });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("not in the requested library");
        expect(
            entries.findAllByCollectionIdWithPermissions,
        ).not.toHaveBeenCalled();
    });

    it("refuses combining the collection and favorites filters", async () => {
        const result = await service.listLibrary(ctx, {
            collection_id: "c1",
            favorites: true,
            limit: 20,
            offset: 0,
        });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("not both");
    });

    it("stores a collection description as plain text", async () => {
        await service.createCollection(ctx, {
            name: "Favorites",
            description: "<b>best</b>",
            is_public: true,
            is_featured: false,
        });

        expect(collections.create).toHaveBeenCalledWith("user", {
            name: "Favorites",
            description: "<b>best</b>",
            isPublic: true,
            isFeatured: false,
            defaultEntryStatus: null,
        });
    });

    it("refuses updating another user's collection", async () => {
        collections.update.mockRejectedValue(
            new ForbiddenException("User is not the owner of the library."),
        );

        const result = await service.updateCollection(ctx, {
            collection_id: "foreign",
            name: "Renamed",
        });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("not the owner");
    });

    it("refuses deleting another user's collection", async () => {
        collections.delete.mockRejectedValue(
            new NotFoundException("No collection found."),
        );

        const result = await service.deleteCollection(ctx, {
            collection_id: "foreign",
        });

        expect(result.isError).toBe(true);
        expect(collections.delete).toHaveBeenCalledWith("user", "foreign");
        expect(entries.delete).not.toHaveBeenCalled();
    });

    it("deletes the acting user's collection and keeps the entries", async () => {
        collections.delete.mockResolvedValue(undefined);

        const result = await service.deleteCollection(ctx, {
            collection_id: "own",
        });

        expect(result.structuredContent).toEqual({
            collection_id: "own",
            deleted: true,
            entries_kept: true,
        });
        expect(collections.delete).toHaveBeenCalledWith("user", "own");
        expect(entries.delete).not.toHaveBeenCalled();
    });

    it("removes a game through the entry service side effects", async () => {
        entries.findOneByUserIdAndGameIdOrFail.mockResolvedValue(entry);

        const result = await service.removeGameFromLibrary(ctx, { game_id: 1 });

        expect(entries.findOneByUserIdAndGameIdOrFail).toHaveBeenCalledWith(
            "user",
            1,
        );
        expect(entries.delete).toHaveBeenCalledWith("user", "entry-1");
        expect(result.structuredContent).toEqual({
            game_id: 1,
            removed: true,
        });
    });

    it("explains how to favorite a game missing from the library", async () => {
        entries.findOneByUserIdAndGameId.mockResolvedValue(null);

        const result = await service.setLibraryFavorite(ctx, {
            game_id: 99,
            is_favorite: true,
        });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("add_game_to_library");
        expect(entries.changeFavoriteStatus).not.toHaveBeenCalled();
    });

    it("changes only the acting user's entry visibility", async () => {
        entries.findOneByUserIdAndGameId.mockResolvedValue(entry);

        const result = await service.setLibraryEntryVisibility(ctx, {
            game_id: 1,
            visibility: LibraryVisibility.Followers,
        });

        expect(entries.changeVisibility).toHaveBeenCalledWith(
            "user",
            1,
            "followers",
        );
        expect(result.structuredContent).toEqual({
            game_id: 1,
            visibility: "followers",
        });
    });

    it("reorders entries only in the acting user's collection", async () => {
        collections.findOneByIdWithPermissions.mockResolvedValue({
            id: "c1",
            libraryUserId: "user",
        });

        await service.reorderCollectionEntries(ctx, {
            collection_id: "c1",
            entry_id: "entry-1",
            previous_entry_id: "entry-2",
        });

        expect(ordering.reOrderEntryInCollection).toHaveBeenCalledWith("user", {
            collectionId: "c1",
            entryId: "entry-1",
            previousEntryId: "entry-2",
            nextEntryId: undefined,
        });

        collections.findOneByIdWithPermissions.mockResolvedValue({
            id: "c1",
            libraryUserId: "other",
        });
        const foreign = await service.reorderCollectionEntries(ctx, {
            collection_id: "c1",
            entry_id: "entry-1",
            next_entry_id: "entry-2",
        });
        expect(foreign.isError).toBe(true);
        expect(ordering.reOrderEntryInCollection).toHaveBeenCalledTimes(1);
    });

    it("lists importable games from a connected source", async () => {
        connections.findOneByUserIdAndType.mockResolvedValue({ id: 1 });
        importer.findUnprocessedEntries.mockResolvedValue([
            [
                {
                    id: 10,
                    gameId: 5,
                    game: { id: 5, name: "Half-Life" },
                    preferredPlatformId: 6,
                    isInLibrary: false,
                },
            ],
            1,
        ]);

        const result = await service.listImportableGames(ctx, {
            source: EImporterSource.STEAM,
            exclude_in_library: true,
            limit: 20,
            offset: 0,
        });

        expect(importer.findUnprocessedEntries).toHaveBeenCalledWith(
            "user",
            "steam",
            {
                offset: 0,
                limit: 20,
                search: undefined,
                excludeInLibrary: true,
            },
        );
        expect(result.structuredContent).toMatchObject({
            source: EImporterSource.STEAM,
            total: 1,
            items: [
                {
                    id: 10,
                    game_id: 5,
                    game_name: "Half-Life",
                    preferred_platform_id: 6,
                    in_library: false,
                },
            ],
        });
    });

    it("names an unconnected source and returns no data", async () => {
        connections.findOneByUserIdAndType.mockResolvedValue(null);

        const result = await service.listImportableGames(ctx, {
            source: EImporterSource.PSN,
            exclude_in_library: false,
            limit: 20,
            offset: 0,
        });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("You have not connected psn yet");
        expect(result.structuredContent).toBeUndefined();
        expect(importer.findUnprocessedEntries).not.toHaveBeenCalled();
    });

    it("imports the selected games and reports both counts", async () => {
        connections.findOneByUserIdAndType.mockResolvedValue({ id: 1 });
        batchImport.import.mockResolvedValue({
            importedCount: 2,
            skippedCount: 1,
        });

        const result = await service.importGames(ctx, {
            source: EImporterSource.STEAM,
            external_game_ids: [10, 20],
            import_all: false,
        });

        expect(batchImport.import).toHaveBeenCalledWith(
            "user",
            "steam",
            expect.objectContaining({
                externalGameIds: [10, 20],
                importAll: false,
            }),
        );
        expect(result.structuredContent).toEqual({
            source: EImporterSource.STEAM,
            imported: 2,
            skipped: 1,
        });
    });

    it("validates the import selection with the request DTO", async () => {
        connections.findOneByUserIdAndType.mockResolvedValue({ id: 1 });

        const result = await service.importGames(ctx, {
            source: EImporterSource.STEAM,
            import_all: false,
        });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain(
            "Provide externalGameIds or importAll=true",
        );
        expect(batchImport.import).not.toHaveBeenCalled();
    });

    it("returns PSN connections with no token or credential fields", async () => {
        connections.findAllByUserId.mockResolvedValue([
            {
                id: 4,
                type: "psn",
                sourceUserId: "psn-account-id",
                sourceUsername: "Player",
                authStatus: "connected",
                isAutoImportEnabled: true,
                autoImportCollectionId: null,
                profileUserId: "user",
                credential: {
                    accessToken: "secret-access-token",
                    refreshToken: "secret-refresh-token",
                },
            },
        ]);

        const result = await service.listConnections(ctx);
        const json = JSON.stringify(result);

        expect(json).not.toMatch(/token|credential|secret/i);
        expect(result.structuredContent).toMatchObject({
            connections: [
                {
                    id: 4,
                    platform: "psn",
                    linked_account: "Player",
                    auth_status: "connected",
                    auto_import_enabled: true,
                    auto_import_collection_id: null,
                },
            ],
        });
    });

    it("updates a connection's own settings", async () => {
        connections.updateSettings.mockResolvedValue({
            id: 4,
            type: "steam",
            sourceUsername: "Player",
            authStatus: "connected",
            isAutoImportEnabled: false,
            autoImportCollectionId: null,
        });

        const result = await service.updateConnectionSettings(ctx, {
            connection_id: 4,
            auto_import_enabled: false,
        });

        expect(connections.updateSettings).toHaveBeenCalledWith("user", 4, {
            isAutoImportEnabled: false,
        });
        expect(result.structuredContent).toMatchObject({
            id: 4,
            platform: "steam",
            auto_import_enabled: false,
        });
    });

    it("returns accumulated playtime for one game", async () => {
        playtime.findAccumulatedForUserIdAndGameId.mockResolvedValue({
            totalPlaytimeSeconds: 3600,
            recentPlaytimeSeconds: 120,
            totalPlayCount: 3,
            firstPlayedDate: new Date("2025-01-01Z"),
            lastPlayedDate: null,
        });

        const result = await service.getPlaytime(ctx, {
            game_id: 1,
            limit: 20,
            offset: 0,
        });

        expect(playtime.findAccumulatedForUserIdAndGameId).toHaveBeenCalledWith(
            "user",
            1,
            expect.objectContaining({ canViewLibrary: true }),
        );
        expect(result.structuredContent).toMatchObject({
            user_id: "user",
            game_id: 1,
            total_seconds: 3600,
            recent_seconds: 120,
            play_count: 3,
            first_played_at: "2025-01-01T00:00:00.000Z",
            last_played_at: null,
        });
    });

    it("refuses playtime for a library the viewer cannot see", async () => {
        access.resolve.mockResolvedValue({ canViewLibrary: false });

        const result = await service.getPlaytime(ctx, {
            user_id: "other",
            limit: 20,
            offset: 0,
        });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("not visible");
        expect(playtime.findAllByUserId).not.toHaveBeenCalled();
    });

    it("lists cover options", async () => {
        covers.findOptions.mockResolvedValue([{ id: 3, kind: "edition" }]);

        const result = await service.listCoverOptions({ game_id: 1 });

        expect(covers.findOptions).toHaveBeenCalledWith(1);
        expect(result.structuredContent).toEqual({
            game_id: 1,
            options: [{ id: 3, kind: "edition" }],
        });
    });

    it("refuses a cover option that is not available for the game", async () => {
        covers.setChoice.mockRejectedValue(
            new BadRequestException(
                "Cover option is not available for this game.",
            ),
        );

        const result = await service.manageGameCover(ctx, {
            game_id: 1,
            action: "set",
            cover_option_id: 99,
        });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("not available for this game");
        expect(covers.removeChoice).not.toHaveBeenCalled();
    });

    it("requires a cover option id when setting a cover", async () => {
        const result = await service.manageGameCover(ctx, {
            game_id: 1,
            action: "set",
        });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("cover_option_id is required");
        expect(covers.setChoice).not.toHaveBeenCalled();
    });

    it("resets the custom cover", async () => {
        await service.manageGameCover(ctx, { game_id: 1, action: "reset" });

        expect(covers.removeChoice).toHaveBeenCalledWith("user", 1);
        expect(covers.setChoice).not.toHaveBeenCalled();
    });

    it("adds and removes preferred platforms", async () => {
        preferred.findOneByUserIdAndPlatformIdOrFail.mockResolvedValue({
            platformId: 6,
            label: null,
            enabled: true,
        });

        expect(
            (
                await service.setPreferredPlatforms(ctx, {
                    action: "add",
                    platform_id: 6,
                    is_enabled: true,
                })
            ).structuredContent,
        ).toEqual({ platform_id: 6, label: null, enabled: true });

        expect(
            (
                await service.setPreferredPlatforms(ctx, {
                    action: "remove",
                    platform_id: 6,
                    is_enabled: true,
                })
            ).structuredContent,
        ).toEqual({ platform_id: 6, removed: true });
        expect(preferred.delete).toHaveBeenCalledWith("user", 6);
    });

    it("returns recommendations", async () => {
        recommendations.getRecommendations.mockResolvedValue({
            gameIds: [1, 2],
            criteriaId: 5,
        });

        const result = await service.getRecommendations(ctx, {
            criteria: RecommendationCriteria.GENRE,
            limit: 10,
        });

        expect(recommendations.getRecommendations).toHaveBeenCalledWith(
            "user",
            { criteria: RecommendationCriteria.GENRE, limit: 10 },
        );
        expect(result.structuredContent).toEqual({
            criteria: RecommendationCriteria.GENRE,
            criteria_id: 5,
            game_ids: [1, 2],
        });
    });

    it("rate limits recommendations to 10 calls per 60 seconds", async () => {
        const def = service
            .tools()
            .find((tool) => tool.name === "get_recommendations")!;
        expect(def.rateLimit).toEqual({ limit: 10, ttlMs: 60_000 });

        let calls = 0;
        const throttler = {
            increment: jest.fn(async () => {
                calls += 1;
                return {
                    isBlocked: calls > 10,
                    totalHits: calls,
                    timeToExpire: 0,
                };
            }),
        };
        recommendations.getRecommendations.mockResolvedValue({ gameIds: [] });
        const tools = register(service.tools(), ctx, throttler);

        for (let i = 0; i < 10; i++) {
            const allowed = await tools.get("get_recommendations")!.handler({
                criteria: "played",
                limit: 10,
            });
            expect(allowed.isError).toBeUndefined();
        }
        const limited = await tools.get("get_recommendations")!.handler({
            criteria: "played",
            limit: 10,
        });

        expect(limited.isError).toBe(true);
        expect(text(limited)).toContain("Rate limit exceeded");
        expect(recommendations.getRecommendations).toHaveBeenCalledTimes(10);
    });

    it("refuses deleting another user's post and deletes its own", async () => {
        posts.findOneById.mockResolvedValueOnce({
            id: "foreign",
            profileUserId: "other",
        });

        const refused = await service.deletePost(ctx, { post_id: "foreign" });
        expect(refused.isError).toBe(true);
        expect(posts.delete).not.toHaveBeenCalled();

        posts.findOneById.mockResolvedValueOnce({
            id: "own",
            profileUserId: "user",
        });
        const deleted = await service.deletePost(ctx, { post_id: "own" });
        expect(posts.delete).toHaveBeenCalledWith("user", "own");
        expect(deleted.structuredContent).toEqual({
            post_id: "own",
            deleted: true,
        });
    });

    it("deletes only the acting user's reviews", async () => {
        reviews.delete.mockRejectedValue(
            new NotFoundException("No review found."),
        );
        const refused = await service.deleteReview(ctx, {
            review_id: "foreign",
        });
        expect(refused.isError).toBe(true);

        reviews.delete.mockResolvedValue(undefined);
        const deleted = await service.deleteReview(ctx, { review_id: "own" });
        expect(reviews.delete).toHaveBeenLastCalledWith("user", "own");
        expect(deleted.structuredContent).toEqual({
            review_id: "own",
            deleted: true,
        });
    });

    it("annotates the destructive tools", () => {
        const tools = register(service.tools(), ctx);

        for (const name of [
            "delete_collection",
            "remove_game_from_library",
            "delete_review",
            "delete_post",
        ]) {
            expect(tools.get(name)!.config.annotations).toEqual({
                readOnlyHint: false,
                destructiveHint: true,
            });
        }
        expect(tools.get("list_library")!.config.annotations).toEqual({
            readOnlyHint: true,
        });
        expect(tools.get("set_library_favorite")!.config.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: false,
        });
    });
});
