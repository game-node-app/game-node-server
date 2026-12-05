import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import {
    addTransactionalDataSource,
    deleteDataSourceByName,
    initializeTransactionalContext,
    StorageDriver,
} from "typeorm-transactional";
import { createNotificationTestDataSource } from "../../../../test/notifications/notification-test-harness";
import { CollectionsOrderingService } from "./collections-ordering.service";
import { CollectionsEntriesService } from "../collections-entries.service";
import { CollectionsService } from "../../collections.service";
import { CollectionEntry } from "../entities/collection-entry.entity";
import { CollectionEntryToCollection } from "../entities/collection-entry-to-collection.entity";
import { Collection } from "../../entities/collection.entity";
import { Profile } from "../../../profile/entities/profile.entity";
import { UserFollow } from "../../../follow/entity/user-follow.entity";
import { UserGameCover } from "../../../game/game-cover/entities/user-game-cover.entity";
import { Game } from "../../../game/game-repository/entities/game.entity";
import { LibraryAccessService } from "../../../libraries/library-access.service";
import { LibraryVisibility } from "../../../libraries/library-visibility.constants";
import { CollectionEntryStatus } from "../collections-entries.constants";

describe("CollectionsOrderingService full reorder (MySQL)", () => {
    let source: DataSource;
    let ordering: CollectionsOrderingService;
    let entries: CollectionsEntriesService;

    const owner = randomUUID();
    const otherOwner = randomUUID();
    const collectionId = randomUUID();
    const otherCollectionId = randomUUID();
    const entryIds = {
        a: randomUUID(),
        b: randomUUID(),
        c: randomUUID(),
        outside: randomUUID(),
    };
    const otherEntryIds = {
        a: randomUUID(),
        b: randomUUID(),
    };
    const gameIds = [930001, 930002, 930003, 930004, 930005];

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        initializeTransactionalContext({
            storageDriver: StorageDriver.ASYNC_LOCAL_STORAGE,
        });
        addTransactionalDataSource(source);

        await source.query(
            `INSERT IGNORE INTO game (id, name, slug) VALUES ${gameIds.map(() => "(?, ?, ?)").join(", ")}`,
            gameIds.flatMap((gameId) => [
                gameId,
                `Ordering fixture ${gameId}`,
                `ordering-${gameId}`,
            ]),
        );
        for (const [index, userId] of [owner, otherOwner].entries()) {
            await source.query(
                "INSERT INTO `profile` (`userId`, `username`, `libraryVisibility`) VALUES (?, ?, ?)",
                [
                    userId,
                    `ordering${index}${randomUUID().slice(0, 8)}`,
                    LibraryVisibility.Public,
                ],
            );
            await source.query("INSERT INTO `library` (`userId`) VALUES (?)", [
                userId,
            ]);
        }
        await source.query(
            "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`) VALUES (?, ?, 'Ordering', 1), (?, ?, 'Foreign', 1)",
            [collectionId, owner, otherCollectionId, otherOwner],
        );

        const allEntries = [
            [entryIds.a, owner, gameIds[0]],
            [entryIds.b, owner, gameIds[1]],
            [entryIds.c, owner, gameIds[2]],
            [entryIds.outside, owner, gameIds[3]],
            [otherEntryIds.a, otherOwner, gameIds[0]],
            [otherEntryIds.b, otherOwner, gameIds[1]],
        ];
        await source.query(
            `INSERT INTO \`collection_entry\` (\`id\`, \`libraryUserId\`, \`gameId\`, \`visibility\`, \`status\`) VALUES ${allEntries.map(() => "(?, ?, ?, ?, ?)").join(", ")}`,
            allEntries.flatMap(([entryId, libraryUserId, gameId]) => [
                entryId,
                libraryUserId,
                gameId,
                LibraryVisibility.Public,
                CollectionEntryStatus.PLANNED,
            ]),
        );
        await source.query(
            "INSERT INTO `collection_entry_collections_collection` (`collectionEntryId`, `collectionId`, `order`) VALUES (?, ?, 1000), (?, ?, 2000), (?, ?, 3000)",
            [
                entryIds.a,
                collectionId,
                entryIds.b,
                collectionId,
                entryIds.c,
                collectionId,
            ],
        );
        await source.query(
            "INSERT INTO `collection_entry_collections_collection` (`collectionEntryId`, `collectionId`, `order`) VALUES (?, ?, 1000), (?, ?, 2000)",
            [
                otherEntryIds.a,
                otherCollectionId,
                otherEntryIds.b,
                otherCollectionId,
            ],
        );

        ordering = new CollectionsOrderingService(
            source.getRepository(CollectionEntryToCollection),
        );

        const libraryAccess = new LibraryAccessService(
            source.getRepository(Profile),
            source.getRepository(UserFollow),
            source.getRepository(CollectionEntry),
        );
        const collections = new CollectionsService(
            source.getRepository(Collection),
            { isSupporter: jest.fn(async () => false) } as any,
            undefined,
            libraryAccess,
            { enqueue: jest.fn() } as any,
        );
        entries = new CollectionsEntriesService(
            source.getRepository(CollectionEntry),
            source.getRepository(CollectionEntryToCollection),
            { register: jest.fn() } as any,
            { addTrackingJob: jest.fn() } as any,
            { registerLevelExpIncreaseActivity: jest.fn() } as any,
            collections,
            {
                findOneByIdOrFail: (id: number, dto?: any) =>
                    source.getRepository(Game).findOneOrFail({
                        where: { id },
                        relations: dto?.relations,
                    }),
            } as any,
            source.getRepository(UserGameCover),
            undefined,
            libraryAccess,
        );
    }, 120000);

    afterAll(async () => {
        deleteDataSourceByName("default");
        if (source?.isInitialized) {
            await source.query(
                "DELETE FROM `collection_entry` WHERE `libraryUserId` IN (?, ?)",
                [owner, otherOwner],
            );
            await source.query(
                "DELETE FROM `collection` WHERE `libraryUserId` IN (?, ?)",
                [owner, otherOwner],
            );
            await source.query(
                "DELETE FROM `library` WHERE `userId` IN (?, ?)",
                [owner, otherOwner],
            );
            await source.query(
                "DELETE FROM `profile` WHERE `userId` IN (?, ?)",
                [owner, otherOwner],
            );
            await source.query(
                `DELETE FROM \`game\` WHERE \`id\` IN (${gameIds.map(() => "?").join(", ")})`,
                gameIds,
            );
            await source.destroy();
        }
    });

    async function storedOrder(collection = collectionId) {
        const rows: { collectionEntryId: string; order: number }[] =
            await source.query(
                "SELECT `collectionEntryId`, `order` FROM `collection_entry_collections_collection` WHERE `collectionId` = ? ORDER BY `collectionEntryId`",
                [collection],
            );
        return Object.fromEntries(
            rows.map((row) => [row.collectionEntryId, Number(row.order)]),
        );
    }

    it("returns the saved order from the collection listing", async () => {
        const newOrder = [entryIds.c, entryIds.a, entryIds.b];

        await ordering.saveCollectionOrder(owner, collectionId, {
            entryIds: newOrder,
        });

        expect(await storedOrder()).toEqual({
            [entryIds.a]: 2000,
            [entryIds.b]: 3000,
            [entryIds.c]: 1000,
        });
        const [listed] = await entries.findAllByCollectionIdWithPermissions(
            owner,
            collectionId,
            { orderBy: { userCustom: "ASC" } },
        );
        expect(listed.map((entry) => entry.id)).toEqual(newOrder);
    });

    it("rejects a list missing an entry with 409 and keeps the order", async () => {
        const before = await storedOrder();

        await expect(
            ordering.saveCollectionOrder(owner, collectionId, {
                entryIds: [entryIds.c, entryIds.a],
            }),
        ).rejects.toMatchObject({ status: 409 });
        expect(await storedOrder()).toEqual(before);
    });

    it("rejects a list with an extra id with 409 and keeps the order", async () => {
        const before = await storedOrder();

        await expect(
            ordering.saveCollectionOrder(owner, collectionId, {
                entryIds: [
                    entryIds.c,
                    entryIds.a,
                    entryIds.b,
                    entryIds.outside,
                ],
            }),
        ).rejects.toMatchObject({ status: 409 });
        expect(await storedOrder()).toEqual(before);
    });

    it("rejects a list with a duplicated id with 409 and keeps the order", async () => {
        const before = await storedOrder();

        await expect(
            ordering.saveCollectionOrder(owner, collectionId, {
                entryIds: [entryIds.c, entryIds.a, entryIds.a],
            }),
        ).rejects.toMatchObject({ status: 409 });
        expect(await storedOrder()).toEqual(before);
    });

    it("rejects another user's collection with 403 or 404 and keeps its order", async () => {
        const before = await storedOrder(otherCollectionId);
        const error = await ordering
            .saveCollectionOrder(owner, otherCollectionId, {
                entryIds: [otherEntryIds.b, otherEntryIds.a],
            })
            .catch((thrown) => thrown);

        expect([403, 404]).toContain(error?.getStatus?.());
        expect(await storedOrder(otherCollectionId)).toEqual(before);
        await expect(
            ordering.saveCollectionOrder(owner, randomUUID(), {
                entryIds: [],
            }),
        ).rejects.toMatchObject({ status: 404 });
    });

    it("serializes a single-entry reorder with a full reorder by locking the collection row", async () => {
        // Hold the same row lock saveCollectionOrder takes before reordering.
        const runner = source.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            await runner.query(
                "SELECT `id` FROM `collection` WHERE `id` = ? FOR UPDATE",
                [collectionId],
            );
            const pending = ordering.reOrderEntryInCollection(owner, {
                collectionId,
                entryId: entryIds.a,
                previousEntryId: entryIds.b,
            });
            const outcome = await Promise.race([
                pending.then(() => "finished" as const),
                new Promise<"blocked">((resolve) =>
                    setTimeout(() => resolve("blocked"), 250),
                ),
            ]);

            expect(outcome).toBe("blocked");

            await runner.commitTransaction();
            await pending;
        } finally {
            if (runner.isTransactionActive) {
                await runner.rollbackTransaction();
            }
            await runner.release();
        }

        // entryIds.b was the last entry, so the reorder moves a after it.
        expect((await storedOrder())[entryIds.a]).toBe(4000);
    });
});
