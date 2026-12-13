import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { DataSource, EntityManager } from "typeorm";
import {
    addTransactionalDataSource,
    deleteDataSourceByName,
    initializeTransactionalContext,
    StorageDriver,
} from "typeorm-transactional";
import { createNotificationTestDataSource } from "../../../../test/notifications/notification-test-harness";
import { AuthService } from "../../../auth/auth.service";
import { LibraryAccessService } from "../../../libraries/library-access.service";
import { LibraryVisibility } from "../../../libraries/library-visibility.constants";
import { Profile } from "../../../profile/entities/profile.entity";
import { UserFollow } from "../../../follow/entity/user-follow.entity";
import { UserGameCover } from "../../../game/game-cover/entities/user-game-cover.entity";
import { Game } from "../../../game/game-repository/entities/game.entity";
import { Review } from "../../../reviews/entities/review.entity";
import { Collection } from "../../entities/collection.entity";
import { CollectionsService } from "../../collections.service";
import { CollectionEntryStatus } from "../collections-entries.constants";
import { CollectionsEntriesService } from "../collections-entries.service";
import { CollectionEntryToCollection } from "../entities/collection-entry-to-collection.entity";
import { CollectionEntry } from "../entities/collection-entry.entity";
import { CollectionsEntriesBulkController } from "./collections-entries-bulk.controller";
import { CollectionsEntriesBulkService } from "./collections-entries-bulk.service";
import type { INestApplication } from "@nestjs/common";

const FIXTURE_GAME_ID = 950001;

describe("CollectionsEntriesBulkService (MySQL)", () => {
    let source: DataSource;
    let bulk: CollectionsEntriesBulkService;
    let entries: CollectionsEntriesService;

    const achievements = { addTrackingJob: jest.fn() };
    const guild = { enqueueEvaluation: jest.fn() };
    const notifications = {
        invalidateLibraryContent: jest.fn(),
        invalidateContent: jest.fn(),
    };
    const activities = { register: jest.fn() };
    const levels = { registerLevelExpIncreaseActivity: jest.fn() };

    const userIds: string[] = [];
    const owner = randomUUID();
    const otherOwner = randomUUID();
    const filterOwner = randomUUID();
    const capOwner = randomUUID();
    const atomicOwner = randomUUID();
    const perfOwner = randomUUID();
    userIds.push(
        owner,
        otherOwner,
        filterOwner,
        capOwner,
        atomicOwner,
        perfOwner,
    );

    const coopCollectionId = randomUUID();
    const foreignCollectionId = randomUUID();

    const statusEntryIds = [randomUUID(), randomUUID(), randomUUID()];
    const favoriteEntryId = randomUUID();
    const foreignEntryId = randomUUID();
    const filterEntryIds = [randomUUID(), randomUUID(), randomUUID()];
    const foreignFilterEntryId = randomUUID();
    const mixedEntryIds = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
    ];
    const collectionEntryIds = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
    ];
    const foreignCollectionEntryId = randomUUID();
    const visibilityEntryIds = Array.from({ length: 10 }, () => randomUUID());
    const staleVisibilityEntryIds = [randomUUID(), randomUUID()];
    const removalEntryIds = [randomUUID(), randomUUID()];
    const perfEntryIds = Array.from({ length: 1000 }, () => randomUUID());
    const atomicEntryIds = Array.from({ length: 800 }, () => randomUUID());
    const capEntryIds = Array.from({ length: 5001 }, () => randomUUID());
    const statisticsTargetIds: number[] = [];

    type EntryRow = {
        id: string;
        userId?: string;
        gameId?: number;
        status?: CollectionEntryStatus;
        visibility?: LibraryVisibility;
        isFavorite?: boolean;
        finishedAt?: string | null;
    };

    let maxFixtureGameId = FIXTURE_GAME_ID;

    async function insertEntries(rows: EntryRow[]) {
        // One game per entry per library: (libraryUserId, gameId) is unique.
        const nextGameByUser = new Map<string, number>();
        const resolved = rows.map((row) => {
            const userId = row.userId ?? owner;
            const next = nextGameByUser.get(userId) ?? 0;
            nextGameByUser.set(userId, next + 1);
            return {
                ...row,
                userId,
                gameId: row.gameId ?? FIXTURE_GAME_ID + next,
            };
        });
        const gameIds = [...new Set(resolved.map((row) => row.gameId))];
        for (const gameId of gameIds)
            maxFixtureGameId = Math.max(maxFixtureGameId, gameId);
        for (let offset = 0; offset < gameIds.length; offset += 500) {
            const page = gameIds.slice(offset, offset + 500);
            await source.query(
                "INSERT IGNORE INTO `game` (`id`, `name`, `slug`) VALUES " +
                    page.map(() => "(?, ?, ?)").join(", "),
                page.flatMap((gameId) => [
                    gameId,
                    `Bulk fixture ${gameId}`,
                    `bulk-fixture-${gameId}`,
                ]),
            );
        }
        for (let offset = 0; offset < resolved.length; offset += 500) {
            const page = resolved.slice(offset, offset + 500);
            await source.query(
                "INSERT INTO `collection_entry` (`id`, `libraryUserId`, `gameId`, `status`, `visibility`, `isFavorite`, `finishedAt`) VALUES " +
                    page.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", "),
                page.flatMap((row) => [
                    row.id,
                    row.userId,
                    row.gameId,
                    row.status ?? CollectionEntryStatus.PLANNED,
                    row.visibility ?? LibraryVisibility.Public,
                    row.isFavorite ?? false,
                    row.finishedAt ?? null,
                ]),
            );
        }
    }

    function favoriteRequest(entryIds: string[]) {
        return {
            entryIds,
            action: { type: "favorite" as const, isFavorite: true },
        };
    }

    function entryWriteStatements() {
        return queryLog.filter((query) =>
            /^(UPDATE|DELETE).*`collection_entry`/.test(query),
        );
    }

    let queryLog: string[] = [];

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        initializeTransactionalContext({
            storageDriver: StorageDriver.ASYNC_LOCAL_STORAGE,
        });
        addTransactionalDataSource(source);

        await source.query(
            "INSERT IGNORE INTO game (id, name, slug) VALUES (?, ?, ?)",
            [FIXTURE_GAME_ID, "Bulk fixture", "bulk-fixture"],
        );

        for (const [label, userId] of [
            ["owner", owner],
            ["other", otherOwner],
            ["filter", filterOwner],
            ["cap", capOwner],
            ["atomic", atomicOwner],
            ["perf", perfOwner],
        ] as const) {
            await source.query(
                "INSERT INTO `profile` (`userId`, `username`, `libraryVisibility`) VALUES (?, ?, ?)",
                [
                    userId,
                    `${label}${randomUUID().slice(0, 8)}`,
                    LibraryVisibility.Public,
                ],
            );
            await source.query("INSERT INTO `library` (`userId`) VALUES (?)", [
                userId,
            ]);
        }

        await source.query(
            "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`, `defaultEntryStatus`) VALUES (?, ?, 'Coop no sofá', 1, ?), (?, ?, 'Foreign collection', 1, NULL)",
            [
                coopCollectionId,
                owner,
                CollectionEntryStatus.FINISHED,
                foreignCollectionId,
                otherOwner,
            ],
        );

        const finishedDates = ["2020-01-01 00:00:00", "2020-01-02 00:00:00"];
        await insertEntries([
            ...statusEntryIds.map((id) => ({ id })),
            { id: favoriteEntryId },
            { id: foreignEntryId, userId: otherOwner },
            {
                id: filterEntryIds[0],
                userId: filterOwner,
                status: CollectionEntryStatus.FINISHED,
            },
            {
                id: filterEntryIds[1],
                userId: filterOwner,
                status: CollectionEntryStatus.FINISHED,
            },
            { id: filterEntryIds[2], userId: filterOwner },
            {
                id: foreignFilterEntryId,
                userId: otherOwner,
                status: CollectionEntryStatus.FINISHED,
            },
            { id: mixedEntryIds[0] },
            { id: mixedEntryIds[1], status: CollectionEntryStatus.PLAYING },
            { id: mixedEntryIds[2], status: CollectionEntryStatus.DROPPED },
            {
                id: mixedEntryIds[3],
                status: CollectionEntryStatus.FINISHED,
                finishedAt: finishedDates[0],
            },
            {
                id: mixedEntryIds[4],
                status: CollectionEntryStatus.FINISHED,
                finishedAt: finishedDates[1],
            },
            ...collectionEntryIds.map((id) => ({ id })),
            { id: foreignCollectionEntryId },
            ...visibilityEntryIds.map((id) => ({ id })),
            ...staleVisibilityEntryIds.map((id) => ({ id })),
            ...removalEntryIds.map((id) => ({ id })),
            ...perfEntryIds.map((id) => ({ id, userId: perfOwner })),
            ...atomicEntryIds.map((id) => ({ id, userId: atomicOwner })),
            ...capEntryIds.map((id) => ({ id, userId: capOwner })),
        ]);

        await source.query(
            "INSERT INTO `collection_entry_collections_collection` (`collectionEntryId`, `collectionId`, `order`) VALUES (?, ?, 1000), (?, ?, 2000)",
            [
                collectionEntryIds[0],
                coopCollectionId,
                collectionEntryIds[1],
                coopCollectionId,
            ],
        );

        const libraryAccess = new LibraryAccessService(
            source.getRepository(Profile),
            source.getRepository(UserFollow),
            source.getRepository(CollectionEntry),
        );
        const collections = new CollectionsService(
            source.getRepository(Collection),
            { isSupporter: jest.fn(async () => false) } as any,
            notifications as any,
            libraryAccess,
            { enqueue: jest.fn() } as any,
            guild as any,
        );
        entries = new CollectionsEntriesService(
            source.getRepository(CollectionEntry),
            source.getRepository(CollectionEntryToCollection),
            activities as any,
            achievements as any,
            levels as any,
            collections,
            {
                findOneByIdOrFail: (id: number) =>
                    source.getRepository(Game).findOneOrFail({ where: { id } }),
            } as any,
            source.getRepository(UserGameCover),
            notifications as any,
            libraryAccess,
            guild as any,
        );
        bulk = new CollectionsEntriesBulkService(
            source.getRepository(CollectionEntry),
            entries,
            collections,
            libraryAccess,
            achievements as any,
            levels as any,
            activities as any,
            notifications as any,
            guild as any,
        );

        source.logger = {
            logQuery: (query) => queryLog.push(query),
            logQueryError: () => undefined,
            logQuerySlow: () => undefined,
            logSchemaBuild: () => undefined,
            logMigration: () => undefined,
            log: () => undefined,
        };
    }, 120000);

    beforeEach(() => {
        jest.clearAllMocks();
        queryLog = [];
    });

    afterAll(async () => {
        if (source?.isInitialized) {
            await source.query(
                "DELETE FROM `collection_entry` WHERE `libraryUserId` IN (?)",
                [userIds],
            );
            await source.query(
                "DELETE FROM `collection` WHERE `libraryUserId` IN (?)",
                [userIds],
            );
            await source.query("DELETE FROM `library` WHERE `userId` IN (?)", [
                userIds,
            ]);
            await source.query("DELETE FROM `profile` WHERE `userId` IN (?)", [
                userIds,
            ]);
            if (statisticsTargetIds.length)
                await source.query(
                    "DELETE FROM `statistics_target` WHERE `id` IN (?)",
                    [statisticsTargetIds],
                );
            await source.query(
                "DELETE FROM `game` WHERE `id` BETWEEN ? AND ?",
                [FIXTURE_GAME_ID, maxFixtureGameId],
            );
            await source.destroy();
        }
        deleteDataSourceByName("default");
    });

    it("changes the status of three games and reports changed 3", async () => {
        const jobLogPositions: number[] = [];
        for (let call = 0; call < 2; call++) {
            achievements.addTrackingJob.mockImplementationOnce(() => {
                jobLogPositions.push(queryLog.length);
            });
        }

        const result = await bulk.apply(owner, {
            entryIds: statusEntryIds,
            action: {
                type: "status",
                status: CollectionEntryStatus.FINISHED,
            },
        });

        expect(result).toEqual({ changed: 3 });
        const stored = await source.query(
            "SELECT `id`, `status`, `finishedAt` FROM `collection_entry` WHERE `id` IN (?)",
            [statusEntryIds],
        );
        expect(stored).toHaveLength(3);
        for (const row of stored) {
            expect(row.status).toBe(CollectionEntryStatus.FINISHED);
            expect(row.finishedAt).not.toBeNull();
        }
        expect(achievements.addTrackingJob.mock.calls).toEqual([
            [{ userId: owner, metric: "library_games" }],
            [{ userId: owner, metric: "games_finished" }],
        ]);
        expect(guild.enqueueEvaluation).toHaveBeenCalledTimes(1);
        expect(guild.enqueueEvaluation).toHaveBeenCalledWith(
            owner,
            "collection_entry",
        );
        expect(activities.register).not.toHaveBeenCalled();
        expect(levels.registerLevelExpIncreaseActivity).not.toHaveBeenCalled();

        const commitIndex = queryLog.indexOf("COMMIT");
        expect(commitIndex).toBeGreaterThan(-1);
        expect(jobLogPositions).toHaveLength(2);
        for (const position of jobLogPositions)
            expect(position).toBeGreaterThan(commitIndex);
    });

    it("ignores and does not count another user's entry id", async () => {
        const result = await bulk.apply(
            owner,
            favoriteRequest([favoriteEntryId, foreignEntryId]),
        );

        expect(result).toEqual({ changed: 1 });
        const [own] = await source.query(
            "SELECT `isFavorite` FROM `collection_entry` WHERE `id` = ?",
            [favoriteEntryId],
        );
        const [foreign] = await source.query(
            "SELECT `isFavorite` FROM `collection_entry` WHERE `id` = ?",
            [foreignEntryId],
        );
        expect(Boolean(own.isFavorite)).toBe(true);
        expect(Boolean(foreign.isFavorite)).toBe(false);
    });

    it("does not rewrite favorites that already match and reports zero changed", async () => {
        await bulk.apply(owner, favoriteRequest([favoriteEntryId]));

        queryLog = [];
        const result = await bulk.apply(
            owner,
            favoriteRequest([favoriteEntryId]),
        );

        expect(result).toEqual({ changed: 0 });
        expect(entryWriteStatements()).toHaveLength(0);
    });

    it("selects by filters exactly like the library listing and changes every match", async () => {
        const filters = { status: [CollectionEntryStatus.FINISHED] };
        const [, listingTotal] = await entries.findAllByUserIdWithPermissions(
            filterOwner,
            filterOwner,
            filters,
        );

        const result = await bulk.apply(filterOwner, {
            filters,
            action: { type: "favorite", isFavorite: true },
        });

        expect(result).toEqual({ changed: listingTotal });
        expect(listingTotal).toBe(2);
        const rows = await source.query(
            "SELECT `id`, `isFavorite` FROM `collection_entry` WHERE `id` IN (?)",
            [[...filterEntryIds, foreignFilterEntryId]],
        );
        const byId = new Map(
            rows.map((row: { id: string; isFavorite: number }) => [
                row.id,
                Boolean(row.isFavorite),
            ]),
        );
        expect(byId.get(filterEntryIds[0])).toBe(true);
        expect(byId.get(filterEntryIds[1])).toBe(true);
        expect(byId.get(filterEntryIds[2])).toBe(false);
        expect(byId.get(foreignFilterEntryId)).toBe(false);
    });

    it("rejects a selection above 5000 with 400 and changes nothing", async () => {
        await expect(
            bulk.apply(capOwner, {
                filters: {},
                action: { type: "favorite", isFavorite: true },
            }),
        ).rejects.toMatchObject({ status: 400 });

        const [row] = await source.query(
            "SELECT COUNT(*) AS total, SUM(`isFavorite`) AS favorites FROM `collection_entry` WHERE `libraryUserId` = ?",
            [capOwner],
        );
        expect(Number(row.total)).toBe(5001);
        expect(Number(row.favorites)).toBe(0);
    });

    it("rejects a null selection with 400 and changes nothing", async () => {
        const countOwnerEntries = async () => {
            const [row] = await source.query(
                "SELECT COUNT(*) AS total FROM `collection_entry` WHERE `libraryUserId` = ?",
                [owner],
            );
            return Number(row.total);
        };
        const before = await countOwnerEntries();

        await expect(
            bulk.apply(owner, {
                entryIds: null as unknown as string[],
                action: { type: "remove" },
            }),
        ).rejects.toMatchObject({ status: 400 });

        expect(await countOwnerEntries()).toBe(before);
    });

    it("rolls back every chunk when a later chunk fails", async () => {
        const reviewId = randomUUID();
        const target = await source.query(
            "INSERT INTO `statistics_target` (`sourceType`, `isActive`) VALUES ('review', 1)",
        );
        const statisticsTargetId = Number(target.insertId);
        statisticsTargetIds.push(statisticsTargetId);
        await source.query(
            "INSERT INTO `review` (`id`, `gameId`, `profileUserId`, `collectionEntryId`, `rating`, `statisticsTargetId`) VALUES (?, ?, ?, ?, 4, ?)",
            [
                reviewId,
                FIXTURE_GAME_ID,
                atomicOwner,
                atomicEntryIds[0],
                statisticsTargetId,
            ],
        );

        const original = entries.cleanupRemovedEntries.bind(entries);
        let calls = 0;
        const spy = jest
            .spyOn(entries, "cleanupRemovedEntries")
            .mockImplementation(
                async (manager: EntityManager, entryIds: string[]) => {
                    calls += 1;
                    if (calls === 2) throw new Error("forced mid-way failure");
                    return original(manager, entryIds);
                },
            );

        await expect(
            bulk.apply(atomicOwner, {
                entryIds: atomicEntryIds,
                action: { type: "remove" },
            }),
        ).rejects.toThrow("forced mid-way failure");
        spy.mockRestore();

        const [row] = await source.query(
            "SELECT COUNT(*) AS total FROM `collection_entry` WHERE `libraryUserId` = ?",
            [atomicOwner],
        );
        expect(Number(row.total)).toBe(800);

        await expect(
            source.getRepository(Review).findOneBy({ id: reviewId }),
        ).resolves.toMatchObject({ id: reviewId });
        expect(
            await source.query(
                "SELECT `isActive` FROM `statistics_target` WHERE `id` = ?",
                [statisticsTargetId],
            ),
        ).toEqual([{ isActive: 1 }]);
    });

    it("writes history only for entries whose status changed and no activity", async () => {
        const result = await bulk.apply(owner, {
            entryIds: mixedEntryIds,
            action: {
                type: "status",
                status: CollectionEntryStatus.FINISHED,
            },
        });

        expect(result).toEqual({ changed: 3 });
        const history = await source.query(
            "SELECT `collectionEntryId`, `fromStatus`, `toStatus`, `source` FROM `collection_entry_status_history` WHERE `collectionEntryId` IN (?)",
            [mixedEntryIds],
        );
        expect(history).toHaveLength(3);
        expect(
            new Set(history.map((row: any) => row.collectionEntryId)),
        ).toEqual(new Set(mixedEntryIds.slice(0, 3)));
        for (const row of history) {
            expect(row.toStatus).toBe(CollectionEntryStatus.FINISHED);
            expect(row.source).toBe("manual");
        }

        const finished = await source.query(
            "SELECT `id`, DATE_FORMAT(`finishedAt`, '%Y-%m-%d %H:%i:%s') AS `finishedAt` FROM `collection_entry` WHERE `id` IN (?, ?)",
            [mixedEntryIds[3], mixedEntryIds[4]],
        );
        expect(
            Object.fromEntries(
                finished.map((row: any) => [row.id, row.finishedAt]),
            ),
        ).toEqual({
            [mixedEntryIds[3]]: "2020-01-01 00:00:00",
            [mixedEntryIds[4]]: "2020-01-02 00:00:00",
        });

        expect(activities.register).not.toHaveBeenCalled();
        expect(levels.registerLevelExpIncreaseActivity).not.toHaveBeenCalled();
        const [activityRow] = await source.query(
            "SELECT COUNT(*) AS total FROM `activity` WHERE `collectionEntryId` IN (?)",
            [mixedEntryIds],
        );
        expect(Number(activityRow.total)).toBe(0);
    });

    it("appends missing entries after MAX(order), keeps existing positions and infers no status", async () => {
        const result = await bulk.apply(owner, {
            entryIds: [
                collectionEntryIds[0],
                collectionEntryIds[2],
                collectionEntryIds[3],
            ],
            action: {
                type: "collections",
                addCollectionIds: [coopCollectionId],
            },
        });

        expect(result).toEqual({ changed: 2 });
        const maps = await source.query(
            "SELECT `collectionEntryId`, `order` FROM `collection_entry_collections_collection` WHERE `collectionId` = ? ORDER BY `order`",
            [coopCollectionId],
        );
        const storedOrder = Object.fromEntries(
            maps.map((row: any) => [row.collectionEntryId, Number(row.order)]),
        );
        expect(storedOrder[collectionEntryIds[0]]).toBe(1000);
        expect(storedOrder[collectionEntryIds[1]]).toBe(2000);
        const appended = maps.filter((row: any) => Number(row.order) >= 3000);
        expect(
            new Set(appended.map((row: any) => row.collectionEntryId)),
        ).toEqual(new Set([collectionEntryIds[2], collectionEntryIds[3]]));
        const appendedOrders: number[] = appended.map((row: any) =>
            Number(row.order),
        );
        appendedOrders.sort((a, b) => a - b);
        expect(appendedOrders).toEqual([3000, 4000]);

        const statuses = await source.query(
            "SELECT `id`, `status` FROM `collection_entry` WHERE `id` IN (?, ?)",
            [collectionEntryIds[2], collectionEntryIds[3]],
        );
        for (const row of statuses)
            expect(row.status).toBe(CollectionEntryStatus.PLANNED);

        const removed = await bulk.apply(owner, {
            entryIds: [collectionEntryIds[0], collectionEntryIds[1]],
            action: {
                type: "collections",
                removeCollectionIds: [coopCollectionId],
            },
        });
        expect(removed).toEqual({ changed: 2 });
        const remaining = await source.query(
            "SELECT `collectionEntryId`, `order` FROM `collection_entry_collections_collection` WHERE `collectionId` = ? ORDER BY `order`",
            [coopCollectionId],
        );
        expect(remaining).toHaveLength(2);
        expect(
            new Set(remaining.map((row: any) => row.collectionEntryId)),
        ).toEqual(new Set([collectionEntryIds[2], collectionEntryIds[3]]));
        const remainingOrders: number[] = remaining.map((row: any) =>
            Number(row.order),
        );
        remainingOrders.sort((a, b) => a - b);
        expect(remainingOrders).toEqual([3000, 4000]);
        const [statusRow] = await source.query(
            "SELECT `status` FROM `collection_entry` WHERE `id` = ?",
            [collectionEntryIds[0]],
        );
        expect(statusRow.status).toBe(CollectionEntryStatus.PLANNED);
    });

    it("locks the target collection before reading its maximum order", async () => {
        queryLog = [];
        await bulk.apply(owner, {
            entryIds: [mixedEntryIds[0]],
            action: {
                type: "collections",
                addCollectionIds: [coopCollectionId],
            },
        });

        const lockIndex = queryLog.findIndex((query) =>
            /FROM `collection`.*FOR UPDATE/i.test(query),
        );
        const maxOrderIndex = queryLog.findIndex((query) =>
            query.includes("MAX("),
        );
        expect(lockIndex).toBeGreaterThan(-1);
        expect(lockIndex).toBeLessThan(maxOrderIndex);
    });

    it("returns 403 for another user's collection without changing anything", async () => {
        await expect(
            bulk.apply(owner, {
                entryIds: [foreignCollectionEntryId],
                action: {
                    type: "collections",
                    addCollectionIds: [foreignCollectionId],
                },
            }),
        ).rejects.toMatchObject({ status: 403 });

        const [row] = await source.query(
            "SELECT COUNT(*) AS total FROM `collection_entry_collections_collection` WHERE `collectionEntryId` = ? AND `collectionId` = ?",
            [foreignCollectionEntryId, foreignCollectionId],
        );
        expect(Number(row.total)).toBe(0);
    });

    it("rejects adding and removing the same collection with 400 and changes nothing", async () => {
        await expect(
            bulk.apply(owner, {
                entryIds: [favoriteEntryId],
                action: {
                    type: "collections",
                    addCollectionIds: [coopCollectionId],
                    removeCollectionIds: [coopCollectionId],
                },
            }),
        ).rejects.toMatchObject({ status: 400 });

        const [row] = await source.query(
            "SELECT COUNT(*) AS total FROM `collection_entry_collections_collection` WHERE `collectionEntryId` = ? AND `collectionId` = ?",
            [favoriteEntryId, coopCollectionId],
        );
        expect(Number(row.total)).toBe(0);
    });

    it("invalidates notifications once per entry when visibility becomes more restrictive", async () => {
        const result = await bulk.apply(owner, {
            entryIds: visibilityEntryIds,
            action: {
                type: "visibility",
                visibility: LibraryVisibility.Private,
            },
        });

        expect(result).toEqual({ changed: 10 });
        const rows = await source.query(
            "SELECT `visibility` FROM `collection_entry` WHERE `id` IN (?)",
            [visibilityEntryIds],
        );
        expect(rows).toHaveLength(10);
        for (const row of rows)
            expect(row.visibility).toBe(LibraryVisibility.Private);

        const invalidatedIds =
            notifications.invalidateLibraryContent.mock.calls.map(
                (call: unknown[]) => call[1],
            );
        expect(invalidatedIds).toHaveLength(visibilityEntryIds.length);
        expect(new Set(invalidatedIds)).toEqual(new Set(visibilityEntryIds));
        for (const call of notifications.invalidateLibraryContent.mock.calls)
            expect(call[0]).toBe(owner);
    });

    it("compares visibility with the value read under a row lock", async () => {
        const prepareAction = (bulk as any).prepareAction.bind(bulk);
        const spy = jest
            .spyOn(bulk as any, "prepareAction")
            .mockImplementation(async (...args: unknown[]) => {
                // Commit a visibility change after the selection and before the chunk write.
                const runner = source.createQueryRunner();
                await runner.connect();
                try {
                    await runner.query(
                        "UPDATE `collection_entry` SET `visibility` = ? WHERE `id` = ?",
                        [LibraryVisibility.Private, staleVisibilityEntryIds[0]],
                    );
                } finally {
                    await runner.release();
                }
                return prepareAction(...args);
            });

        const result = await bulk
            .apply(owner, {
                entryIds: staleVisibilityEntryIds,
                action: {
                    type: "visibility",
                    visibility: LibraryVisibility.Private,
                },
            })
            .finally(() => spy.mockRestore());

        expect(result).toEqual({ changed: 1 });
        const invalidatedIds =
            notifications.invalidateLibraryContent.mock.calls.map(
                (call: unknown[]) => call[1],
            );
        expect(invalidatedIds).toEqual([staleVisibilityEntryIds[1]]);
        const rows = await source.query(
            "SELECT `visibility` FROM `collection_entry` WHERE `id` IN (?)",
            [staleVisibilityEntryIds],
        );
        expect(new Set(rows.map((row: any) => row.visibility))).toEqual(
            new Set([LibraryVisibility.Private]),
        );
    });

    it("removes entries with reviews and deactivates their statistics", async () => {
        const reviewId = randomUUID();
        const target = await source.query(
            "INSERT INTO `statistics_target` (`sourceType`, `isActive`) VALUES ('review', 1)",
        );
        const statisticsTargetId = Number(target.insertId);
        statisticsTargetIds.push(statisticsTargetId);
        await source.query(
            "INSERT INTO `review` (`id`, `gameId`, `profileUserId`, `collectionEntryId`, `rating`, `statisticsTargetId`) VALUES (?, ?, ?, ?, 4, ?)",
            [
                reviewId,
                FIXTURE_GAME_ID,
                owner,
                removalEntryIds[0],
                statisticsTargetId,
            ],
        );

        const result = await bulk.apply(owner, {
            entryIds: removalEntryIds,
            action: { type: "remove" },
        });

        expect(result).toEqual({ changed: 2 });
        const [remaining] = await source.query(
            "SELECT COUNT(*) AS total FROM `collection_entry` WHERE `id` IN (?)",
            [removalEntryIds],
        );
        expect(Number(remaining.total)).toBe(0);
        await expect(
            source.getRepository(Review).findOneBy({ id: reviewId }),
        ).resolves.toBeNull();
        expect(
            await source.query(
                "SELECT `isActive` FROM `statistics_target` WHERE `id` = ?",
                [statisticsTargetId],
            ),
        ).toEqual([{ isActive: 0 }]);
        expect(notifications.invalidateContent).toHaveBeenCalledWith(
            "review",
            reviewId,
            expect.anything(),
        );
    });

    // Timing excludes notification and invalidation work: the lifecycle service is mocked.
    it("bulk favorite, visibility and removal over 1000 entries stay bounded and under 2s, excluding notification work", async () => {
        let startedAt = performance.now();
        await bulk.apply(perfOwner, favoriteRequest(perfEntryIds));
        const favoriteElapsed = performance.now() - startedAt;
        const favoriteWrites = entryWriteStatements();
        console.log(
            `bulk favorite 1000: ${favoriteElapsed.toFixed(0)}ms, ${favoriteWrites.length} writes`,
        );

        expect(favoriteWrites).toHaveLength(2);
        expect(favoriteElapsed).toBeLessThan(2000);
        const [favoriteRow] = await source.query(
            "SELECT SUM(`isFavorite`) AS favorites FROM `collection_entry` WHERE `libraryUserId` = ?",
            [perfOwner],
        );
        expect(Number(favoriteRow.favorites)).toBe(1000);

        queryLog = [];
        startedAt = performance.now();
        await bulk.apply(perfOwner, {
            entryIds: perfEntryIds,
            action: {
                type: "visibility",
                visibility: LibraryVisibility.Private,
            },
        });
        const visibilityElapsed = performance.now() - startedAt;
        const visibilityWrites = entryWriteStatements();
        console.log(
            `bulk visibility 1000: ${visibilityElapsed.toFixed(0)}ms, ${visibilityWrites.length} writes`,
        );

        expect(visibilityWrites).toHaveLength(2);
        expect(visibilityElapsed).toBeLessThan(2000);
        expect(notifications.invalidateLibraryContent).toHaveBeenCalledTimes(
            1000,
        );

        queryLog = [];
        startedAt = performance.now();
        await bulk.apply(perfOwner, {
            entryIds: perfEntryIds,
            action: { type: "remove" },
        });
        const removalElapsed = performance.now() - startedAt;
        const removalWrites = entryWriteStatements();
        console.log(
            `bulk removal 1000: ${removalElapsed.toFixed(0)}ms, ${removalWrites.length} writes`,
        );

        expect(removalWrites).toHaveLength(2);
        expect(removalElapsed).toBeLessThan(2000);
        const [removalRow] = await source.query(
            "SELECT COUNT(*) AS total FROM `collection_entry` WHERE `libraryUserId` = ?",
            [perfOwner],
        );
        expect(Number(removalRow.total)).toBe(0);
    });
});

describe("POST /collections-entries/bulk", () => {
    let app: INestApplication;
    const apply = jest.fn();
    const getSession = jest.fn();

    beforeAll(async () => {
        const module = await Test.createTestingModule({
            controllers: [CollectionsEntriesBulkController],
            providers: [
                {
                    provide: CollectionsEntriesBulkService,
                    useValue: { apply },
                },
                { provide: AuthService, useValue: { getSession } },
            ],
        }).compile();
        app = module.createNestApplication();
        app.useGlobalPipes(
            new ValidationPipe({
                transform: true,
                transformOptions: { enableImplicitConversion: true },
            }),
        );
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    beforeEach(() => {
        jest.clearAllMocks();
        apply.mockResolvedValue({ changed: 3 });
        getSession.mockResolvedValue({
            user: { id: "owner", role: "user" },
        });
    });

    it("passes the session user and a valid action to the service", async () => {
        const response = await request(app.getHttpServer())
            .post("/collections-entries/bulk")
            .send({
                entryIds: ["entry-a"],
                action: { type: "favorite", isFavorite: true },
            })
            .expect(200);

        expect(response.body).toEqual({ changed: 3 });
        expect(apply).toHaveBeenCalledWith(
            "owner",
            expect.objectContaining({
                entryIds: ["entry-a"],
                action: expect.objectContaining({
                    type: "favorite",
                    isFavorite: true,
                }),
            }),
        );
    });

    it("accepts filters without ids and passes them to the service", async () => {
        await request(app.getHttpServer())
            .post("/collections-entries/bulk")
            .send({
                filters: { status: ["playing"] },
                action: { type: "favorite", isFavorite: true },
            })
            .expect(200);

        expect(apply).toHaveBeenCalledWith(
            "owner",
            expect.objectContaining({
                filters: expect.objectContaining({
                    status: ["playing"],
                }),
                action: expect.objectContaining({
                    type: "favorite",
                    isFavorite: true,
                }),
            }),
        );
    });

    it("rejects ids and filters together with 400", async () => {
        await request(app.getHttpServer())
            .post("/collections-entries/bulk")
            .send({
                entryIds: ["entry-a"],
                filters: { status: ["playing"] },
                action: { type: "favorite", isFavorite: true },
            })
            .expect(400);

        expect(apply).not.toHaveBeenCalled();
    });

    it("rejects a request with neither ids nor filters with 400", async () => {
        await request(app.getHttpServer())
            .post("/collections-entries/bulk")
            .send({ action: { type: "remove" } })
            .expect(400);

        expect(apply).not.toHaveBeenCalled();
    });

    it("rejects more than 1000 explicit ids with 400", async () => {
        await request(app.getHttpServer())
            .post("/collections-entries/bulk")
            .send({
                entryIds: Array.from({ length: 1001 }, (_, index) =>
                    String(index),
                ),
                action: { type: "remove" },
            })
            .expect(400);

        expect(apply).not.toHaveBeenCalled();
    });

    it("rejects an unknown action type with 400", async () => {
        await request(app.getHttpServer())
            .post("/collections-entries/bulk")
            .send({
                entryIds: ["entry-a"],
                action: { type: "archive" },
            })
            .expect(400);

        expect(apply).not.toHaveBeenCalled();
    });

    it("rejects a status action without a status with 400", async () => {
        await request(app.getHttpServer())
            .post("/collections-entries/bulk")
            .send({
                entryIds: ["entry-a"],
                action: { type: "status" },
            })
            .expect(400);

        expect(apply).not.toHaveBeenCalled();
    });

    it("rejects an anonymous caller with 401 and changes nothing", async () => {
        getSession.mockResolvedValue(null);

        await request(app.getHttpServer())
            .post("/collections-entries/bulk")
            .send({
                entryIds: ["entry-a"],
                action: { type: "remove" },
            })
            .expect(401);

        expect(apply).not.toHaveBeenCalled();
    });
});
