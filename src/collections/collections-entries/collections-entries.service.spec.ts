import { CollectionEntryStatus } from "./collections-entries.constants";
import { transactionCommitCallbacks as mockCommitCallbacks } from "../../../test/mocks/typeorm-transactional";
import { CollectionsEntriesService } from "./collections-entries.service";
import { Library } from "../../libraries/entities/library.entity";
import { In, IsNull, Not } from "typeorm";
import { CreateUpdateCollectionEntryDto } from "./dto/create-update-collection-entry.dto";
import { FindCollectionEntriesDto } from "./dto/find-collection-entries.dto";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { CollectionEntry } from "./entities/collection-entry.entity";
import { CollectionEntryStatusHistory } from "./entities/collection-entry-status-history.entity";
import {
    LibraryAudience,
    LibraryVisibility,
} from "../../libraries/library-visibility.constants";
import { LevelIncreaseActivities } from "../../level/level.constants";

const OWNER_ACCESS = {
    audience: LibraryAudience.Owner,
    libraryVisibility: LibraryVisibility.Public,
    canViewLibrary: true,
    visibleEntryLevels: [
        LibraryVisibility.Public,
        LibraryVisibility.Followers,
        LibraryVisibility.Private,
    ],
};
const PUBLIC_ACCESS = {
    audience: LibraryAudience.Everyone,
    libraryVisibility: LibraryVisibility.Public,
    canViewLibrary: true,
    visibleEntryLevels: [LibraryVisibility.Public],
};
const FOLLOWER_ACCESS = {
    audience: LibraryAudience.Follower,
    libraryVisibility: LibraryVisibility.Public,
    canViewLibrary: true,
    visibleEntryLevels: [LibraryVisibility.Public, LibraryVisibility.Followers],
};
const HIDDEN_ACCESS = {
    audience: LibraryAudience.Everyone,
    libraryVisibility: LibraryVisibility.Private,
    canViewLibrary: false,
    visibleEntryLevels: [],
};

function createQueryBuilder() {
    const conditions: { sql: unknown; params?: Record<string, unknown> }[] = [];
    const queryBuilder: any = {
        conditions,
        expressionMap: { joinAttributes: [] as { alias: { name: string } }[] },
        innerJoin: jest.fn(() => queryBuilder),
        leftJoin: jest.fn((_entity: unknown, alias: string) => {
            queryBuilder.expressionMap.joinAttributes.push({
                alias: { name: alias },
            });
            return queryBuilder;
        }),
        setParameter: jest.fn(() => queryBuilder),
        andWhere: jest.fn((sql: unknown, params?: Record<string, unknown>) => {
            conditions.push({ sql, params });
            return queryBuilder;
        }),
        addOrderBy: jest.fn(() => queryBuilder),
        select: jest.fn(() => queryBuilder),
        addSelect: jest.fn(() => queryBuilder),
        limit: jest.fn(() => queryBuilder),
        offset: jest.fn(() => queryBuilder),
        getCount: jest.fn().mockResolvedValue(0),
        getRawMany: jest.fn().mockResolvedValue([]),
    };
    return queryBuilder;
}

/** Conditions whose SQL text contains `text`. Bracket groups are not flattened. */
function conditionsWith(queryBuilder: any, text: string) {
    return queryBuilder.conditions.filter(
        (condition: { sql: unknown }) =>
            typeof condition.sql === "string" && condition.sql.includes(text),
    );
}

/** Makes the two-phase listing return `entries` as one page. */
function resolvePage(queryBuilder: any, repository: any, entries: any[]) {
    queryBuilder.getCount.mockResolvedValue(entries.length);
    queryBuilder.getRawMany.mockResolvedValue(
        entries.map((entry) => ({ id: entry.id, total: entries.length })),
    );
    repository.find.mockResolvedValue(entries);
}

function fixture(
    existing?: any,
    collections: any[] = [],
    nonOwnerAccess: any = PUBLIC_ACCESS,
) {
    const lock = jest.fn().mockResolvedValue({ userId: "owner" });
    const achievements = { addTrackingJob: jest.fn() };
    const activities = { register: jest.fn() };
    const levels = { registerLevelExpIncreaseActivity: jest.fn() };
    const notifications = { invalidateLibraryContent: jest.fn() };
    const guildQueue = { enqueueEvaluation: jest.fn() };
    const statusHistory = {
        insert: jest.fn().mockResolvedValue(undefined),
        existsBy: jest.fn().mockResolvedValue(false),
    };
    const queryBuilder = createQueryBuilder();
    const manager = {
        query: jest.fn().mockResolvedValue([]),
        // The empty-page fallback builds the WHERE again; keep one captured set.
        createQueryBuilder: jest.fn(() => {
            queryBuilder.conditions.length = 0;
            queryBuilder.expressionMap.joinAttributes.length = 0;
            return queryBuilder;
        }),
        getRepository: jest.fn((entity) =>
            entity === CollectionEntryStatusHistory
                ? statusHistory
                : { findOne: lock },
        ),
    };
    const repository = {
        findOne: jest.fn().mockResolvedValue(existing),
        find: jest.fn().mockResolvedValue([]),
        save: jest.fn(async (row) => ({ ...row, id: "entry" })),
        update: jest.fn(),
        manager,
    };
    const collectionsService = {
        findAllByIds: jest.fn().mockResolvedValue(collections),
        findOneById: jest.fn(),
    };
    const libraryAccess = {
        resolve: jest.fn(
            async (viewerId: string | undefined, ownerId: string) =>
                viewerId === ownerId ? OWNER_ACCESS : nonOwnerAccess,
        ),
    };
    const service = new CollectionsEntriesService(
        repository as any,
        {} as any,
        activities as any,
        achievements as any,
        levels as any,
        collectionsService as any,
        {} as any,
        {} as any,
        notifications as any,
        libraryAccess as any,
        guildQueue as any,
    );
    jest.spyOn(service as any, "updateAssociatedCollections").mockResolvedValue(
        undefined,
    );
    return {
        service,
        repository,
        manager,
        queryBuilder,
        lock,
        achievements,
        activities,
        levels,
        notifications,
        collectionsService,
        libraryAccess,
        guildQueue,
        statusHistory,
    };
}

function entryWithCollections(
    libraryUserId: string,
    ...publicFlags: boolean[]
) {
    const entry = new CollectionEntry();
    entry.libraryUserId = libraryUserId;
    entry.collectionsMap = publicFlags.map(
        (isPublic, index) =>
            ({ collection: { id: `collection-${index}`, isPublic } }) as any,
    );
    return entry;
}

test("changes favorite status on the authenticated user's entry", async () => {
    const { service, repository } = fixture({ id: "entry" });
    await service.changeFavoriteStatus("owner", 7, true);
    expect(repository.update).toHaveBeenCalledWith(
        { id: "entry" },
        expect.objectContaining({ isFavorite: true }),
    );
});

test("recreating an entry preserves its existing favorite preference", async () => {
    const { service, repository, lock } = fixture({
        id: "entry",
        isFavorite: true,
    });
    await service.createOrUpdate("owner", {
        gameId: 7,
        status: CollectionEntryStatus.PLANNED,
        collectionIds: [],
        platformIds: [6],
    });
    expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({ isFavorite: true }),
    );
    expect(repository.manager.getRepository).toHaveBeenCalledWith(Library);
    expect(lock).toHaveBeenCalledWith({
        where: { userId: "owner" },
        lock: { mode: "pessimistic_write" },
    });
});

test("import creation leaves an existing entry's user data untouched", async () => {
    const { service, repository } = fixture({
        id: "entry",
        isFavorite: true,
        status: "finished",
    });
    expect(
        await service.createOrUpdate(
            "owner",
            {
                gameId: 7,
                status: CollectionEntryStatus.PLANNED,
                collectionIds: [],
                platformIds: [6],
            },
            true,
        ),
    ).toBe(false);
    expect(repository.save).not.toHaveBeenCalled();
});

test("adding or updating an entry evaluates library and finished game achievements", async () => {
    const { service, achievements } = fixture();
    await service.createOrUpdate("owner", {
        gameId: 7,
        status: CollectionEntryStatus.FINISHED,
        collectionIds: [],
        platformIds: [6],
    });
    expect(achievements.addTrackingJob.mock.calls).toEqual([
        [{ userId: "owner", metric: "library_games" }],
        [{ userId: "owner", metric: "games_finished" }],
    ]);
});

describe("library status history", () => {
    const dto = (extra: Record<string, unknown> = {}) => ({
        gameId: 7,
        status: CollectionEntryStatus.FINISHED,
        collectionIds: [],
        platformIds: [6],
        ...extra,
    });

    test("records a creation and a status change, but not an unchanged re-save", async () => {
        const created = fixture();
        await created.service.createOrUpdate("owner", dto());
        expect(created.statusHistory.insert).toHaveBeenCalledWith([
            expect.objectContaining({
                libraryUserId: "owner",
                gameId: 7,
                collectionEntryId: "entry",
                fromStatus: null,
                toStatus: CollectionEntryStatus.FINISHED,
                source: "manual",
                occurredAt: expect.any(Date),
            }),
        ]);

        const changed = fixture({
            id: "entry",
            status: CollectionEntryStatus.PLANNED,
        });
        await changed.service.createOrUpdate("owner", dto());
        expect(changed.statusHistory.insert).toHaveBeenCalledWith([
            expect.objectContaining({
                fromStatus: CollectionEntryStatus.PLANNED,
                toStatus: CollectionEntryStatus.FINISHED,
            }),
        ]);

        const unchanged = fixture({
            id: "entry",
            status: CollectionEntryStatus.PLANNED,
        });
        await unchanged.service.createOrUpdate(
            "owner",
            dto({ status: CollectionEntryStatus.PLANNED }),
        );
        expect(unchanged.statusHistory.insert).not.toHaveBeenCalled();
    });

    test("records imports as import and related entries as related", async () => {
        const imported = fixture();
        await imported.service.createForImport("owner", 7, 6);
        expect(imported.statusHistory.insert).toHaveBeenCalledWith([
            expect.objectContaining({
                source: "import",
                fromStatus: null,
                toStatus: CollectionEntryStatus.PLANNED,
            }),
        ]);

        const related = fixture();
        await related.service.createOrUpdate(
            "owner",
            dto({ relatedGameIds: [2] }),
        );
        expect(related.statusHistory.insert).toHaveBeenLastCalledWith([
            expect.objectContaining({
                gameId: 2,
                source: "related",
                fromStatus: null,
                toStatus: CollectionEntryStatus.FINISHED,
            }),
        ]);
    });

    test("grants entry XP only for a manual first add", async () => {
        const planned = dto({ status: CollectionEntryStatus.PLANNED });

        const first = fixture();
        await first.service.createOrUpdate("owner", planned);
        expect(
            first.levels.registerLevelExpIncreaseActivity,
        ).toHaveBeenCalledWith(
            "owner",
            LevelIncreaseActivities.COLLECTION_ENTRY_CREATED,
            expect.anything(),
        );

        const reAdded = fixture();
        reAdded.statusHistory.existsBy.mockResolvedValue(true);
        await reAdded.service.createOrUpdate("owner", planned);
        expect(
            reAdded.levels.registerLevelExpIncreaseActivity,
        ).not.toHaveBeenCalled();

        const imported = fixture();
        await imported.service.createForImport("owner", 7, 6);
        expect(
            imported.levels.registerLevelExpIncreaseActivity,
        ).not.toHaveBeenCalled();
    });

    test("grants game-finished XP only for the first finish", async () => {
        const first = fixture();
        await first.service.createOrUpdate("owner", dto());
        expect(
            first.levels.registerLevelExpIncreaseActivity,
        ).toHaveBeenCalledWith(
            "owner",
            LevelIncreaseActivities.GAME_FINISHED,
            expect.anything(),
        );

        const reFinish = fixture({
            id: "entry",
            status: CollectionEntryStatus.PLANNED,
        });
        reFinish.statusHistory.existsBy.mockResolvedValue(true);
        await reFinish.service.createOrUpdate("owner", dto());
        expect(
            reFinish.levels.registerLevelExpIncreaseActivity,
        ).not.toHaveBeenCalled();

        const unchanged = fixture({
            id: "entry",
            status: CollectionEntryStatus.FINISHED,
            finishedAt: new Date(),
        });
        await unchanged.service.createOrUpdate("owner", dto());
        expect(
            unchanged.levels.registerLevelExpIncreaseActivity,
        ).not.toHaveBeenCalled();
    });
});

describe("status date preservation", () => {
    const dto = (
        extra: Partial<CreateUpdateCollectionEntryDto> = {},
    ): CreateUpdateCollectionEntryDto => ({
        gameId: 7,
        status: CollectionEntryStatus.PLANNED,
        collectionIds: [],
        platformIds: [6],
        ...extra,
    });
    const plannedAt = new Date("2023-01-02T03:04:05Z");

    test("keeps the stored dates when the status does not change", async () => {
        const { service, repository } = fixture({
            id: "entry",
            status: CollectionEntryStatus.PLANNED,
            plannedAt,
            startedAt: null,
            droppedAt: null,
            finishedAt: null,
        });

        await service.createOrUpdate("owner", dto());

        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({
                status: CollectionEntryStatus.PLANNED,
                plannedAt,
            }),
        );
    });

    test("keeps a stored finishedAt unless one is supplied", async () => {
        const finishedAt = new Date("2024-05-06T07:08:09Z");
        const stored = {
            id: "entry",
            status: CollectionEntryStatus.FINISHED,
            plannedAt,
            startedAt: null,
            droppedAt: null,
            finishedAt,
        };

        const untouched = fixture({ ...stored });
        await untouched.service.createOrUpdate(
            "owner",
            dto({ status: CollectionEntryStatus.FINISHED }),
        );
        expect(untouched.repository.save).toHaveBeenCalledWith(
            expect.objectContaining({ finishedAt }),
        );

        const supplied = new Date("2025-01-01T00:00:00Z");
        const updated = fixture({ ...stored });
        await updated.service.createOrUpdate(
            "owner",
            dto({
                status: CollectionEntryStatus.FINISHED,
                finishedAt: supplied,
            }),
        );
        expect(updated.repository.save).toHaveBeenCalledWith(
            expect.objectContaining({ finishedAt: supplied }),
        );
    });
});

describe("guild contract evaluation hook", () => {
    const dto = {
        gameId: 7,
        status: CollectionEntryStatus.FINISHED,
        collectionIds: [],
        platformIds: [6],
    };

    test("schedules evaluation only after the entry transaction commits", async () => {
        const { service, guildQueue } = fixture();
        mockCommitCallbacks.length = 0;

        await service.createOrUpdate("owner", dto);

        expect(guildQueue.enqueueEvaluation).not.toHaveBeenCalled();
        for (const callback of mockCommitCallbacks.splice(0)) callback();
        expect(guildQueue.enqueueEvaluation).toHaveBeenCalledWith(
            "owner",
            "collection_entry",
        );
    });

    test("does not wait for the evaluation queue before returning", async () => {
        const { service, guildQueue } = fixture();
        mockCommitCallbacks.length = 0;
        guildQueue.enqueueEvaluation.mockReturnValue(new Promise(() => {}));

        await expect(
            service.createOrUpdate("owner", dto),
        ).resolves.toBeUndefined();

        for (const callback of mockCommitCallbacks.splice(0)) callback();
        expect(guildQueue.enqueueEvaluation).toHaveBeenCalledTimes(1);
    });
});

describe("collection ownership", () => {
    const dto = (collectionIds: string[]) => ({
        gameId: 7,
        status: CollectionEntryStatus.PLANNED,
        collectionIds,
        platformIds: [6],
    });

    test("accepts the caller's own collections", async () => {
        const { service, repository } = fixture(undefined, [
            { id: "a", libraryUserId: "owner" },
            { id: "b", libraryUserId: "owner" },
        ]);
        await service.createOrUpdate("owner", dto(["a", "b", "a"]));
        expect(repository.save).toHaveBeenCalledTimes(1);
    });

    test("rejects a collection owned by someone else before writing", async () => {
        const { service, repository } = fixture({ id: "entry" }, [
            { id: "a", libraryUserId: "owner" },
            { id: "b", libraryUserId: "intruder" },
        ]);
        await expect(
            service.createOrUpdate("owner", dto(["a", "b"])),
        ).rejects.toMatchObject({ status: 403 });
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("rejects an unknown collection id", async () => {
        const { service, repository } = fixture(undefined, []);
        await expect(
            service.createOrUpdate("owner", dto(["missing"])),
        ).rejects.toMatchObject({ status: 403 });
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("accepts an empty collection list", async () => {
        const { service, repository } = fixture();
        await service.createOrUpdate("owner", dto([]));
        expect(repository.save).toHaveBeenCalledTimes(1);
    });
});

describe("custom cover filter", () => {
    test("filters the owner's library with an EXISTS on their chosen games", async () => {
        const { service, queryBuilder } = fixture();

        await service.findAllByUserIdWithPermissions("owner", "owner", {
            hasCustomCover: true,
        });

        const [condition] = conditionsWith(queryBuilder, "user_game_cover");
        expect(condition.sql).toContain("filteredCover.gameId = ce.gameId");
        expect(condition.params).toEqual({ coverOwnerId: "owner" });
    });

    test("returns an empty page without hydrating when the count is zero", async () => {
        const { service, repository } = fixture();

        const result = await service.findAllByUserIdWithPermissions(
            "owner",
            "owner",
            { hasCustomCover: true },
        );

        expect(result).toEqual([[], 0]);
        expect(repository.find).not.toHaveBeenCalled();
    });

    test("filters favorites with the same EXISTS predicate", async () => {
        const { service, queryBuilder } = fixture();

        await service.findFavoritesByUserId("owner", "owner", {
            hasCustomCover: true,
        });

        expect(conditionsWith(queryBuilder, "user_game_cover")).toHaveLength(1);
        expect(conditionsWith(queryBuilder, "ce.isFavorite = 1")).toHaveLength(
            1,
        );
    });

    test("filters a collection listing by the collection owner's choices", async () => {
        const { service, collectionsService, queryBuilder } = fixture();
        collectionsService.findOneById.mockResolvedValue({
            id: "collection",
            libraryUserId: "owner",
            isPublic: true,
        });

        await service.findAllByCollectionIdWithPermissions(
            "viewer",
            "collection",
            { hasCustomCover: true },
        );

        expect(collectionsService.findOneById).toHaveBeenCalledWith(
            "collection",
        );
        const [condition] = conditionsWith(queryBuilder, "user_game_cover");
        expect(condition.params).toEqual({ coverOwnerId: "owner" });
    });

    test("lists only the visibility levels the viewer may see", async () => {
        const { service, queryBuilder } = fixture();

        await service.findAllByUserIdWithPermissions("viewer", "owner", {
            hasCustomCover: true,
        });

        const [condition] = conditionsWith(
            queryBuilder,
            "ce.visibility IN (:...ceVisibleLevels)",
        );
        expect(condition.params).toEqual({
            ceVisibleLevels: [LibraryVisibility.Public],
        });
        expect(conditionsWith(queryBuilder, "scopeCollectionId")).toHaveLength(
            0,
        );
    });

    test("selects period entries by creation and activity dates, not by last edit", async () => {
        const { service, repository } = fixture();
        const startDate = new Date("2026-01-01T00:00:00Z");
        const endDate = new Date("2026-12-31T23:59:59Z");

        await service.findAllByUserIdInPeriod("owner", {
            startDate,
            endDate,
        });

        const [{ where }] = repository.find.mock.calls[0] as [
            { where: Record<string, unknown>[] },
        ];
        expect(
            where.map((condition) =>
                Object.keys(condition).find((key) => key !== "libraryUserId"),
            ),
        ).toEqual([
            "createdAt",
            "startedAt",
            "finishedAt",
            "droppedAt",
            "plannedAt",
        ]);
        expect(
            where.every((condition) => condition.libraryUserId === "owner"),
        ).toBe(true);
        expect(where.every((condition) => !("updatedAt" in condition))).toBe(
            true,
        );
    });
});

describe("library search filter", () => {
    test("leaves each listing unchanged without search", async () => {
        const library = fixture();
        await library.service.findAllByUserIdWithPermissions(
            "viewer",
            "owner",
            {},
        );
        expect(
            conditionsWith(library.queryBuilder, "librarySearch"),
        ).toHaveLength(0);

        const favorites = fixture();
        await favorites.service.findFavoritesByUserId("viewer", "owner", {});
        expect(
            conditionsWith(favorites.queryBuilder, "librarySearch"),
        ).toHaveLength(0);

        const collection = fixture();
        collection.collectionsService.findOneById.mockResolvedValue({
            id: "collection",
            libraryUserId: "owner",
            isPublic: true,
        });
        await collection.service.findAllByCollectionIdWithPermissions(
            "viewer",
            "collection",
            {},
        );
        expect(
            conditionsWith(collection.queryBuilder, "librarySearch"),
        ).toHaveLength(0);
    });

    test("treats a blank search as no filter", async () => {
        const { service, queryBuilder } = fixture();

        await service.findAllByUserIdWithPermissions("owner", "owner", {
            search: "   ",
        });

        expect(conditionsWith(queryBuilder, "librarySearch")).toHaveLength(0);
    });

    test.each(["%%%", "'", "_"])(
        "returns an empty page for %p when normalization leaves nothing",
        async (search) => {
            const { service, manager, repository, libraryAccess } = fixture();

            await expect(
                service.findAllByUserIdWithPermissions("owner", "owner", {
                    search,
                    hasCustomCover: true,
                }),
            ).resolves.toEqual([[], 0]);
            expect(manager.createQueryBuilder).not.toHaveBeenCalled();
            expect(repository.find).not.toHaveBeenCalled();
            expect(libraryAccess.resolve).not.toHaveBeenCalled();
        },
    );

    test("binds the normalized term as a query parameter", async () => {
        const { service, queryBuilder } = fixture();

        await service.findAllByUserIdWithPermissions("owner", "owner", {
            search: "Half-Life",
        });

        const [condition] = conditionsWith(queryBuilder, "librarySearch");
        expect(condition.params).toEqual({ librarySearch: "%Half Life%" });
        expect(condition.sql).toContain("searchGame.id = ce.gameId");
        expect(condition.sql).toContain("searchAlias.gameId = ce.gameId");
        expect(condition.sql).not.toContain("Half Life");
    });

    test("combines search and the custom cover filter with AND", async () => {
        const { service, queryBuilder } = fixture();

        await service.findAllByUserIdWithPermissions("owner", "owner", {
            search: "halo",
            hasCustomCover: true,
        });

        expect(conditionsWith(queryBuilder, "user_game_cover")).toHaveLength(1);
        const [searchCondition] = conditionsWith(queryBuilder, "librarySearch");
        expect(searchCondition.params).toEqual({
            librarySearch: "%halo%",
        });
    });
});

describe("entry visibility writes", () => {
    const dto = (extra: Record<string, unknown> = {}) => ({
        gameId: 7,
        status: CollectionEntryStatus.PLANNED,
        collectionIds: [],
        platformIds: [6],
        ...extra,
    });

    test("creates a public entry when no level is sent", async () => {
        const { service, repository } = fixture();

        await service.createOrUpdate("owner", dto());

        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({
                gameId: 7,
                visibility: LibraryVisibility.Public,
            }),
        );
    });

    test("creates the entry with the level that was sent", async () => {
        const { service, repository } = fixture();

        await service.createOrUpdate(
            "owner",
            dto({ visibility: LibraryVisibility.Followers }),
        );

        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({
                visibility: LibraryVisibility.Followers,
            }),
        );
    });

    test("an update without a level keeps the stored one", async () => {
        const { service, repository, notifications } = fixture({
            id: "entry",
            visibility: LibraryVisibility.Private,
        });

        await service.createOrUpdate("owner", dto());

        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({
                visibility: LibraryVisibility.Private,
            }),
        );
        expect(notifications.invalidateLibraryContent).not.toHaveBeenCalled();
    });

    test("a newly created related entry inherits the parent's level", async () => {
        const { service, repository } = fixture();

        await service.createOrUpdate(
            "owner",
            dto({
                visibility: LibraryVisibility.Private,
                relatedGameIds: [2],
            }),
        );

        expect(repository.save.mock.calls[1][0]).toMatchObject({
            gameId: 2,
            visibility: LibraryVisibility.Private,
        });
    });

    test("an existing related entry keeps its own level", async () => {
        const { service, repository } = fixture();
        repository.findOne
            .mockResolvedValueOnce({
                id: "entry",
                visibility: LibraryVisibility.Followers,
            })
            .mockResolvedValueOnce({
                id: "dlc",
                gameId: 2,
                visibility: LibraryVisibility.Private,
            });

        await service.createOrUpdate(
            "owner",
            dto({
                visibility: LibraryVisibility.Public,
                relatedGameIds: [2],
            }),
        );

        expect(repository.save).toHaveBeenCalledTimes(1);
        expect(repository.save.mock.calls[0][0]).toMatchObject({
            id: "entry",
            visibility: LibraryVisibility.Public,
        });
    });

    test("rejects an unknown visibility level before writing", async () => {
        const errors = await validate(
            plainToInstance(CreateUpdateCollectionEntryDto, {
                ...dto(),
                visibility: "friends",
            }),
        );

        expect(errors.map((error) => error.property)).toEqual(["visibility"]);
    });

    test("accepts the known visibility levels", async () => {
        for (const visibility of Object.values(LibraryVisibility)) {
            const errors = await validate(
                plainToInstance(CreateUpdateCollectionEntryDto, {
                    ...dto(),
                    visibility,
                }),
            );
            expect(errors).toEqual([]);
        }
    });

    test("changing the visibility updates only the column, with no side effects", async () => {
        const { service, repository, activities, achievements, levels } =
            fixture({ id: "entry", visibility: LibraryVisibility.Public });

        await service.changeVisibility("owner", 7, LibraryVisibility.Private);

        expect(repository.update).toHaveBeenCalledWith(
            { id: "entry" },
            { visibility: LibraryVisibility.Private },
        );
        expect(activities.register).not.toHaveBeenCalled();
        expect(levels.registerLevelExpIncreaseActivity).not.toHaveBeenCalled();
        expect(achievements.addTrackingJob).not.toHaveBeenCalled();
    });

    test("changing the visibility of a game outside the library returns 404", async () => {
        const { service, repository } = fixture();

        const error = await service
            .changeVisibility("owner", 7, LibraryVisibility.Private)
            .catch((thrown) => thrown);

        expect(error.getStatus()).toBe(404);
        expect(repository.update).not.toHaveBeenCalled();
    });

    test("does nothing when the level is unchanged", async () => {
        const { service, repository, notifications } = fixture({
            id: "entry",
            visibility: LibraryVisibility.Private,
        });

        await service.changeVisibility("owner", 7, LibraryVisibility.Private);

        expect(repository.update).not.toHaveBeenCalled();
        expect(notifications.invalidateLibraryContent).not.toHaveBeenCalled();
    });

    test("invalidates library content only when the level becomes stricter", async () => {
        const stricter = fixture({
            id: "entry",
            visibility: LibraryVisibility.Public,
        });
        await stricter.service.changeVisibility(
            "owner",
            7,
            LibraryVisibility.Private,
        );
        expect(
            stricter.notifications.invalidateLibraryContent,
        ).toHaveBeenCalledWith("owner", "entry");

        const looser = fixture({
            id: "entry",
            visibility: LibraryVisibility.Private,
        });
        await looser.service.changeVisibility(
            "owner",
            7,
            LibraryVisibility.Public,
        );
        expect(
            looser.notifications.invalidateLibraryContent,
        ).not.toHaveBeenCalled();
    });
});

describe("library entries by game ids", () => {
    function entryFor(gameId: number, visibility: LibraryVisibility) {
        const item = entryWithCollections("owner", true);
        item.id = `entry-${gameId}`;
        item.gameId = gameId;
        item.visibility = visibility;
        return item;
    }

    test("returns visible entries with playtime from one grouped read", async () => {
        const { service, repository, manager } = fixture();
        repository.find.mockResolvedValue([
            entryFor(7, LibraryVisibility.Private),
        ]);
        manager.query.mockImplementation(async (sql: string) =>
            String(sql).includes("user_playtime")
                ? [{ gameId: "7", seconds: "3600" }]
                : [],
        );

        await expect(
            service.findByUserIdAndGameIdsForViewer("owner", "owner", [7, 7]),
        ).resolves.toEqual([
            expect.objectContaining({
                id: "entry-7",
                gameId: 7,
                playtimeSeconds: 3600,
            }),
        ]);
        expect(repository.find).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    libraryUserId: "owner",
                    gameId: In([7]),
                    visibility: In(OWNER_ACCESS.visibleEntryLevels),
                }),
            }),
        );
        expect(
            manager.query.mock.calls.filter(([sql]) =>
                String(sql).includes("user_playtime"),
            ),
        ).toHaveLength(1);
    });

    test("a visitor query keeps only the levels they may see", async () => {
        const { service, repository } = fixture();
        repository.find.mockResolvedValue([]);

        await service.findByUserIdAndGameIdsForViewer("viewer", "owner", [7]);

        expect(repository.find).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    visibility: In([LibraryVisibility.Public]),
                }),
            }),
        );
    });

    test("returns [] for a hidden library without querying entries", async () => {
        const { service, repository, libraryAccess } = fixture(
            undefined,
            [],
            HIDDEN_ACCESS,
        );

        await expect(
            service.findByUserIdAndGameIdsForViewer("viewer", "owner", [7]),
        ).resolves.toEqual([]);
        expect(libraryAccess.resolve).toHaveBeenCalledWith("viewer", "owner");
        expect(repository.find).not.toHaveBeenCalled();
    });

    test("returns [] for an empty game list without resolving access", async () => {
        const { service, repository, libraryAccess } = fixture();

        await expect(
            service.findByUserIdAndGameIdsForViewer("owner", "owner", []),
        ).resolves.toEqual([]);
        expect(libraryAccess.resolve).not.toHaveBeenCalled();
        expect(repository.find).not.toHaveBeenCalled();
    });
});

describe("library listing visibility", () => {
    test("a visitor lists public entries without a collection condition", async () => {
        const { service, queryBuilder } = fixture();

        await service.findAllByUserIdWithPermissions("viewer", "owner", {});

        const [ownerCondition] = conditionsWith(queryBuilder, "ceOwnerId");
        expect(ownerCondition.params).toEqual({ ceOwnerId: "owner" });
        const [levelsCondition] = conditionsWith(
            queryBuilder,
            "ce.visibility IN (:...ceVisibleLevels)",
        );
        expect(levelsCondition.params).toEqual({
            ceVisibleLevels: [LibraryVisibility.Public],
        });
        expect(conditionsWith(queryBuilder, "scopeCollectionId")).toHaveLength(
            0,
        );
    });

    test("a follower also lists followers entries", async () => {
        const { service, queryBuilder } = fixture(
            undefined,
            [],
            FOLLOWER_ACCESS,
        );

        await service.findAllByUserIdWithPermissions("follower", "owner", {});

        const [levelsCondition] = conditionsWith(
            queryBuilder,
            "ce.visibility IN (:...ceVisibleLevels)",
        );
        expect(levelsCondition.params).toEqual({
            ceVisibleLevels: [
                LibraryVisibility.Public,
                LibraryVisibility.Followers,
            ],
        });
    });

    test("returns an empty page when the library is hidden", async () => {
        const { service, manager, repository, libraryAccess } = fixture(
            undefined,
            [],
            HIDDEN_ACCESS,
        );

        await expect(
            service.findAllByUserIdWithPermissions("viewer", "owner", {}),
        ).resolves.toEqual([[], 0]);
        expect(libraryAccess.resolve).toHaveBeenCalledWith("viewer", "owner");
        expect(manager.createQueryBuilder).not.toHaveBeenCalled();
        expect(repository.find).not.toHaveBeenCalled();
    });

    test("keeps the totals of status and custom cover filters", async () => {
        const { service, repository, queryBuilder } = fixture();
        const entry = entryWithCollections("owner", true);
        entry.id = "entry";
        queryBuilder.getRawMany.mockResolvedValue([{ id: entry.id, total: 3 }]);
        repository.find.mockResolvedValue([entry]);

        const result = await service.findAllByUserIdWithPermissions(
            "viewer",
            "owner",
            {
                status: [CollectionEntryStatus.FINISHED],
                hasCustomCover: true,
            },
        );

        expect(result[1]).toBe(3);
        const [statusCondition] = conditionsWith(
            queryBuilder,
            "filterStatuses",
        );
        expect(statusCondition.params).toEqual({
            filterStatuses: [CollectionEntryStatus.FINISHED],
        });
        expect(conditionsWith(queryBuilder, "user_game_cover")).toHaveLength(1);
        const [levelsCondition] = conditionsWith(
            queryBuilder,
            "ce.visibility IN (:...ceVisibleLevels)",
        );
        expect(levelsCondition.params).toEqual({
            ceVisibleLevels: [LibraryVisibility.Public],
        });
    });

    test("removes private collections from an entry for a visitor", async () => {
        const { service, repository, queryBuilder } = fixture();
        const entry = entryWithCollections("owner", true, false);
        entry.id = "entry";
        resolvePage(queryBuilder, repository, [entry]);

        const [entries] = await service.findAllByUserIdWithPermissions(
            "viewer",
            "owner",
            {},
        );

        expect(
            entries[0].collections.map((collection) => collection.isPublic),
        ).toEqual([true]);
    });

    test("keeps every collection and level for the owner", async () => {
        const { service, repository, queryBuilder } = fixture();
        const entry = entryWithCollections("owner", true, false);
        entry.id = "entry";
        resolvePage(queryBuilder, repository, [entry]);

        const [entries] = await service.findAllByUserIdWithPermissions(
            "owner",
            "owner",
            {},
        );

        expect(entries[0].collections).toHaveLength(2);
        const [levelsCondition] = conditionsWith(
            queryBuilder,
            "ce.visibility IN (:...ceVisibleLevels)",
        );
        expect(levelsCondition.params).toEqual({
            ceVisibleLevels: [
                LibraryVisibility.Public,
                LibraryVisibility.Followers,
                LibraryVisibility.Private,
            ],
        });
    });

    test("hydrates the embedded game without its long text columns", async () => {
        const { service, repository, queryBuilder } = fixture();
        const entry = entryWithCollections("owner", true);
        entry.id = "entry";
        resolvePage(queryBuilder, repository, [entry]);

        await service.findAllByUserIdWithPermissions("viewer", "owner", {});

        const [{ select }] = repository.find.mock.calls[0] as [
            { select: { game: Record<string, unknown> } },
        ];
        expect(select.game).toEqual(
            expect.objectContaining({ id: true, name: true }),
        );
        expect(select.game).not.toHaveProperty("summary");
        expect(select.game).not.toHaveProperty("storyline");
        expect(select.game).not.toHaveProperty("url");
        expect(select.game).not.toHaveProperty("checksum");
    });

    test("applies the DTO's default categories as an always-on filter", async () => {
        const { service, queryBuilder } = fixture();
        const dto = plainToInstance(FindCollectionEntriesDto, {});

        await service.findAllByUserIdWithPermissions("viewer", "owner", dto);

        const [condition] = conditionsWith(
            queryBuilder,
            "g.category IN (:...defaultGameCategories)",
        );
        expect(condition.params).toEqual({
            defaultGameCategories: [0, 9, 8, 10],
        });
    });

    test("favorites keep DLCs and other categories regardless of game filters", async () => {
        const { service, queryBuilder } = fixture();
        const dto = plainToInstance(FindCollectionEntriesDto, {
            gameFilters: { category: [0] },
        });

        await service.findFavoritesByUserId("viewer", "owner", dto);

        expect(
            conditionsWith(queryBuilder, "defaultGameCategories"),
        ).toHaveLength(0);
        expect(
            conditionsWith(queryBuilder, "filterGameCategories"),
        ).toHaveLength(0);
    });

    test("favorites follow the same visibility rule", async () => {
        const { service, repository, queryBuilder } = fixture(
            undefined,
            [],
            FOLLOWER_ACCESS,
        );
        const entry = entryWithCollections("owner", false);
        entry.id = "entry";
        resolvePage(queryBuilder, repository, [entry]);

        const [entries, total] = await service.findFavoritesByUserId(
            "follower",
            "owner",
            { status: [CollectionEntryStatus.PLAYING] },
        );

        expect(total).toBe(1);
        expect(entries[0].collections).toEqual([]);
        expect(conditionsWith(queryBuilder, "ce.isFavorite = 1")).toHaveLength(
            1,
        );
        const [statusCondition] = conditionsWith(
            queryBuilder,
            "filterStatuses",
        );
        expect(statusCondition.params).toEqual({
            filterStatuses: [CollectionEntryStatus.PLAYING],
        });
        const [levelsCondition] = conditionsWith(
            queryBuilder,
            "ce.visibility IN (:...ceVisibleLevels)",
        );
        expect(levelsCondition.params).toEqual({
            ceVisibleLevels: [
                LibraryVisibility.Public,
                LibraryVisibility.Followers,
            ],
        });
    });
});

describe("single-entry reads for a viewer", () => {
    test("a hidden entry returns the same 404 as a missing one", async () => {
        const hidden = fixture(
            {
                id: "entry",
                libraryUserId: "owner",
                visibility: LibraryVisibility.Private,
            },
            [],
            PUBLIC_ACCESS,
        );
        const missing = fixture(undefined, [], PUBLIC_ACCESS);

        const hiddenError = await hidden.service
            .findOneByIdForViewer("viewer", "entry")
            .catch((thrown) => thrown);
        const missingError = await missing.service
            .findOneByIdForViewer("viewer", "entry")
            .catch((thrown) => thrown);

        expect(hiddenError.getStatus()).toBe(404);
        expect(hiddenError.getResponse()).toBe("No entry found.");
        expect(missingError.getStatus()).toBe(hiddenError.getStatus());
        expect(missingError.getResponse()).toEqual(hiddenError.getResponse());
    });

    test("a hidden entry by game returns 404", async () => {
        const { service } = fixture(
            {
                id: "entry",
                libraryUserId: "owner",
                visibility: LibraryVisibility.Followers,
            },
            [],
            PUBLIC_ACCESS,
        );

        const error = await service
            .findOneByUserIdAndGameIdForViewer("viewer", "owner", 7)
            .catch((thrown) => thrown);

        expect(error.getStatus()).toBe(404);
        expect(error.getResponse()).toBe("Collection entry not found.");
    });

    test("a visible entry lists no private collections for a visitor", async () => {
        const visibleEntry = entryWithCollections("owner", true, false);
        visibleEntry.id = "entry";
        visibleEntry.visibility = LibraryVisibility.Public;
        const { service } = fixture(visibleEntry, [], PUBLIC_ACCESS);

        const entry = await service.findOneByIdForViewer("viewer", "entry");

        expect(
            entry.collections.map((collection) => collection.isPublic),
        ).toEqual([true]);
    });
});

describe("own entries by game ids", () => {
    test("looks up only the caller's entries with their usual relations", async () => {
        const { service, repository } = fixture();
        const entries = [{ id: "entry", gameId: 8 }];
        repository.find.mockResolvedValue(entries);

        await expect(service.findOwnByGameIds("owner", [7, 8])).resolves.toBe(
            entries,
        );
        expect(repository.find).toHaveBeenCalledWith({
            where: {
                libraryUserId: "owner",
                gameId: In([7, 8]),
            },
            relations: expect.objectContaining({
                collectionsMap: { collection: true },
                game: true,
                ownedPlatforms: true,
            }),
        });
    });

    test("deduplicates repeated game ids", async () => {
        const { service, repository } = fixture();

        await service.findOwnByGameIds("owner", [7, 7, 8, 8, 7]);

        expect(repository.find).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ gameId: In([7, 8]) }),
            }),
        );
    });

    test("resolves to an empty list when the caller owns none of the games", async () => {
        const { service, repository } = fixture();
        repository.find.mockResolvedValue([]);

        await expect(
            service.findOwnByGameIds("owner", [7, 8]),
        ).resolves.toEqual([]);
    });
});

describe("CollectionsEntriesService.findGameIdsForUser", () => {
    test("selects only gameId without loading relations", async () => {
        const { service, repository } = fixture();
        repository.find.mockResolvedValue([{ gameId: 10 }, { gameId: 20 }]);

        await expect(service.findGameIdsForUser("owner")).resolves.toEqual([
            10, 20,
        ]);
        expect(repository.find).toHaveBeenCalledWith({
            select: { gameId: true },
            where: { libraryUserId: "owner" },
        });
    });

    test("adds finishedAt IS NOT NULL when finishedOnly is set", async () => {
        const { service, repository } = fixture();
        repository.find.mockResolvedValue([{ gameId: 10 }]);

        await expect(
            service.findGameIdsForUser("owner", { finishedOnly: true }),
        ).resolves.toEqual([10]);
        expect(repository.find).toHaveBeenCalledWith({
            select: { gameId: true },
            where: {
                libraryUserId: "owner",
                finishedAt: Not(IsNull()),
            },
        });
    });
});
