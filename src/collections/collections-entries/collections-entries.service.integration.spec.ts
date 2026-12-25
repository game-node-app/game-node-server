import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { DataSource } from "typeorm";
import {
    addTransactionalDataSource,
    deleteDataSourceByName,
    initializeTransactionalContext,
    StorageDriver,
} from "typeorm-transactional";
import { createNotificationTestDataSource } from "../../../test/notifications/notification-test-harness";
import { CollectionEntry } from "./entities/collection-entry.entity";
import { CollectionEntryToCollection } from "./entities/collection-entry-to-collection.entity";
import { CollectionEntryStatusHistory } from "./entities/collection-entry-status-history.entity";
import { CollectionsEntriesService } from "./collections-entries.service";
import { CollectionsService } from "../collections.service";
import { Collection } from "../entities/collection.entity";
import { Profile } from "../../profile/entities/profile.entity";
import { UserFollow } from "../../follow/entity/user-follow.entity";
import { UserGameCover } from "../../game/game-cover/entities/user-game-cover.entity";
import { Game } from "../../game/game-repository/entities/game.entity";
import { Review } from "../../reviews/entities/review.entity";
import { LibraryAccessService } from "../../libraries/library-access.service";
import {
    LibraryAudience,
    LibraryVisibility,
} from "../../libraries/library-visibility.constants";
import { CollectionEntryStatus } from "./collections-entries.constants";
import { FindCollectionEntriesDto } from "./dto/find-collection-entries.dto";
import { FindCollectionEntriesForCollectionIdDto } from "./dto/find-collection-entries-for-collection-id.dto";
import { CreateUpdateCollectionEntryDto } from "./dto/create-update-collection-entry.dto";
import {
    EGameCategory,
    EGameStatus,
} from "../../game/game-repository/game-repository.constants";
import { LevelIncreaseActivities } from "../../level/level.constants";
import { UserPlaytimeSource } from "../../playtime/playtime.constants";
import { LibrarySummaryService } from "./summary/library-summary.service";
import { LibrarySummaryFacet } from "./summary/library-summary.constants";
import { FindLibrarySummaryDto } from "./summary/dto/find-library-summary.dto";
import {
    applyCollectionEntriesSort,
    buildCollectionEntriesQuery,
} from "./collection-entries-query.builder";
import type { CollectionEntriesQueryParams } from "./collection-entries-query.builder";

describe("CollectionsEntriesService permissions (MySQL)", () => {
    let source: DataSource;
    let entries: CollectionsEntriesService;
    let levels: { registerLevelExpIncreaseActivity: jest.Mock };

    const owner = randomUUID();
    const follower = randomUUID();
    const viewer = randomUUID();
    const hiddenOwner = randomUUID();
    const relatedOwner = randomUUID();
    const searchOwner = randomUUID();
    const historyOwner = randomUUID();
    const historyRelatedOwner = randomUUID();
    const userIds = [
        owner,
        follower,
        viewer,
        hiddenOwner,
        relatedOwner,
        searchOwner,
        historyOwner,
        historyRelatedOwner,
    ];
    const historyCollectionId = randomUUID();

    const entryIds = {
        noCollection: randomUUID(),
        privateCollection: randomUUID(),
        followers: randomUUID(),
        private: randomUUID(),
        hiddenLibrary: randomUUID(),
        relatedParent: randomUUID(),
        relatedDlc: randomUUID(),
        relatedExpansion: randomUUID(),
    };
    const privateCollectionId = randomUUID();

    const searchCollectionId = randomUUID();
    const lateGameId = 900015;
    const searchGames = {
        halo3: { id: 900001, name: "Halo 3" },
        haloInfinite: { id: 900002, name: "Halo Infinite" },
        halo4: { id: 900003, name: "Halo 4" },
        halo2: { id: 900004, name: "Halo 2" },
        minecraft: { id: 900005, name: "Minecraft" },
        zelda: {
            id: 900006,
            name: "The Legend of Zelda: Breath of the Wild",
        },
        twoAliases: { id: 900007, name: "Two Aliases Game" },
        halfLife2: { id: 900008, name: "Half-Life 2" },
        pokemon: { id: 900009, name: "Pokémon: Let's Go, Pikachu!" },
        assassins: { id: 900010, name: "Assassin's Creed" },
        orangeJuice: { id: 900011, name: "100% Orange Juice" },
        orLiteral: { id: 900012, name: "Or 1 1 The Game" },
        dlcBase: { id: 900013, name: "Search DLC Base" },
        dlcAddon: {
            id: 900014,
            name: "Search DLC Addon",
            category: EGameCategory.DlcAddon,
        },
    };
    const searchEntryIds = {
        halo3: randomUUID(),
        haloInfinite: randomUUID(),
        halo4: randomUUID(),
        minecraft: randomUUID(),
        zelda: randomUUID(),
        twoAliases: randomUUID(),
        halfLife2: randomUUID(),
        pokemon: randomUUID(),
        assassins: randomUUID(),
        orangeJuice: randomUUID(),
        orLiteral: randomUUID(),
        dlcBase: randomUUID(),
        dlcAddon: randomUUID(),
    };
    const orderFixtures = Array.from({ length: 25 }, (_, index) => ({
        gameId: 902001 + index,
        entryId: randomUUID(),
        name: `Order Fixture ${String(index + 1).padStart(2, "0")}`,
        createdAt: `2026-02-01 00:00:${String(index).padStart(2, "0")}.000000`,
    }));

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        initializeTransactionalContext({
            storageDriver: StorageDriver.ASYNC_LOCAL_STORAGE,
        });
        addTransactionalDataSource(source);

        await source.query(
            "INSERT IGNORE INTO game (id, name, slug) VALUES (2, 'Two', 'two'), (3, 'Three', 'three'), (4, 'Four', 'four'), (5, 'Five', 'five')",
        );
        for (const [index, userId] of userIds.entries()) {
            await source.query(
                "INSERT INTO `profile` (`userId`, `username`, `libraryVisibility`) VALUES (?, ?, ?)",
                [
                    userId,
                    `ce${index}${randomUUID().slice(0, 8)}`,
                    userId === hiddenOwner
                        ? LibraryVisibility.Private
                        : LibraryVisibility.Public,
                ],
            );
            await source.query("INSERT INTO `library` (`userId`) VALUES (?)", [
                userId,
            ]);
        }
        await source.query(
            "INSERT INTO `user_follow` (`followerUserId`, `followedUserId`) VALUES (?, ?), (?, ?)",
            [follower, owner, follower, relatedOwner],
        );
        await source.query(
            "INSERT IGNORE INTO `game_platform` (`id`, `name`, `abbreviation`) VALUES (6, 'PC', 'PC')",
        );
        await source.query(
            "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`) VALUES (?, ?, 'History', 1)",
            [historyCollectionId, historyOwner],
        );

        const insertEntry = (
            id: string,
            libraryUserId: string,
            gameId: number,
            visibility: LibraryVisibility,
            extra: {
                status?: CollectionEntryStatus;
                isFavorite?: boolean;
            } = {},
        ) =>
            source.query(
                "INSERT INTO `collection_entry` (`id`, `libraryUserId`, `gameId`, `visibility`, `status`, `isFavorite`) VALUES (?, ?, ?, ?, ?, ?)",
                [
                    id,
                    libraryUserId,
                    gameId,
                    visibility,
                    extra.status ?? CollectionEntryStatus.PLANNED,
                    extra.isFavorite ?? false,
                ],
            );

        await insertEntry(
            entryIds.noCollection,
            owner,
            1,
            LibraryVisibility.Public,
        );
        await insertEntry(
            entryIds.privateCollection,
            owner,
            2,
            LibraryVisibility.Public,
            { isFavorite: true },
        );
        await insertEntry(
            entryIds.followers,
            owner,
            3,
            LibraryVisibility.Followers,
            { status: CollectionEntryStatus.FINISHED },
        );
        await insertEntry(
            entryIds.private,
            owner,
            4,
            LibraryVisibility.Private,
        );
        await insertEntry(
            entryIds.hiddenLibrary,
            hiddenOwner,
            1,
            LibraryVisibility.Public,
        );
        await insertEntry(
            entryIds.relatedParent,
            relatedOwner,
            1,
            LibraryVisibility.Public,
        );
        await insertEntry(
            entryIds.relatedDlc,
            relatedOwner,
            2,
            LibraryVisibility.Private,
        );
        await insertEntry(
            entryIds.relatedExpansion,
            relatedOwner,
            3,
            LibraryVisibility.Public,
        );

        await source.query(
            "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`) VALUES (?, ?, 'Private', 0)",
            [privateCollectionId, owner],
        );
        await source.query(
            "INSERT INTO `collection_entry_collections_collection` (`collectionEntryId`, `collectionId`) VALUES (?, ?)",
            [entryIds.privateCollection, privateCollectionId],
        );

        const gameRows = Object.values(searchGames);
        await source.query(
            `INSERT IGNORE INTO game (id, name, slug, category) VALUES ${gameRows.map(() => "(?, ?, ?, ?)").join(", ")}`,
            gameRows.flatMap((game) => [
                game.id,
                game.name,
                `search-${game.id}`,
                "category" in game ? game.category : EGameCategory.Main,
            ]),
        );
        await source.query(
            `INSERT IGNORE INTO game_alternative_name (id, name, gameId) VALUES ${Array.from({ length: 3 }, () => "(?, ?, ?)").join(", ")}`,
            [
                920001,
                "BOTW",
                searchGames.zelda.id,
                920002,
                "Alpha Beta",
                searchGames.twoAliases.id,
                920003,
                "Gamma Delta",
                searchGames.twoAliases.id,
            ],
        );

        await insertEntry(
            searchEntryIds.halo3,
            searchOwner,
            searchGames.halo3.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.haloInfinite,
            searchOwner,
            searchGames.haloInfinite.id,
            LibraryVisibility.Public,
            { isFavorite: true },
        );
        await insertEntry(
            searchEntryIds.halo4,
            searchOwner,
            searchGames.halo4.id,
            LibraryVisibility.Private,
        );
        await insertEntry(
            searchEntryIds.minecraft,
            searchOwner,
            searchGames.minecraft.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.zelda,
            searchOwner,
            searchGames.zelda.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.twoAliases,
            searchOwner,
            searchGames.twoAliases.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.halfLife2,
            searchOwner,
            searchGames.halfLife2.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.pokemon,
            searchOwner,
            searchGames.pokemon.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.assassins,
            searchOwner,
            searchGames.assassins.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.orangeJuice,
            searchOwner,
            searchGames.orangeJuice.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.orLiteral,
            searchOwner,
            searchGames.orLiteral.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.dlcBase,
            searchOwner,
            searchGames.dlcBase.id,
            LibraryVisibility.Public,
        );
        await insertEntry(
            searchEntryIds.dlcAddon,
            searchOwner,
            searchGames.dlcAddon.id,
            LibraryVisibility.Public,
        );

        await source.query(
            `INSERT IGNORE INTO game (id, name, slug, category) VALUES ${orderFixtures.map(() => "(?, ?, ?, ?)").join(", ")}`,
            orderFixtures.flatMap((game) => [
                game.gameId,
                game.name,
                `search-${game.gameId}`,
                EGameCategory.Main,
            ]),
        );
        await source.query(
            `INSERT INTO collection_entry (id, libraryUserId, gameId, visibility, status, isFavorite, createdAt) VALUES ${orderFixtures.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
            orderFixtures.flatMap((game) => [
                game.entryId,
                searchOwner,
                game.gameId,
                LibraryVisibility.Public,
                CollectionEntryStatus.PLANNED,
                false,
                game.createdAt,
            ]),
        );

        await source.query(
            "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`) VALUES (?, ?, 'Search Halo', 1)",
            [searchCollectionId, searchOwner],
        );
        await source.query(
            "INSERT INTO `collection_entry_collections_collection` (`collectionEntryId`, `collectionId`) VALUES (?, ?)",
            [searchEntryIds.halo3, searchCollectionId],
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
            (levels = { registerLevelExpIncreaseActivity: jest.fn() }) as any,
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

        // The join tables persist across runs, so replace instead of only adding.
        await source
            .createQueryBuilder()
            .relation(Game, "dlcs")
            .of(1)
            .remove(2);
        await source.createQueryBuilder().relation(Game, "dlcs").of(1).add(2);
        await source
            .createQueryBuilder()
            .relation(Game, "expansions")
            .of(1)
            .remove(3);
        await source
            .createQueryBuilder()
            .relation(Game, "expansions")
            .of(1)
            .add(3);
    }, 120000);

    afterAll(async () => {
        deleteDataSourceByName("default");
        if (source?.isInitialized) {
            await source.query(
                `DELETE FROM \`user_follow\` WHERE \`followerUserId\` IN (${userIds.map(() => "?").join(", ")}) OR \`followedUserId\` IN (${userIds.map(() => "?").join(", ")})`,
                [...userIds, ...userIds],
            );
            await source.query(
                `DELETE FROM \`library\` WHERE \`userId\` IN (${userIds.map(() => "?").join(", ")})`,
                userIds,
            );
            await source.query(
                `DELETE FROM \`profile\` WHERE \`userId\` IN (${userIds.map(() => "?").join(", ")})`,
                userIds,
            );
            await source.destroy();
        }
    });

    function ids(collectionEntries: CollectionEntry[]) {
        return collectionEntries.map((entry) => entry.id).sort();
    }

    it("lists only the levels the viewer may see, ignoring collection privacy", async () => {
        const [anonymousEntries, anonymousTotal] =
            await entries.findAllByUserIdWithPermissions(undefined, owner, {});
        expect(ids(anonymousEntries)).toEqual(
            [entryIds.noCollection, entryIds.privateCollection].sort(),
        );
        expect(anonymousTotal).toBe(2);
        expect(
            anonymousEntries.find(
                (entry) => entry.id === entryIds.privateCollection,
            )!.collections,
        ).toEqual([]);

        const [followerEntries, followerTotal] =
            await entries.findAllByUserIdWithPermissions(follower, owner, {});
        expect(ids(followerEntries)).toEqual(
            [
                entryIds.noCollection,
                entryIds.privateCollection,
                entryIds.followers,
            ].sort(),
        );
        expect(followerTotal).toBe(3);
    });

    it("shows every entry and collection to the owner", async () => {
        const [ownedEntries, total] =
            await entries.findAllByUserIdWithPermissions(owner, owner, {});

        expect(total).toBe(4);
        expect(
            ownedEntries
                .find((entry) => entry.id === entryIds.privateCollection)!
                .collections.map((collection) => collection.id),
        ).toEqual([privateCollectionId]);
    });

    it("returns an empty page for a hidden library", async () => {
        await expect(
            entries.findAllByUserIdWithPermissions(viewer, hiddenOwner, {}),
        ).resolves.toEqual([[], 0]);
    });

    it("keeps status totals over the visible entries", async () => {
        const [finishedEntries, finishedTotal] =
            await entries.findAllByUserIdWithPermissions(follower, owner, {
                status: [CollectionEntryStatus.FINISHED],
            });
        expect(ids(finishedEntries)).toEqual([entryIds.followers]);
        expect(finishedTotal).toBe(1);
    });

    it("keeps custom cover totals over the visible entries", async () => {
        await source.query(
            "INSERT IGNORE INTO `game_cover_option` (`gameId`, `kind`, `origin`, `igdbId`, `label`) VALUES (1, 'alternative', 'cover', 999999, 'fixture')",
        );
        const [{ id: coverOptionId }] = await source.query(
            "SELECT `id` FROM `game_cover_option` WHERE `origin` = 'cover' AND `igdbId` = 999999",
        );
        await source.query(
            "INSERT IGNORE INTO `user_game_cover` (`userId`, `gameId`, `coverOptionId`) VALUES (?, 1, ?), (?, 3, ?)",
            [owner, coverOptionId, owner, coverOptionId],
        );

        const [anonymousEntries, anonymousTotal] =
            await entries.findAllByUserIdWithPermissions(undefined, owner, {
                hasCustomCover: true,
            });
        expect(ids(anonymousEntries)).toEqual([entryIds.noCollection]);
        expect(anonymousTotal).toBe(1);

        const [ownedEntries, ownedTotal] =
            await entries.findAllByUserIdWithPermissions(owner, owner, {
                hasCustomCover: true,
            });
        expect(ids(ownedEntries)).toEqual(
            [entryIds.noCollection, entryIds.followers].sort(),
        );
        expect(ownedTotal).toBe(2);
    });

    it("applies the same rule to favorites and strips private collections", async () => {
        const [favoriteEntries, favoriteTotal] =
            await entries.findFavoritesByUserId(viewer, owner, {});

        expect(ids(favoriteEntries)).toEqual([entryIds.privateCollection]);
        expect(favoriteTotal).toBe(1);
        expect(favoriteEntries[0].collections).toEqual([]);
    });

    it("returns the same 404 for a hidden entry as for a missing one", async () => {
        const hiddenError = await entries
            .findOneByIdForViewer(undefined, entryIds.followers)
            .catch((thrown) => thrown);
        const missingError = await entries
            .findOneByIdForViewer(undefined, randomUUID())
            .catch((thrown) => thrown);

        expect(hiddenError.getStatus()).toBe(404);
        expect(hiddenError.getResponse()).toEqual(missingError.getResponse());
    });

    it("resolves the by-game read with the viewer", async () => {
        await expect(
            entries.findOneByUserIdAndGameIdForViewer(undefined, owner, 3),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
            entries.findOneByUserIdAndGameIdForViewer(follower, owner, 3),
        ).resolves.toMatchObject({ id: entryIds.followers });
    });

    it("strips private collections from a visible entry for a visitor", async () => {
        const entry = await entries.findOneByIdForViewer(
            undefined,
            entryIds.privateCollection,
        );
        expect(entry.collections).toEqual([]);
    });

    it("applies access to related entries, owned-platform icons and collections", async () => {
        const relatedForVisitor = await entries.findRelatedEntriesForViewer(
            undefined,
            entryIds.relatedParent,
        );
        expect(relatedForVisitor.dlcs).toEqual([]);
        expect(relatedForVisitor.expansions.map((entry) => entry.id)).toEqual([
            entryIds.relatedExpansion,
        ]);

        const relatedForOwner = await entries.findRelatedEntriesForViewer(
            relatedOwner,
            entryIds.relatedParent,
        );
        expect(relatedForOwner.dlcs.map((entry) => entry.id)).toEqual([
            entryIds.relatedDlc,
        ]);

        await expect(
            entries.findIconsForOwnedPlatformsForViewer(
                undefined,
                entryIds.followers,
            ),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
            entries.findIconsForOwnedPlatformsForViewer(
                undefined,
                entryIds.noCollection,
            ),
        ).resolves.toEqual([]);

        const [collectionEntries, collectionTotal] =
            await entries.findAllByCollectionIdWithPermissions(
                undefined,
                privateCollectionId,
            );
        expect([collectionEntries, collectionTotal]).toEqual([[], 0]);
        const [ownedCollectionEntries] =
            await entries.findAllByCollectionIdWithPermissions(
                owner,
                privateCollectionId,
            );
        expect(ownedCollectionEntries.map((entry) => entry.id)).toEqual([
            entryIds.privateCollection,
        ]);
    });

    describe("library search", () => {
        function searchLibrary(
            search: string,
            dto: FindCollectionEntriesDto = {},
            viewerId?: string,
        ) {
            return entries.findAllByUserIdWithPermissions(
                viewerId,
                searchOwner,
                {
                    ...dto,
                    search,
                },
            );
        }

        it("matches title and alternative-name substrings with the original names", async () => {
            const [haloEntries, haloTotal] = await searchLibrary("halo");
            expect(ids(haloEntries)).toEqual(
                [searchEntryIds.halo3, searchEntryIds.haloInfinite].sort(),
            );
            expect(haloTotal).toBe(2);
            expect(
                haloEntries.find((entry) => entry.id === searchEntryIds.halo3)!
                    .game.name,
            ).toBe("Halo 3");

            const [zeldaEntries, zeldaTotal] = await searchLibrary("botw");
            expect(ids(zeldaEntries)).toEqual([searchEntryIds.zelda]);
            expect(zeldaTotal).toBe(1);
        });

        it("matches a partial word", async () => {
            const [found, total] = await searchLibrary("minec");

            expect(ids(found)).toEqual([searchEntryIds.minecraft]);
            expect(total).toBe(1);
        });

        it("does not match across two aliases or out-of-order words", async () => {
            await expect(searchLibrary("beta gamma")).resolves.toEqual([[], 0]);
            await expect(searchLibrary("life half")).resolves.toEqual([[], 0]);

            const [found, total] = await searchLibrary("alpha");
            expect(ids(found)).toEqual([searchEntryIds.twoAliases]);
            expect(total).toBe(1);
        });

        it.each([
            ["Assassin's Creed", searchEntryIds.assassins],
            ["Assassin’s Creed", searchEntryIds.assassins],
            ["assassins creed", searchEntryIds.assassins],
            ["POKEMON LETS GO", searchEntryIds.pokemon],
            ["pokémon", searchEntryIds.pokemon],
            ["Poke\u0301mon", searchEntryIds.pokemon],
            ["half life 2", searchEntryIds.halfLife2],
            ["half-life", searchEntryIds.halfLife2],
        ])("normalizes %p like catalog search", async (search, expectedId) => {
            const [found, total] = await searchLibrary(search);

            expect(ids(found)).toEqual([expectedId]);
            expect(total).toBe(1);
        });

        it("treats wildcard characters as literal text", async () => {
            const [found, total] = await searchLibrary("100%");

            expect(ids(found)).toEqual([searchEntryIds.orangeJuice]);
            expect(total).toBe(1);
        });

        it("treats SQL-like text as literal text", async () => {
            const [found, total] = await searchLibrary("' OR 1=1 --");

            expect(ids(found)).toEqual([searchEntryIds.orLiteral]);
            expect(total).toBe(1);
        });

        it.each(["%%%", "'", "_"])(
            "returns an empty page for %p when normalization leaves nothing",
            async (search) => {
                await expect(searchLibrary(search)).resolves.toEqual([[], 0]);
            },
        );

        it("never returns a catalog game without an entry in the library", async () => {
            await expect(searchLibrary("halo 2")).resolves.toEqual([[], 0]);
        });

        it("finds an entry added after an earlier search", async () => {
            await expect(searchLibrary("late arrival")).resolves.toEqual([
                [],
                0,
            ]);

            await source.query(
                "DELETE FROM `collection_entry` WHERE `gameId` = ?",
                [lateGameId],
            );
            await source.query("DELETE FROM `game` WHERE `id` = ?", [
                lateGameId,
            ]);
            await source.query(
                "INSERT INTO `game` (`id`, `name`, `slug`) VALUES (?, 'Late Arrival', 'late-arrival')",
                [lateGameId],
            );
            const lateEntryId = randomUUID();
            await source.query(
                "INSERT INTO `collection_entry` (`id`, `libraryUserId`, `gameId`, `visibility`, `status`, `isFavorite`) VALUES (?, ?, ?, ?, ?, ?)",
                [
                    lateEntryId,
                    searchOwner,
                    lateGameId,
                    LibraryVisibility.Public,
                    CollectionEntryStatus.PLANNED,
                    false,
                ],
            );

            const [found, total] = await searchLibrary("late arrival");
            expect(ids(found)).toEqual([lateEntryId]);
            expect(total).toBe(1);
        });

        it("does not return or count a private entry for an anonymous viewer", async () => {
            const [anonymousEntries, anonymousTotal] =
                await searchLibrary("halo");
            expect(ids(anonymousEntries)).not.toContain(searchEntryIds.halo4);
            expect(anonymousTotal).toBe(2);

            const [, ownerTotal] = await searchLibrary("halo", {}, searchOwner);
            expect(ownerTotal).toBe(3);
        });

        it("returns an empty page for a hidden library", async () => {
            await expect(
                entries.findAllByUserIdWithPermissions(viewer, hiddenOwner, {
                    search: "notification",
                }),
            ).resolves.toEqual([[], 0]);
        });

        it("keeps the default category filter and honors an explicit one", async () => {
            const dto = plainToInstance(FindCollectionEntriesDto, {
                search: "search dlc",
            });
            const [baseEntries, baseTotal] =
                await entries.findAllByUserIdWithPermissions(
                    undefined,
                    searchOwner,
                    dto,
                );
            expect(ids(baseEntries)).toEqual([searchEntryIds.dlcBase]);
            expect(baseTotal).toBe(1);

            const [dlcEntries, dlcTotal] = await searchLibrary("search dlc", {
                gameFilters: { category: [EGameCategory.DlcAddon] },
            });
            expect(ids(dlcEntries)).toEqual([searchEntryIds.dlcAddon]);
            expect(dlcTotal).toBe(1);
        });

        it("narrows the favorites listing", async () => {
            const [found, total] = await entries.findFavoritesByUserId(
                undefined,
                searchOwner,
                { search: "halo" },
            );

            expect(ids(found)).toEqual([searchEntryIds.haloInfinite]);
            expect(total).toBe(1);
        });

        it("narrows the collection listing", async () => {
            const [found, total] =
                await entries.findAllByCollectionIdWithPermissions(
                    undefined,
                    searchCollectionId,
                    { search: "halo" },
                );
            expect(ids(found)).toEqual([searchEntryIds.halo3]);
            expect(total).toBe(1);

            await expect(
                entries.findAllByCollectionIdWithPermissions(
                    undefined,
                    searchCollectionId,
                    { search: "half" },
                ),
            ).resolves.toEqual([[], 0]);
        });

        it("keeps ordering, pagination and filtered totals", async () => {
            const [found, total] = await searchLibrary("order fixture", {
                orderBy: { addedDate: "DESC" },
                offset: 20,
                limit: 20,
            });

            expect(total).toBe(25);
            expect(found.map((entry) => entry.id)).toEqual(
                [4, 3, 2, 1, 0].map((index) => orderFixtures[index].entryId),
            );
        });

        it("keeps the unfiltered listing for a blank search", async () => {
            const [plainEntries, plainTotal] =
                await entries.findAllByUserIdWithPermissions(
                    searchOwner,
                    searchOwner,
                    {},
                );
            const [blankEntries, blankTotal] = await searchLibrary(
                "   ",
                {},
                searchOwner,
            );

            expect(ids(blankEntries)).toEqual(ids(plainEntries));
            expect(blankTotal).toBe(plainTotal);
        });
    });

    describe("library status history", () => {
        const historyRows = (userId: string, gameId: number) =>
            source.getRepository(CollectionEntryStatusHistory).find({
                where: { libraryUserId: userId, gameId },
                order: { id: "ASC" },
            });
        const entryFor = (userId: string, gameId: number) =>
            source
                .getRepository(CollectionEntry)
                .findOneByOrFail({ libraryUserId: userId, gameId });
        const dto = (extra: Record<string, unknown> = {}) => ({
            gameId: 1,
            status: CollectionEntryStatus.FINISHED,
            collectionIds: [historyCollectionId],
            platformIds: [6],
            ...extra,
        });
        const gameFinishedCalls = () =>
            levels.registerLevelExpIncreaseActivity.mock.calls.filter(
                ([, activity]) =>
                    activity === LevelIncreaseActivities.GAME_FINISHED,
            );

        it("appends one row per change and grants XP only on the first finish", async () => {
            levels.registerLevelExpIncreaseActivity.mockClear();

            await entries.createOrUpdate(historyOwner, dto());
            await entries.createOrUpdate(
                historyOwner,
                dto({ status: CollectionEntryStatus.PLANNED }),
            );
            await entries.createOrUpdate(historyOwner, dto());
            // Re-saving without a status change must not append.
            await entries.createOrUpdate(historyOwner, dto());

            const rows = await historyRows(historyOwner, 1);
            expect(
                rows.map((row) => [row.fromStatus, row.toStatus, row.source]),
            ).toEqual([
                [null, CollectionEntryStatus.FINISHED, "manual"],
                [
                    CollectionEntryStatus.FINISHED,
                    CollectionEntryStatus.PLANNED,
                    "manual",
                ],
                [
                    CollectionEntryStatus.PLANNED,
                    CollectionEntryStatus.FINISHED,
                    "manual",
                ],
            ]);
            expect(rows.every((row) => row.occurredAt instanceof Date)).toBe(
                true,
            );
            expect(gameFinishedCalls()).toHaveLength(1);
        });

        it("keeps history and the first finish after deleting and re-adding", async () => {
            const first = await entryFor(historyOwner, 1);
            await entries.delete(historyOwner, first.id);

            const afterDelete = await historyRows(historyOwner, 1);
            expect(afterDelete).toHaveLength(3);
            expect(afterDelete.map((row) => row.collectionEntryId)).toEqual([
                null,
                null,
                null,
            ]);
            const firstFinishId = afterDelete[0].id;

            levels.registerLevelExpIncreaseActivity.mockClear();
            await entries.createOrUpdate(historyOwner, dto());

            const afterReAdd = await historyRows(historyOwner, 1);
            expect(afterReAdd).toHaveLength(4);
            expect(afterReAdd[3]).toMatchObject({
                fromStatus: null,
                toStatus: CollectionEntryStatus.FINISHED,
                source: "manual",
            });
            expect(afterReAdd[0].id).toBe(firstFinishId);
            expect(gameFinishedCalls()).toHaveLength(0);
        });

        it("keeps the stored status dates when the status does not change", async () => {
            await entries.createOrUpdate(
                historyOwner,
                dto({ gameId: 2, status: CollectionEntryStatus.PLANNED }),
            );
            const plannedAt = new Date("2023-01-02T03:04:05Z");
            await source
                .getRepository(CollectionEntry)
                .update(
                    { libraryUserId: historyOwner, gameId: 2 },
                    { plannedAt },
                );

            await entries.createOrUpdate(
                historyOwner,
                dto({ gameId: 2, status: CollectionEntryStatus.PLANNED }),
            );

            const entry = await entryFor(historyOwner, 2);
            expect(entry.plannedAt?.getTime()).toBe(plannedAt.getTime());
            expect(await historyRows(historyOwner, 2)).toHaveLength(1);
        });

        it("keeps finishedAt unless the client supplies one", async () => {
            const stored = new Date("2024-05-06T07:08:09Z");
            await entries.createOrUpdate(
                historyOwner,
                dto({ gameId: 3, finishedAt: stored }),
            );
            await entries.createOrUpdate(historyOwner, dto({ gameId: 3 }));

            let entry = await entryFor(historyOwner, 3);
            expect(entry.finishedAt?.getTime()).toBe(stored.getTime());

            const supplied = new Date("2025-01-01T00:00:00Z");
            await entries.createOrUpdate(
                historyOwner,
                dto({ gameId: 3, finishedAt: supplied }),
            );

            entry = await entryFor(historyOwner, 3);
            expect(entry.finishedAt?.getTime()).toBe(supplied.getTime());
            expect(await historyRows(historyOwner, 3)).toHaveLength(1);
        });

        it("stores startedAt without touching the status or finish date", async () => {
            const finishedAt = new Date("2024-05-06T07:08:09Z");
            await entries.createOrUpdate(
                historyOwner,
                dto({ gameId: 5, finishedAt }),
            );
            const startedAt = new Date("2022-02-02T00:00:00Z");

            await entries.createOrUpdate(
                historyOwner,
                dto({ gameId: 5, startedAt }),
            );

            let entry = await entryFor(historyOwner, 5);
            expect(entry.startedAt?.getTime()).toBe(startedAt.getTime());
            expect(entry.status).toBe(CollectionEntryStatus.FINISHED);
            expect(entry.finishedAt?.getTime()).toBe(finishedAt.getTime());

            await entries.createOrUpdate(historyOwner, dto({ gameId: 5 }));

            entry = await entryFor(historyOwner, 5);
            expect(entry.startedAt?.getTime()).toBe(startedAt.getTime());
            expect(await historyRows(historyOwner, 5)).toHaveLength(1);
        });

        it("keeps a sent startedAt when the status changes", async () => {
            await entries.createOrUpdate(
                historyOwner,
                dto({ gameId: 2, status: CollectionEntryStatus.PLANNED }),
            );
            const startedAt = new Date("2022-02-02T00:00:00Z");

            await entries.createOrUpdate(
                historyOwner,
                dto({
                    gameId: 2,
                    status: CollectionEntryStatus.PLAYING,
                    startedAt,
                }),
            );

            const entry = await entryFor(historyOwner, 2);
            expect(entry.status).toBe(CollectionEntryStatus.PLAYING);
            expect(entry.startedAt?.getTime()).toBe(startedAt.getTime());
        });

        it("records import and related origins", async () => {
            await expect(
                entries.createForImport(historyRelatedOwner, 4, 6),
            ).resolves.toBe("imported");
            const imported = await historyRows(historyRelatedOwner, 4);
            expect(
                imported.map((row) => [
                    row.fromStatus,
                    row.toStatus,
                    row.source,
                ]),
            ).toEqual([[null, CollectionEntryStatus.PLANNED, "import"]]);

            await entries.createOrUpdate(
                historyRelatedOwner,
                dto({ gameId: 1, collectionIds: [], relatedGameIds: [2] }),
            );
            const related = await historyRows(historyRelatedOwner, 2);
            expect(
                related.map((row) => [
                    row.fromStatus,
                    row.toStatus,
                    row.source,
                ]),
            ).toEqual([[null, CollectionEntryStatus.FINISHED, "related"]]);
        });
    });

    describe("create-update entry validation", () => {
        const pipe = new ValidationPipe({
            transform: true,
            transformOptions: { enableImplicitConversion: true },
        });
        const transform = (body: Record<string, unknown>) =>
            pipe.transform(body, {
                type: "body",
                metatype: CreateUpdateCollectionEntryDto,
            }) as Promise<CreateUpdateCollectionEntryDto>;
        const body = {
            gameId: 5,
            collectionIds: [],
            platformIds: [6],
            status: CollectionEntryStatus.PLANNED,
        };

        it("rejects an invalid startedAt", async () => {
            await expect(
                transform({ ...body, startedAt: "not-a-date" }),
            ).rejects.toBeInstanceOf(BadRequestException);
        });

        it("keeps startedAt optional and stores an ISO date-time", async () => {
            // Bun's toMatchObject does not ignore an explicit `undefined` expectation.
            const withoutStart = await transform(body);
            expect(withoutStart.startedAt).toBeUndefined();
            await expect(
                transform({ ...body, startedAt: null }),
            ).resolves.toMatchObject({ startedAt: null });

            const created = await transform({
                ...body,
                startedAt: "2022-02-02T00:00:00.000Z",
            });
            expect(created.startedAt).toEqual(
                new Date("2022-02-02T00:00:00.000Z"),
            );
        });
    });

    describe("entry removal", () => {
        const removalGames = [900016, 900017, 900018];

        beforeAll(async () => {
            await source.query(
                `INSERT IGNORE INTO game (id, name, slug) VALUES ${removalGames.map(() => "(?, ?, ?)").join(", ")}`,
                removalGames.flatMap((gameId) => [
                    gameId,
                    `Removal Fixture ${gameId}`,
                    `removal-${gameId}`,
                ]),
            );
        });

        async function insertRemovalEntry(gameId: number) {
            const entryId = randomUUID();
            await source.query(
                "INSERT INTO collection_entry (id, libraryUserId, gameId, visibility, status, isFavorite) VALUES (?, ?, ?, ?, ?, ?)",
                [
                    entryId,
                    owner,
                    gameId,
                    LibraryVisibility.Public,
                    CollectionEntryStatus.PLANNED,
                    false,
                ],
            );
            return entryId;
        }

        it("removes an entry that is outside every collection", async () => {
            const entryId = await insertRemovalEntry(removalGames[0]);

            await entries.delete(owner, entryId);

            await expect(
                source
                    .getRepository(CollectionEntry)
                    .findOneBy({ id: entryId }),
            ).resolves.toBeNull();
        });

        it("returns 404 to another user and keeps the entry", async () => {
            const entryId = await insertRemovalEntry(removalGames[1]);

            await expect(
                entries.delete(follower, entryId),
            ).rejects.toMatchObject({ status: 404 });
            await expect(
                source
                    .getRepository(CollectionEntry)
                    .findOneBy({ id: entryId }),
            ).resolves.not.toBeNull();
        });

        it("deactivates statistics for a removed entry's review", async () => {
            const entryId = await insertRemovalEntry(removalGames[2]);
            const reviewId = randomUUID();
            const target = await source.query(
                "INSERT INTO statistics_target (sourceType, isActive) VALUES ('review', 1)",
            );
            const statisticsTargetId = Number(target.insertId);
            await source.query(
                "INSERT INTO review (id, gameId, profileUserId, collectionEntryId, rating, statisticsTargetId) VALUES (?, ?, ?, ?, 4, ?)",
                [reviewId, removalGames[2], owner, entryId, statisticsTargetId],
            );

            await entries.delete(owner, entryId);

            expect(
                await source.query(
                    "SELECT isActive FROM statistics_target WHERE id = ?",
                    [statisticsTargetId],
                ),
            ).toEqual([{ isActive: 0 }]);
            await expect(
                source.getRepository(Review).findOneBy({ id: reviewId }),
            ).resolves.toBeNull();
        });
    });

    describe("entry listing filters and sorts (MySQL)", () => {
        const listingUserIds: string[] = [];
        const PLATFORM_PC = 6;
        const PLATFORM_PS5 = 7;
        const PLATFORM_SWITCH = 8;
        const GENRE_ACTION = 9401;
        const GENRE_RPG = 9402;

        type ListingEntry = { id: string; userId: string; gameId: number };

        let statusOwner: string;
        let statusPlaying: ListingEntry;
        let statusFinished: ListingEntry;

        let platformOwner: string;
        let platformPc: ListingEntry;
        let platformPs5: ListingEntry;
        let platformBoth: ListingEntry;

        let genreOwner: string;
        let genreAction: ListingEntry;
        let genreRpg: ListingEntry;
        let genreBoth: ListingEntry;

        let collectionOwner: string;
        let collectionAId: string;
        let collectionPrivateId: string;
        let collectionInA: ListingEntry;
        let collectionNone: ListingEntry;
        let collectionInPrivate: ListingEntry;
        let collectionInBoth: ListingEntry;

        let flagOwner: string;
        let favorite: ListingEntry;
        let notFavorite: ListingEntry;
        let favoriteRated: ListingEntry;
        let covered: ListingEntry;

        let ratingOwner: string;
        let ratingFive: ListingEntry;
        let ratingFourHalf: ListingEntry;
        let ratingThree: ListingEntry;
        let ratingNone: ListingEntry;

        let playtimeOwner: string;
        let playtimeBoth: ListingEntry;
        let playtimeHour: ListingEntry;
        let playtimeNone: ListingEntry;

        let dateOwner: string;
        let date2010: ListingEntry;
        let date2015: ListingEntry;

        let finishOwner: string;
        let finish2025: ListingEntry;
        let finish2024: ListingEntry;
        let finishNull: ListingEntry;
        let finishPlaying: ListingEntry;

        let visibilityOwner: string;
        let visibilityPublic: ListingEntry;
        let visibilityFollowers: ListingEntry;
        let visibilityPrivate: ListingEntry;

        let commonOwner: string;
        let commonViewer: string;
        let commonShared: ListingEntry;

        let matchOwner: string;
        let matchHaloPc: ListingEntry;
        let matchRatedPc: ListingEntry;
        let matchHaloSwitch: ListingEntry;
        let matchPlain: ListingEntry;

        let categoryOwner: string;
        let categoryMain: ListingEntry;
        let categoryDlc: ListingEntry;
        let categoryEarly: ListingEntry;

        let sortOwner: string;
        let sortAlpha: ListingEntry;
        let sortBravo: ListingEntry;
        let sortCharlie: ListingEntry;

        let orderOwner: string;
        let orderCollectionId: string;
        let orderFirst: ListingEntry;
        let orderSecond: ListingEntry;
        let orderThird: ListingEntry;

        let activityOwner: string;
        let activityPlayed: ListingEntry;
        let activityRecent: ListingEntry;

        let paginationOwner: string;
        let paginationEntryIds: string[];

        let fieldsOwner: string;
        let fieldsPlayed: ListingEntry;
        let fieldsEmpty: ListingEntry;

        async function insertListingGames(
            games: Array<{
                id: number;
                name: string;
                category?: EGameCategory;
                status?: EGameStatus;
                firstReleaseDate?: string | null;
                summary?: string | null;
                storyline?: string | null;
                url?: string | null;
                checksum?: string | null;
            }>,
        ) {
            await source.query(
                `INSERT INTO game (id, name, slug, category, status, firstReleaseDate, summary, storyline, url, checksum) VALUES ${games
                    .map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
                    .join(", ")}
                ON DUPLICATE KEY UPDATE name = VALUES(name), category = VALUES(category), status = VALUES(status), firstReleaseDate = VALUES(firstReleaseDate), summary = VALUES(summary), storyline = VALUES(storyline), url = VALUES(url), checksum = VALUES(checksum)`,
                games.flatMap((game) => [
                    game.id,
                    game.name,
                    `listing-${game.id}`,
                    game.category ?? EGameCategory.Main,
                    game.status ?? EGameStatus.Released,
                    game.firstReleaseDate ?? null,
                    game.summary ?? null,
                    game.storyline ?? null,
                    game.url ?? null,
                    game.checksum ?? null,
                ]),
            );
        }

        async function createListingUser() {
            const userId = randomUUID();
            listingUserIds.push(userId);
            await source.query(
                "INSERT INTO profile (userId, username, libraryVisibility) VALUES (?, ?, ?)",
                [
                    userId,
                    `listing${listingUserIds.length}${userId.slice(0, 8)}`,
                    LibraryVisibility.Public,
                ],
            );
            await source.query("INSERT INTO library (userId) VALUES (?)", [
                userId,
            ]);
            return userId;
        }

        async function createListingEntry(
            userId: string,
            gameId: number,
            extra: {
                visibility?: LibraryVisibility;
                status?: CollectionEntryStatus;
                isFavorite?: boolean;
                createdAt?: string;
                finishedAt?: string | null;
            } = {},
        ): Promise<ListingEntry> {
            const id = randomUUID();
            await source.query(
                "INSERT INTO collection_entry (id, libraryUserId, gameId, visibility, status, isFavorite, createdAt, finishedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    id,
                    userId,
                    gameId,
                    extra.visibility ?? LibraryVisibility.Public,
                    extra.status ?? CollectionEntryStatus.PLANNED,
                    extra.isFavorite ?? false,
                    extra.createdAt ?? "2026-01-01 00:00:00",
                    extra.finishedAt ?? null,
                ],
            );
            return { id, userId, gameId };
        }

        async function assignPlatforms(entryId: string, platformIds: number[]) {
            if (platformIds.length === 0) return;
            await source.query(
                `INSERT INTO collection_entry_owned_platforms_game_platform (collectionEntryId, gamePlatformId) VALUES ${platformIds
                    .map(() => "(?, ?)")
                    .join(", ")}`,
                platformIds.flatMap((platformId) => [entryId, platformId]),
            );
        }

        async function assignGenres(gameId: number, genreIds: number[]) {
            if (genreIds.length === 0) return;
            await source.query(
                `INSERT IGNORE INTO game_genres_game_genre (gameId, gameGenreId) VALUES ${genreIds
                    .map(() => "(?, ?)")
                    .join(", ")}`,
                genreIds.flatMap((genreId) => [gameId, genreId]),
            );
        }

        async function createListingCollection(
            libraryUserId: string,
            isPublic: boolean,
        ) {
            const id = randomUUID();
            await source.query(
                "INSERT INTO collection (id, libraryUserId, name, isPublic) VALUES (?, ?, ?, ?)",
                [id, libraryUserId, `Listing ${id.slice(0, 8)}`, isPublic],
            );
            return id;
        }

        async function addEntryToCollection(
            entryId: string,
            collectionId: string,
            order = 0,
            addedAt?: string,
        ) {
            await source.query(
                addedAt === undefined
                    ? "INSERT INTO collection_entry_collections_collection (collectionEntryId, collectionId, `order`) VALUES (?, ?, ?)"
                    : "INSERT INTO collection_entry_collections_collection (collectionEntryId, collectionId, `order`, createdAt) VALUES (?, ?, ?, ?)",
                addedAt === undefined
                    ? [entryId, collectionId, order]
                    : [entryId, collectionId, order, addedAt],
            );
        }

        async function rateListingEntry(
            userId: string,
            entry: ListingEntry,
            rating: number,
        ) {
            await source.query(
                "INSERT INTO review (id, gameId, profileUserId, collectionEntryId, rating) VALUES (?, ?, ?, ?, ?)",
                [randomUUID(), entry.gameId, userId, entry.id, rating],
            );
        }

        async function seedPlaytime(
            userId: string,
            gameId: number,
            rows: Array<{
                source: UserPlaytimeSource;
                platformId: number;
                seconds: number;
                lastPlayedDate?: string;
            }>,
        ) {
            for (const row of rows) {
                await source.query(
                    "INSERT INTO user_playtime (source, profileUserId, gameId, totalPlaytimeSeconds, lastPlayedDate, platformId) VALUES (?, ?, ?, ?, ?, ?)",
                    [
                        row.source,
                        userId,
                        gameId,
                        row.seconds,
                        row.lastPlayedDate ?? null,
                        row.platformId,
                    ],
                );
            }
        }

        function listingDto(values: Record<string, unknown> = {}) {
            return plainToInstance(FindCollectionEntriesDto, values);
        }

        function collectionListingDto(values: Record<string, unknown> = {}) {
            return plainToInstance(
                FindCollectionEntriesForCollectionIdDto,
                values,
            );
        }

        async function listLibrary(
            ownerId: string,
            values: Record<string, unknown> = {},
            viewerId?: string,
        ) {
            return entries.findAllByUserIdWithPermissions(
                viewerId,
                ownerId,
                listingDto(values),
            );
        }

        async function listedEntryIds(
            ownerId: string,
            values: Record<string, unknown> = {},
        ) {
            const [found] = await listLibrary(ownerId, values, ownerId);
            return found.map((entry) => entry.id);
        }

        beforeAll(async () => {
            await source.query(
                "INSERT IGNORE INTO game_platform (id, name, abbreviation) VALUES (7, 'PlayStation 5', 'PS5'), (8, 'Nintendo Switch', 'NSW'), (9, 'Xbox Series X', 'XSX')",
            );
            await source.query(
                "INSERT IGNORE INTO game_genre (id, name, slug) VALUES (9401, 'Action', 'listing-action'), (9402, 'RPG', 'listing-rpg'), (9403, 'Puzzle', 'listing-puzzle')",
            );
            await insertListingGames([
                { id: 911001, name: "Status Playing" },
                { id: 911002, name: "Status Finished" },
                { id: 911003, name: "Status Planned" },
                { id: 911011, name: "Platform PC" },
                { id: 911012, name: "Platform PS5" },
                { id: 911013, name: "Platform Both" },
                { id: 911014, name: "Platform None" },
                { id: 911021, name: "Genre Action" },
                { id: 911022, name: "Genre RPG" },
                { id: 911023, name: "Genre Both" },
                { id: 911024, name: "Genre None" },
                { id: 911031, name: "Collection A" },
                { id: 911032, name: "Collection B" },
                { id: 911033, name: "Collection None" },
                { id: 911034, name: "Collection Private" },
                { id: 911035, name: "Collection Both" },
                { id: 911041, name: "Favorite" },
                { id: 911042, name: "Not Favorite" },
                { id: 911043, name: "Favorite Rated" },
                { id: 911044, name: "Covered" },
                { id: 911051, name: "Rated Five" },
                { id: 911052, name: "Rated Four And A Half" },
                { id: 911053, name: "Rated Three" },
                { id: 911054, name: "Not Rated" },
                { id: 911061, name: "Playtime Both" },
                { id: 911062, name: "Playtime Hour" },
                { id: 911063, name: "Playtime None" },
                {
                    id: 911071,
                    name: "Release 2010",
                    firstReleaseDate: "2010-06-01",
                },
                {
                    id: 911072,
                    name: "Release 2015",
                    firstReleaseDate: "2015-06-01",
                },
                { id: 911073, name: "Release Missing" },
                { id: 911161, name: "Finish 2025" },
                { id: 911162, name: "Finish 2024" },
                { id: 911163, name: "Finish Missing" },
                { id: 911164, name: "Finish Playing" },
                { id: 911081, name: "Visibility Public" },
                { id: 911082, name: "Visibility Followers" },
                { id: 911083, name: "Visibility Private" },
                { id: 911091, name: "Common Shared" },
                { id: 911092, name: "Common Owner Only" },
                { id: 911093, name: "Common Private Shared" },
                { id: 911101, name: "Halo Prime" },
                { id: 911102, name: "Bravo Match" },
                { id: 911103, name: "Halo Two" },
                { id: 911104, name: "Charlie Match" },
                { id: 911111, name: "Filter Main" },
                {
                    id: 911112,
                    name: "Filter DLC",
                    category: EGameCategory.DlcAddon,
                },
                {
                    id: 911113,
                    name: "Filter Early",
                    status: EGameStatus.EarlyAccess,
                },
                {
                    id: 911121,
                    name: "Alpha Sort",
                    firstReleaseDate: "2001-01-01",
                },
                {
                    id: 911122,
                    name: "Bravo Sort",
                    firstReleaseDate: "2002-01-01",
                },
                { id: 911123, name: "Charlie Sort" },
                { id: 911131, name: "Order First" },
                { id: 911132, name: "Order Second" },
                { id: 911133, name: "Order Third" },
                { id: 911141, name: "Activity Played" },
                { id: 911142, name: "Activity Recent" },
                {
                    id: 911151,
                    name: "Fields Game",
                    summary: "Long summary",
                    storyline: "Long storyline",
                    url: "https://example.com/fields-game",
                    checksum: "fields-checksum",
                },
                { id: 911152, name: "Fields Empty" },
                ...Array.from({ length: 30 }, (_, index) => ({
                    id: 911200 + index,
                    name: `Page Fixture ${String(index + 1).padStart(2, "0")}`,
                })),
            ]);
            await source.query(
                "INSERT IGNORE INTO game_cover_option (id, gameId, kind, origin, igdbId, label) VALUES (980001, 911044, 'alternative', 'cover', 980001, 'listing fixture')",
            );

            statusOwner = await createListingUser();
            statusPlaying = await createListingEntry(statusOwner, 911001, {
                status: CollectionEntryStatus.PLAYING,
            });
            statusFinished = await createListingEntry(statusOwner, 911002, {
                status: CollectionEntryStatus.FINISHED,
            });
            await createListingEntry(statusOwner, 911003);

            platformOwner = await createListingUser();
            platformPc = await createListingEntry(platformOwner, 911011);
            platformPs5 = await createListingEntry(platformOwner, 911012);
            platformBoth = await createListingEntry(platformOwner, 911013);
            await createListingEntry(platformOwner, 911014);
            await assignPlatforms(platformPc.id, [PLATFORM_PC]);
            await assignPlatforms(platformPs5.id, [PLATFORM_PS5]);
            await assignPlatforms(platformBoth.id, [PLATFORM_PC, PLATFORM_PS5]);

            genreOwner = await createListingUser();
            genreAction = await createListingEntry(genreOwner, 911021);
            genreRpg = await createListingEntry(genreOwner, 911022);
            genreBoth = await createListingEntry(genreOwner, 911023);
            await createListingEntry(genreOwner, 911024);
            await assignGenres(911021, [GENRE_ACTION]);
            await assignGenres(911022, [GENRE_RPG]);
            await assignGenres(911023, [GENRE_ACTION, GENRE_RPG]);

            collectionOwner = await createListingUser();
            collectionAId = await createListingCollection(
                collectionOwner,
                true,
            );
            const collectionBId = await createListingCollection(
                collectionOwner,
                true,
            );
            collectionPrivateId = await createListingCollection(
                collectionOwner,
                false,
            );
            collectionInA = await createListingEntry(collectionOwner, 911031);
            const collectionInB = await createListingEntry(
                collectionOwner,
                911032,
            );
            collectionNone = await createListingEntry(collectionOwner, 911033);
            collectionInPrivate = await createListingEntry(
                collectionOwner,
                911034,
            );
            collectionInBoth = await createListingEntry(
                collectionOwner,
                911035,
            );
            await addEntryToCollection(collectionInA.id, collectionAId);
            await addEntryToCollection(collectionInB.id, collectionBId);
            await addEntryToCollection(
                collectionInPrivate.id,
                collectionPrivateId,
            );
            await addEntryToCollection(collectionInBoth.id, collectionAId);
            await addEntryToCollection(collectionInBoth.id, collectionBId);

            flagOwner = await createListingUser();
            favorite = await createListingEntry(flagOwner, 911041, {
                isFavorite: true,
            });
            notFavorite = await createListingEntry(flagOwner, 911042);
            favoriteRated = await createListingEntry(flagOwner, 911043, {
                isFavorite: true,
            });
            await rateListingEntry(flagOwner, favoriteRated, 5);
            covered = await createListingEntry(flagOwner, 911044);
            await source.query(
                "INSERT INTO user_game_cover (userId, gameId, coverOptionId) VALUES (?, ?, ?)",
                [flagOwner, 911044, 980001],
            );

            ratingOwner = await createListingUser();
            ratingFive = await createListingEntry(ratingOwner, 911051);
            ratingFourHalf = await createListingEntry(ratingOwner, 911052);
            ratingThree = await createListingEntry(ratingOwner, 911053);
            ratingNone = await createListingEntry(ratingOwner, 911054);
            await rateListingEntry(ratingOwner, ratingFive, 5);
            await rateListingEntry(ratingOwner, ratingFourHalf, 4.5);
            await rateListingEntry(ratingOwner, ratingThree, 3);

            playtimeOwner = await createListingUser();
            playtimeBoth = await createListingEntry(playtimeOwner, 911061);
            playtimeHour = await createListingEntry(playtimeOwner, 911062);
            playtimeNone = await createListingEntry(playtimeOwner, 911063);
            await seedPlaytime(playtimeOwner, 911061, [
                {
                    source: UserPlaytimeSource.STEAM,
                    platformId: PLATFORM_PC,
                    seconds: 3 * 3600,
                },
                {
                    source: UserPlaytimeSource.PSN,
                    platformId: PLATFORM_PS5,
                    seconds: 4 * 3600,
                },
            ]);
            await seedPlaytime(playtimeOwner, 911062, [
                {
                    source: UserPlaytimeSource.DESKTOP,
                    platformId: PLATFORM_PC,
                    seconds: 3600,
                },
                // The same time, measured twice: only the larger one counts.
                {
                    source: UserPlaytimeSource.RETROACHIEVEMENTS,
                    platformId: PLATFORM_PC,
                    seconds: 3500,
                },
            ]);

            dateOwner = await createListingUser();
            date2010 = await createListingEntry(dateOwner, 911071, {
                createdAt: "2020-01-01 00:00:00",
            });
            date2015 = await createListingEntry(dateOwner, 911072, {
                createdAt: "2020-06-01 00:00:00",
            });
            await createListingEntry(dateOwner, 911073, {
                createdAt: "2021-01-01 00:00:00",
            });

            finishOwner = await createListingUser();
            finish2025 = await createListingEntry(finishOwner, 911161, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: "2025-06-01 00:00:00",
            });
            finish2024 = await createListingEntry(finishOwner, 911162, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: "2024-06-01 00:00:00",
            });
            finishNull = await createListingEntry(finishOwner, 911163);
            finishPlaying = await createListingEntry(finishOwner, 911164, {
                status: CollectionEntryStatus.PLAYING,
            });

            visibilityOwner = await createListingUser();
            visibilityPublic = await createListingEntry(
                visibilityOwner,
                911081,
            );
            visibilityFollowers = await createListingEntry(
                visibilityOwner,
                911082,
                { visibility: LibraryVisibility.Followers },
            );
            visibilityPrivate = await createListingEntry(
                visibilityOwner,
                911083,
                { visibility: LibraryVisibility.Private },
            );

            commonOwner = await createListingUser();
            commonViewer = await createListingUser();
            commonShared = await createListingEntry(commonOwner, 911091);
            await createListingEntry(commonOwner, 911092);
            await createListingEntry(commonOwner, 911093, {
                visibility: LibraryVisibility.Private,
            });
            await createListingEntry(commonViewer, 911091, {
                visibility: LibraryVisibility.Private,
            });
            await createListingEntry(commonViewer, 911093);

            matchOwner = await createListingUser();
            matchHaloPc = await createListingEntry(matchOwner, 911101);
            matchRatedPc = await createListingEntry(matchOwner, 911102);
            matchHaloSwitch = await createListingEntry(matchOwner, 911103);
            matchPlain = await createListingEntry(matchOwner, 911104);
            await assignPlatforms(matchHaloPc.id, [PLATFORM_PC]);
            await assignPlatforms(matchRatedPc.id, [PLATFORM_PC]);
            await assignPlatforms(matchHaloSwitch.id, [PLATFORM_SWITCH]);
            await rateListingEntry(matchOwner, matchRatedPc, 5);
            await rateListingEntry(matchOwner, matchHaloSwitch, 5);
            await rateListingEntry(matchOwner, matchPlain, 3);

            categoryOwner = await createListingUser();
            categoryMain = await createListingEntry(categoryOwner, 911111);
            categoryDlc = await createListingEntry(categoryOwner, 911112);
            categoryEarly = await createListingEntry(categoryOwner, 911113);

            sortOwner = await createListingUser();
            sortAlpha = await createListingEntry(sortOwner, 911121, {
                createdAt: "2020-01-01 00:00:00",
            });
            sortBravo = await createListingEntry(sortOwner, 911122, {
                createdAt: "2020-01-02 00:00:00",
            });
            sortCharlie = await createListingEntry(sortOwner, 911123, {
                createdAt: "2020-01-03 00:00:00",
            });
            await rateListingEntry(sortOwner, sortAlpha, 3);
            await rateListingEntry(sortOwner, sortBravo, 5);
            await seedPlaytime(sortOwner, 911121, [
                {
                    source: UserPlaytimeSource.STEAM,
                    platformId: PLATFORM_PC,
                    seconds: 100,
                },
            ]);
            await seedPlaytime(sortOwner, 911122, [
                {
                    source: UserPlaytimeSource.STEAM,
                    platformId: PLATFORM_PC,
                    seconds: 200,
                },
            ]);

            orderOwner = await createListingUser();
            orderCollectionId = await createListingCollection(orderOwner, true);
            orderFirst = await createListingEntry(orderOwner, 911131, {
                createdAt: "2026-03-03 00:00:00",
            });
            orderSecond = await createListingEntry(orderOwner, 911132, {
                createdAt: "2026-03-01 00:00:00",
            });
            orderThird = await createListingEntry(orderOwner, 911133, {
                createdAt: "2026-03-02 00:00:00",
            });
            await addEntryToCollection(
                orderFirst.id,
                orderCollectionId,
                30,
                "2026-04-02 00:00:00",
            );
            await addEntryToCollection(
                orderSecond.id,
                orderCollectionId,
                10,
                "2026-04-03 00:00:00",
            );
            await addEntryToCollection(
                orderThird.id,
                orderCollectionId,
                20,
                "2026-04-01 00:00:00",
            );

            activityOwner = await createListingUser();
            activityPlayed = await createListingEntry(activityOwner, 911141, {
                createdAt: "2025-12-01 00:00:00",
            });
            activityRecent = await createListingEntry(activityOwner, 911142, {
                createdAt: "2026-11-28 00:00:00",
            });
            await seedPlaytime(activityOwner, 911141, [
                {
                    source: UserPlaytimeSource.STEAM,
                    platformId: PLATFORM_PC,
                    seconds: 10 * 3600,
                    lastPlayedDate: "2026-12-04 12:00:00",
                },
            ]);

            paginationOwner = await createListingUser();
            paginationEntryIds = [];
            for (let index = 0; index < 30; index += 1) {
                const entry = await createListingEntry(
                    paginationOwner,
                    911200 + index,
                );
                paginationEntryIds.push(entry.id);
            }

            fieldsOwner = await createListingUser();
            fieldsPlayed = await createListingEntry(fieldsOwner, 911151);
            fieldsEmpty = await createListingEntry(fieldsOwner, 911152);
            await rateListingEntry(fieldsOwner, fieldsPlayed, 4.5);
            await seedPlaytime(fieldsOwner, 911151, [
                {
                    source: UserPlaytimeSource.STEAM,
                    platformId: PLATFORM_PC,
                    seconds: 3600,
                },
                {
                    source: UserPlaytimeSource.PSN,
                    platformId: PLATFORM_PS5,
                    seconds: 3600,
                },
            ]);
        }, 120000);

        afterAll(async () => {
            if (!source?.isInitialized || listingUserIds.length === 0) return;
            await source.query("DELETE FROM library WHERE userId IN (?)", [
                listingUserIds,
            ]);
            await source.query("DELETE FROM profile WHERE userId IN (?)", [
                listingUserIds,
            ]);
        });

        it("filters by several statuses and counts only them", async () => {
            const [found, total] = await listLibrary(
                statusOwner,
                {
                    status: [
                        CollectionEntryStatus.PLAYING,
                        CollectionEntryStatus.FINISHED,
                    ],
                },
                statusOwner,
            );

            expect(ids(found)).toEqual(
                [statusPlaying.id, statusFinished.id].sort(),
            );
            expect(total).toBe(2);
        });

        it("parses a single status like a one-value status list", async () => {
            const [single, singleTotal] = await listLibrary(
                statusOwner,
                { status: CollectionEntryStatus.PLAYING },
                statusOwner,
            );
            const [list, listTotal] = await listLibrary(
                statusOwner,
                { status: [CollectionEntryStatus.PLAYING] },
                statusOwner,
            );

            expect(ids(single)).toEqual([statusPlaying.id]);
            expect(ids(single)).toEqual(ids(list));
            expect(singleTotal).toBe(listTotal);
        });

        it("matches any platform in the group and returns each entry once", async () => {
            const [found, total] = await listLibrary(
                platformOwner,
                { platformIds: [PLATFORM_PC, PLATFORM_PS5] },
                platformOwner,
            );

            expect(ids(found)).toEqual(
                [platformPc.id, platformPs5.id, platformBoth.id].sort(),
            );
            expect(found).toHaveLength(3);
            expect(total).toBe(3);
        });

        it("matches any genre in the group and returns each entry once", async () => {
            const [found, total] = await listLibrary(
                genreOwner,
                { genreIds: [GENRE_ACTION, GENRE_RPG] },
                genreOwner,
            );

            expect(ids(found)).toEqual(
                [genreAction.id, genreRpg.id, genreBoth.id].sort(),
            );
            expect(found).toHaveLength(3);
            expect(total).toBe(3);
        });

        it("matches a collection and outside any collection as one group", async () => {
            const [inCollection] = await listLibrary(
                collectionOwner,
                { collectionIds: [collectionAId] },
                collectionOwner,
            );
            expect(ids(inCollection)).toEqual(
                [collectionInA.id, collectionInBoth.id].sort(),
            );

            const [combined, total] = await listLibrary(
                collectionOwner,
                {
                    collectionIds: [collectionAId],
                    notInCollection: true,
                },
                collectionOwner,
            );
            expect(ids(combined)).toEqual(
                [
                    collectionInA.id,
                    collectionInBoth.id,
                    collectionNone.id,
                ].sort(),
            );
            expect(total).toBe(3);
        });

        it("probes private collections as empty for visitors and ignores them outside any collection", async () => {
            const [probe, probeTotal] = await listLibrary(
                collectionOwner,
                { collectionIds: [collectionPrivateId] },
                viewer,
            );
            expect(probe).toEqual([]);
            expect(probeTotal).toBe(0);

            const [outside, outsideTotal] = await listLibrary(
                collectionOwner,
                { notInCollection: true },
                viewer,
            );
            expect(ids(outside)).toEqual(
                [collectionNone.id, collectionInPrivate.id].sort(),
            );
            expect(outsideTotal).toBe(2);

            await expect(
                entries.findAllByCollectionIdWithPermissions(
                    viewer,
                    collectionPrivateId,
                    collectionListingDto(),
                ),
            ).resolves.toEqual([[], 0]);

            const [ownerProbe] = await listLibrary(
                collectionOwner,
                { collectionIds: [collectionPrivateId] },
                collectionOwner,
            );
            expect(ids(ownerProbe)).toEqual([collectionInPrivate.id]);
        });

        it("filters favorites and serves the favorites listing scope", async () => {
            const [favorites, total] = await listLibrary(
                flagOwner,
                { isFavorite: true },
                flagOwner,
            );
            expect(ids(favorites)).toEqual(
                [favorite.id, favoriteRated.id].sort(),
            );
            expect(total).toBe(2);

            const [nonFavorites] = await listLibrary(
                flagOwner,
                { isFavorite: false },
                flagOwner,
            );
            expect(ids(nonFavorites)).toEqual(
                [notFavorite.id, covered.id].sort(),
            );

            const [scoped, scopedTotal] = await entries.findFavoritesByUserId(
                flagOwner,
                flagOwner,
                listingDto(),
            );
            expect(ids(scoped)).toEqual([favorite.id, favoriteRated.id].sort());
            expect(scopedTotal).toBe(2);
        });

        it("filters by the owner's custom cover", async () => {
            const [found, total] = await listLibrary(
                flagOwner,
                { hasCustomCover: true },
                flagOwner,
            );
            expect(ids(found)).toEqual([covered.id]);
            expect(total).toBe(1);

            const [asVisitor] = await listLibrary(
                flagOwner,
                { hasCustomCover: true },
                viewer,
            );
            expect(ids(asVisitor)).toEqual([covered.id]);
        });

        it("filters entries with a written review", async () => {
            const [withReview, reviewTotal] = await listLibrary(
                ratingOwner,
                { hasReview: true },
                ratingOwner,
            );
            expect(ids(withReview)).toEqual(
                [ratingFive.id, ratingFourHalf.id, ratingThree.id].sort(),
            );
            expect(reviewTotal).toBe(3);

            const [withoutReview, withoutTotal] = await listLibrary(
                ratingOwner,
                { hasReview: false },
                ratingOwner,
            );
            expect(ids(withoutReview)).toEqual([ratingNone.id]);
            expect(withoutTotal).toBe(1);
        });

        it("applies a minimum rating with and without unrated entries", async () => {
            const [rated] = await listLibrary(
                ratingOwner,
                { minRating: 4 },
                ratingOwner,
            );
            expect(ids(rated)).toEqual(
                [ratingFive.id, ratingFourHalf.id].sort(),
            );

            const [withUnrated] = await listLibrary(
                ratingOwner,
                { minRating: 4, includeUnrated: true },
                ratingOwner,
            );
            expect(ids(withUnrated)).toEqual(
                [ratingFive.id, ratingFourHalf.id, ratingNone.id].sort(),
            );

            const [unratedOnly] = await listLibrary(
                ratingOwner,
                { includeUnrated: true },
                ratingOwner,
            );
            expect(ids(unratedOnly)).toEqual([ratingNone.id]);
        });

        it("sums synced playtime across sources and platforms", async () => {
            const [found, total] = await listLibrary(
                playtimeOwner,
                {
                    playtimeMinSeconds: 5 * 3600,
                    playtimeMaxSeconds: 20 * 3600,
                },
                playtimeOwner,
            );

            expect(ids(found)).toEqual([playtimeBoth.id]);
            expect(total).toBe(1);
            expect(found[0].playtimeSeconds).toBe(7 * 3600);
        });

        it("counts missing playtime as zero and keeps it below the lower bound", async () => {
            const [found, total] = await listLibrary(
                playtimeOwner,
                { playtimeMaxSeconds: 5 * 3600 },
                playtimeOwner,
            );

            expect(ids(found)).toEqual(
                [playtimeHour.id, playtimeNone.id].sort(),
            );
            expect(total).toBe(2);
            expect(
                found.find((entry) => entry.id === playtimeNone.id)!
                    .playtimeSeconds,
            ).toBe(0);
        });

        it("filters release years and added dates", async () => {
            const [byYear] = await listLibrary(
                dateOwner,
                { releaseYearFrom: 2010, releaseYearTo: 2012 },
                dateOwner,
            );
            expect(ids(byYear)).toEqual([date2010.id]);

            const [byAdded] = await listLibrary(
                dateOwner,
                {
                    addedFrom: "2020-01-01T00:00:00.000Z",
                    addedTo: "2020-12-31T23:59:59.000Z",
                },
                dateOwner,
            );
            expect(ids(byAdded)).toEqual([date2010.id, date2015.id].sort());
        });

        it("filters finish years and agrees with the summary facet", async () => {
            const [found, total] = await listLibrary(
                finishOwner,
                { finishYearFrom: 2025, finishYearTo: 2025 },
                finishOwner,
            );
            expect(ids(found)).toEqual([finish2025.id]);
            expect(total).toBe(1);

            const [allFinished, allFinishedTotal] = await listLibrary(
                finishOwner,
                { finishYearFrom: 0 },
                finishOwner,
            );
            expect(ids(allFinished)).toEqual(
                [finish2024.id, finish2025.id].sort(),
            );
            expect(allFinishedTotal).toBe(2);
            expect(ids(allFinished)).not.toContain(finishNull.id);

            const libraryAccess = new LibraryAccessService(
                source.getRepository(Profile),
                source.getRepository(UserFollow),
                source.getRepository(CollectionEntry),
            );
            const summaryDto = plainToInstance(FindLibrarySummaryDto, {
                facets: [LibrarySummaryFacet.FinishYears],
                finishYearFrom: 2025,
                finishYearTo: 2025,
            });
            const summary = await new LibrarySummaryService(
                source.getRepository(CollectionEntry),
                libraryAccess,
            ).findSummary(finishOwner, finishOwner, summaryDto);
            expect(summary.total).toBe(total);
            expect(
                summary.finishYears?.find((row) => Number(row.value) === 2025)
                    ?.count,
            ).toBe(total);
            expect(
                summary.finishYears?.map((row) => Number(row.value)),
            ).toEqual([2025]);

            const [anyMode] = await listLibrary(
                finishOwner,
                {
                    finishYearFrom: 2025,
                    finishYearTo: 2025,
                    status: [CollectionEntryStatus.PLAYING],
                    match: "any",
                },
                finishOwner,
            );
            expect(ids(anyMode)).toEqual(
                [finish2025.id, finishPlaying.id].sort(),
            );
        });

        it("filters visibility within the viewer's allowed levels", async () => {
            const [ownerPrivate] = await listLibrary(
                visibilityOwner,
                { visibility: [LibraryVisibility.Private] },
                visibilityOwner,
            );
            expect(ids(ownerPrivate)).toEqual([visibilityPrivate.id]);

            const [ownerFollowers] = await listLibrary(
                visibilityOwner,
                { visibility: [LibraryVisibility.Followers] },
                visibilityOwner,
            );
            expect(ids(ownerFollowers)).toEqual([visibilityFollowers.id]);

            const [visitorPrivate, visitorTotal] = await listLibrary(
                visibilityOwner,
                { visibility: [LibraryVisibility.Private] },
                viewer,
            );
            expect(visitorPrivate).toEqual([]);
            expect(visitorTotal).toBe(0);

            const [visitorAll] = await listLibrary(
                visibilityOwner,
                {
                    visibility: [
                        LibraryVisibility.Public,
                        LibraryVisibility.Followers,
                        LibraryVisibility.Private,
                    ],
                },
                viewer,
            );
            expect(ids(visitorAll)).toEqual([visibilityPublic.id]);
        });

        it("does not hydrate an entry hidden after the id page", async () => {
            const ownerId = await createListingUser();
            const entry = await createListingEntry(ownerId, 911081);
            const repository = source.getRepository(CollectionEntry);
            const realFind = repository.find.bind(repository);
            const spy = jest
                .spyOn(repository, "find")
                .mockImplementationOnce((async (options: any) => {
                    // Simulate a visibility change between the id query and hydration.
                    await source.query(
                        "UPDATE `collection_entry` SET `visibility` = ? WHERE `id` = ?",
                        [LibraryVisibility.Private, entry.id],
                    );
                    return realFind(options);
                }) as typeof repository.find);

            try {
                const [found, total] = await listLibrary(ownerId, {}, viewer);
                expect(found).toEqual([]);
                expect(total).toBe(1);
            } finally {
                spy.mockRestore();
            }
        });

        it("filters in common with a signed-in viewer regardless of their own entry visibility", async () => {
            const [found, total] = await listLibrary(
                commonOwner,
                { inCommon: true },
                commonViewer,
            );

            expect(ids(found)).toEqual([commonShared.id]);
            expect(total).toBe(1);
        });

        it("matches nothing in common for an anonymous viewer", async () => {
            await expect(
                listLibrary(commonOwner, { inCommon: true }),
            ).resolves.toEqual([[], 0]);
        });

        it("matches any filter group with match=any and every group by default", async () => {
            const [anyMode, anyTotal] = await listLibrary(
                matchOwner,
                {
                    platformIds: [PLATFORM_SWITCH],
                    minRating: 5,
                    match: "any",
                },
                matchOwner,
            );
            expect(ids(anyMode)).toEqual(
                [matchRatedPc.id, matchHaloSwitch.id].sort(),
            );
            expect(anyTotal).toBe(2);

            const [allMode, allTotal] = await listLibrary(
                matchOwner,
                { platformIds: [PLATFORM_SWITCH], minRating: 5 },
                matchOwner,
            );
            expect(ids(allMode)).toEqual([matchHaloSwitch.id]);
            expect(allTotal).toBe(1);
        });

        it("keeps search required in any mode", async () => {
            const [found, total] = await listLibrary(
                matchOwner,
                {
                    search: "halo",
                    platformIds: [PLATFORM_PC],
                    minRating: 5,
                    match: "any",
                },
                matchOwner,
            );

            expect(ids(found)).toEqual(
                [matchHaloPc.id, matchHaloSwitch.id].sort(),
            );
            expect(total).toBe(2);
        });

        it("rejects an unknown match value before querying entries", async () => {
            const pipe = new ValidationPipe({
                transform: true,
                transformOptions: { enableImplicitConversion: true },
            });

            await expect(
                pipe.transform(
                    { match: "some" },
                    { type: "query", metatype: FindCollectionEntriesDto },
                ),
            ).rejects.toBeInstanceOf(BadRequestException);
        });

        it("keeps default content types and honors explicit game filters", async () => {
            const [defaults, defaultTotal] = await listLibrary(
                categoryOwner,
                {},
                categoryOwner,
            );
            expect(ids(defaults)).toEqual(
                [categoryMain.id, categoryEarly.id].sort(),
            );
            expect(defaultTotal).toBe(2);

            const [dlc] = await listLibrary(
                categoryOwner,
                { gameFilters: { category: [EGameCategory.DlcAddon] } },
                categoryOwner,
            );
            expect(ids(dlc)).toEqual([categoryDlc.id]);

            const [releasedMain] = await listLibrary(
                categoryOwner,
                {
                    gameFilters: {
                        category: [EGameCategory.Main],
                        status: [EGameStatus.Released],
                    },
                },
                categoryOwner,
            );
            expect(ids(releasedMain)).toEqual([categoryMain.id]);
        });

        it("accepts a game filter sent as a single value", async () => {
            const [singleCategory, singleTotal] = await listLibrary(
                categoryOwner,
                { gameFilters: { category: EGameCategory.DlcAddon } },
                categoryOwner,
            );
            expect(ids(singleCategory)).toEqual([categoryDlc.id]);
            expect(singleTotal).toBe(1);

            const [singleStatus] = await listLibrary(
                categoryOwner,
                {
                    gameFilters: {
                        category: [EGameCategory.Main],
                        status: EGameStatus.EarlyAccess,
                    },
                },
                categoryOwner,
            );
            expect(ids(singleStatus)).toEqual([categoryEarly.id]);
        });

        it("sorts both ways by added date", async () => {
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { addedDate: "ASC" },
                }),
            ).toEqual([sortAlpha.id, sortBravo.id, sortCharlie.id]);
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { addedDate: "DESC" },
                }),
            ).toEqual([sortCharlie.id, sortBravo.id, sortAlpha.id]);
        });

        it("sorts a collection's added date by when each entry joined it", async () => {
            // Library-added order and collection-added order differ on purpose.
            expect(
                await listedEntryIds(orderOwner, {
                    orderBy: { addedDate: "ASC" },
                }),
            ).toEqual([orderSecond.id, orderThird.id, orderFirst.id]);
            expect(
                await listedEntryIds(orderOwner, {
                    orderBy: { addedDate: "DESC" },
                }),
            ).toEqual([orderFirst.id, orderThird.id, orderSecond.id]);

            const [collectionAscending] =
                await entries.findAllByCollectionIdWithPermissions(
                    orderOwner,
                    orderCollectionId,
                    collectionListingDto({
                        orderBy: { addedDate: "ASC" },
                    }),
                );
            expect(collectionAscending.map((entry) => entry.id)).toEqual([
                orderThird.id,
                orderFirst.id,
                orderSecond.id,
            ]);

            const [collectionDescending] =
                await entries.findAllByCollectionIdWithPermissions(
                    orderOwner,
                    orderCollectionId,
                    collectionListingDto({
                        orderBy: { addedDate: "DESC" },
                    }),
                );
            expect(collectionDescending.map((entry) => entry.id)).toEqual([
                orderSecond.id,
                orderFirst.id,
                orderThird.id,
            ]);
        });

        it("sorts both ways by last activity", async () => {
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { lastActivity: "ASC" },
                }),
            ).toEqual([sortAlpha.id, sortBravo.id, sortCharlie.id]);
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { lastActivity: "DESC" },
                }),
            ).toEqual([sortCharlie.id, sortBravo.id, sortAlpha.id]);
        });

        it("sorts both ways by release date with missing dates last", async () => {
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { releaseDate: "ASC" },
                }),
            ).toEqual([sortAlpha.id, sortBravo.id, sortCharlie.id]);
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { releaseDate: "DESC" },
                }),
            ).toEqual([sortBravo.id, sortAlpha.id, sortCharlie.id]);
        });

        it("sorts both ways by title", async () => {
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { title: "ASC" },
                }),
            ).toEqual([sortAlpha.id, sortBravo.id, sortCharlie.id]);
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { title: "DESC" },
                }),
            ).toEqual([sortCharlie.id, sortBravo.id, sortAlpha.id]);
        });

        it("sorts both ways by rating with unrated entries last", async () => {
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { rating: "ASC" },
                }),
            ).toEqual([sortAlpha.id, sortBravo.id, sortCharlie.id]);
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { rating: "DESC" },
                }),
            ).toEqual([sortBravo.id, sortAlpha.id, sortCharlie.id]);
        });

        it("sorts both ways by playtime with missing playtime as zero", async () => {
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { playtime: "ASC" },
                }),
            ).toEqual([sortCharlie.id, sortAlpha.id, sortBravo.id]);
            expect(
                await listedEntryIds(sortOwner, {
                    orderBy: { playtime: "DESC" },
                }),
            ).toEqual([sortBravo.id, sortAlpha.id, sortCharlie.id]);
        });

        it("sorts a collection by custom order in both directions", async () => {
            const [ascending] =
                await entries.findAllByCollectionIdWithPermissions(
                    orderOwner,
                    orderCollectionId,
                    collectionListingDto({
                        orderBy: { userCustom: "ASC" },
                    }),
                );
            expect(ascending.map((entry) => entry.id)).toEqual([
                orderSecond.id,
                orderThird.id,
                orderFirst.id,
            ]);

            const [descending] =
                await entries.findAllByCollectionIdWithPermissions(
                    orderOwner,
                    orderCollectionId,
                    collectionListingDto({
                        orderBy: { userCustom: "DESC" },
                    }),
                );
            expect(descending.map((entry) => entry.id)).toEqual([
                orderFirst.id,
                orderThird.id,
                orderSecond.id,
            ]);
        });

        it("rejects custom order outside a collection", async () => {
            await expect(
                listLibrary(
                    orderOwner,
                    { orderBy: { userCustom: "ASC" } },
                    orderOwner,
                ),
            ).rejects.toMatchObject({ status: 400 });
        });

        it("uses a synced play as last activity", async () => {
            expect(
                await listedEntryIds(activityOwner, {
                    orderBy: { lastActivity: "DESC" },
                }),
            ).toEqual([activityPlayed.id, activityRecent.id]);
            expect(
                await listedEntryIds(activityOwner, {
                    orderBy: { lastActivity: "ASC" },
                }),
            ).toEqual([activityRecent.id, activityPlayed.id]);
        });

        it("pages 30 equal rating keys without repeats or skips", async () => {
            const [firstPage, firstTotal] = await listLibrary(
                paginationOwner,
                { orderBy: { rating: "DESC" }, limit: 20, offset: 0 },
                paginationOwner,
            );
            const [secondPage, secondTotal] = await listLibrary(
                paginationOwner,
                { orderBy: { rating: "DESC" }, limit: 20, offset: 20 },
                paginationOwner,
            );

            expect(firstTotal).toBe(30);
            expect(secondTotal).toBe(30);
            expect(firstPage).toHaveLength(20);
            expect(secondPage).toHaveLength(10);
            expect(firstPage.every((entry) => entry.rating === null)).toBe(
                true,
            );

            const pageIds = [...firstPage, ...secondPage].map(
                (entry) => entry.id,
            );
            expect(new Set(pageIds).size).toBe(30);
            // rating DESC ties break on id DESC; compare the page order directly.
            expect(pageIds).toEqual([...paginationEntryIds].sort().reverse());
        });

        it("adds the id tie-breaker when no sort is requested", () => {
            const dto = listingDto({});
            const params: CollectionEntriesQueryParams = {
                scope: { type: "library", ownerId: paginationOwner },
                access: {
                    audience: LibraryAudience.Owner,
                    libraryVisibility: LibraryVisibility.Public,
                    canViewLibrary: true,
                    visibleEntryLevels: [LibraryVisibility.Public],
                },
                viewerId: paginationOwner,
                dto,
            };
            const query = buildCollectionEntriesQuery(source.manager, params);

            applyCollectionEntriesSort(query, params);

            expect(query.expressionMap.orderBys).toEqual({ "ce.id": "ASC" });
        });

        it("orders an unsorted listing by id so pages never repeat", async () => {
            const [firstPage, firstTotal] = await listLibrary(
                paginationOwner,
                { limit: 20 },
                paginationOwner,
            );
            const [secondPage, secondTotal] = await listLibrary(
                paginationOwner,
                { limit: 20, offset: 20 },
                paginationOwner,
            );

            expect(firstTotal).toBe(30);
            expect(secondTotal).toBe(30);
            expect(firstPage).toHaveLength(20);
            expect(secondPage).toHaveLength(10);
            expect(
                [...firstPage, ...secondPage].map((entry) => entry.id),
            ).toEqual([...paginationEntryIds].sort());
        });

        it("treats limit=0 as the default page size", async () => {
            const [found, total] = await listLibrary(
                paginationOwner,
                { limit: 0 },
                paginationOwner,
            );

            expect(found).toHaveLength(20);
            expect(total).toBe(30);
        });

        it("reports the real total for a page past the end", async () => {
            const [found, total] = await listLibrary(
                statusOwner,
                { offset: 100, limit: 20 },
                statusOwner,
            );

            expect(found).toEqual([]);
            expect(total).toBe(3);
        });

        it("lists rating, playtime and a game without its long text columns", async () => {
            const [found] = await listLibrary(fieldsOwner, {}, fieldsOwner);
            expect(found).toHaveLength(2);

            const played = found.find((entry) => entry.id === fieldsPlayed.id)!;
            expect(played.rating).toBe(4.5);
            expect(played.playtimeSeconds).toBe(2 * 3600);
            expect(played).toMatchObject({
                gameId: 911151,
                status: CollectionEntryStatus.PLANNED,
                visibility: LibraryVisibility.Public,
                isFavorite: false,
            });
            expect(played.createdAt).toBeInstanceOf(Date);
            expect(played.game.name).toBe("Fields Game");
            expect(played.game.summary).toBeUndefined();
            expect(played.game.storyline).toBeUndefined();
            expect(played.game.url).toBeUndefined();
            expect(played.game.checksum).toBeUndefined();

            const empty = found.find((entry) => entry.id === fieldsEmpty.id)!;
            expect(empty.rating).toBeNull();
            expect(empty.playtimeSeconds).toBe(0);
        });
    });
});
