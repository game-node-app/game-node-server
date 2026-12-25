import "reflect-metadata";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import {
    addTransactionalDataSource,
    deleteDataSourceByName,
    initializeTransactionalContext,
    StorageDriver,
} from "typeorm-transactional";
import { createNotificationTestDataSource } from "../../../../test/notifications/notification-test-harness";
import { CollectionEntry } from "../entities/collection-entry.entity";
import { CollectionEntryToCollection } from "../entities/collection-entry-to-collection.entity";
import { Collection } from "../../entities/collection.entity";
import { Profile } from "../../../profile/entities/profile.entity";
import { UserFollow } from "../../../follow/entity/user-follow.entity";
import { UserGameCover } from "../../../game/game-cover/entities/user-game-cover.entity";
import { LibraryAccessService } from "../../../libraries/library-access.service";
import { LibraryVisibility } from "../../../libraries/library-visibility.constants";
import { CollectionEntryStatus } from "../collections-entries.constants";
import { CollectionsEntriesService } from "../collections-entries.service";
import { CollectionsService } from "../../collections.service";
import { FindCollectionEntriesDto } from "../dto/find-collection-entries.dto";
import { LibrarySummaryService } from "./library-summary.service";
import { FindLibrarySummaryDto } from "./dto/find-library-summary.dto";
import { LibrarySummaryFacet } from "./library-summary.constants";
import {
    LibrarySummaryCollectionDto,
    LibrarySummaryFacetCountDto,
} from "./dto/library-summary-response.dto";
import type { Type } from "@nestjs/common";

// Mirrors main.ts: ValidationPipe({ transform, enableImplicitConversion }).
const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

function transform<T>(metatype: Type<T>, query: object): Promise<T> {
    return pipe.transform(query, {
        type: "query",
        metatype,
    }) as Promise<T>;
}

const summaryDto = (query: object) => transform(FindLibrarySummaryDto, query);
const listingDto = (query: object) =>
    transform(FindCollectionEntriesDto, query);

function facetCounts(rows: LibrarySummaryFacetCountDto[]) {
    return Object.fromEntries(
        rows.map((row) => [String(row.value), row.count]),
    );
}

function collectionsById(rows: LibrarySummaryCollectionDto[]) {
    return new Map(rows.map((row) => [row.collectionId, row]));
}

describe("LibrarySummaryService (MySQL)", () => {
    let source: DataSource;
    let summaryService: LibrarySummaryService;
    let entriesService: CollectionsEntriesService;

    const owner = randomUUID();
    const viewer = randomUUID();
    const follower = randomUUID();
    const hiddenOwner = randomUUID();
    const followersOwner = randomUUID();
    const userIds = [owner, viewer, follower, hiddenOwner, followersOwner];

    const platform = { pc: 9601, ps5: 9602 };
    const genre = { action: 9601, rpg: 9602, strategy: 9603 };
    const game = {
        played: 960001,
        finished2024: 960002,
        private: 960003,
        followers: 960004,
        finished2025: 960005,
        planned: 960006,
        playing: 960007,
        outside: 960008,
        privateCollectionOnly: 960009,
        hidden: 960010,
        followersOnly: 960011,
    };
    const publicCollectionId = randomUUID();
    const privateCollectionId = randomUUID();
    const entry = {
        played: randomUUID(),
        finished2024: randomUUID(),
        private: randomUUID(),
        followers: randomUUID(),
        finished2025: randomUUID(),
        planned: randomUUID(),
        playing: randomUUID(),
        outside: randomUUID(),
        privateCollectionOnly: randomUUID(),
        hidden: randomUUID(),
        followersOnly: randomUUID(),
        viewerOwn: randomUUID(),
        viewerOwnSecond: randomUUID(),
    };

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        initializeTransactionalContext({
            storageDriver: StorageDriver.ASYNC_LOCAL_STORAGE,
        });
        addTransactionalDataSource(source);

        for (const [index, userId] of userIds.entries()) {
            const visibility =
                userId === hiddenOwner
                    ? LibraryVisibility.Private
                    : userId === followersOwner
                      ? LibraryVisibility.Followers
                      : LibraryVisibility.Public;
            await source.query(
                "INSERT INTO `profile` (`userId`, `username`, `libraryVisibility`) VALUES (?, ?, ?)",
                [userId, `ls${index}${randomUUID().slice(0, 8)}`, visibility],
            );
            await source.query("INSERT INTO `library` (`userId`) VALUES (?)", [
                userId,
            ]);
        }
        await source.query(
            "INSERT INTO `user_follow` (`followerUserId`, `followedUserId`) VALUES (?, ?), (?, ?)",
            [follower, owner, follower, followersOwner],
        );

        await source.query(
            "INSERT IGNORE INTO `game_platform` (`id`, `name`, `abbreviation`) VALUES (?, 'PC', 'PC'), (?, 'PS5', 'PS5')",
            [platform.pc, platform.ps5],
        );
        await source.query(
            "INSERT IGNORE INTO `game_genre` (`id`, `name`, `slug`) VALUES (?, 'Action', 'sum-action'), (?, 'RPG', 'sum-rpg'), (?, 'Strategy', 'sum-strategy')",
            [genre.action, genre.rpg, genre.strategy],
        );

        const games = [
            [game.played, "Summary Game Played", "2020-05-01"],
            [game.finished2024, "Summary Game Finished 2024", "2015-01-01"],
            [game.private, "Summary Game Private", "2022-01-01"],
            [game.followers, "Summary Game Followers", "2018-01-01"],
            [game.finished2025, "Summary Game Finished 2025", "2017-01-01"],
            [game.planned, "Summary Game Planned", "2016-01-01"],
            [game.playing, "Summary Game Playing", "2014-01-01"],
            [game.outside, "Summary Game Outside", "2013-01-01"],
            [
                game.privateCollectionOnly,
                "Summary Game Private Collection",
                "2012-01-01",
            ],
            [game.hidden, "Summary Game Hidden", "2011-01-01"],
            [game.followersOnly, "Summary Game Followers Only", "2010-01-01"],
        ];
        await source.query(
            `INSERT IGNORE INTO game (id, name, slug, category, firstReleaseDate) VALUES ${games.map(() => "(?, ?, ?, 0, ?)").join(", ")}`,
            games.flatMap(([id, name, releaseDate]) => [
                id,
                name,
                `summary-${id}`,
                releaseDate,
            ]),
        );
        await source.query(
            "INSERT IGNORE INTO game_genres_game_genre (gameId, gameGenreId) VALUES (?, ?), (?, ?), (?, ?), (?, ?), (?, ?), (?, ?), (?, ?), (?, ?), (?, ?)",
            [
                game.played,
                genre.action,
                game.played,
                genre.rpg,
                game.finished2024,
                genre.action,
                game.private,
                genre.strategy,
                game.finished2025,
                genre.rpg,
                game.planned,
                genre.rpg,
                game.playing,
                genre.action,
                game.outside,
                genre.strategy,
                game.privateCollectionOnly,
                genre.strategy,
            ],
        );

        await source.query(
            "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`) VALUES (?, ?, 'Public', 1), (?, ?, 'Private', 0)",
            [publicCollectionId, owner, privateCollectionId, owner],
        );

        const insertEntry = (
            id: string,
            gameId: number,
            visibility: LibraryVisibility,
            status: CollectionEntryStatus,
            extra: {
                isFavorite?: boolean;
                createdAt?: string;
                finishedAt?: string | null;
                libraryUserId?: string;
            } = {},
        ) =>
            source.query(
                "INSERT INTO `collection_entry` (`id`, `libraryUserId`, `gameId`, `visibility`, `status`, `isFavorite`, `createdAt`, `finishedAt`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    id,
                    extra.libraryUserId ?? owner,
                    gameId,
                    visibility,
                    status,
                    extra.isFavorite ?? false,
                    extra.createdAt ?? "2026-01-01 00:00:00",
                    extra.finishedAt ?? null,
                ],
            );

        await insertEntry(
            entry.played,
            game.played,
            LibraryVisibility.Public,
            CollectionEntryStatus.PLAYING,
            { isFavorite: true, createdAt: "2026-01-01 00:00:00" },
        );
        await insertEntry(
            entry.finished2024,
            game.finished2024,
            LibraryVisibility.Public,
            CollectionEntryStatus.FINISHED,
            {
                createdAt: "2026-01-05 00:00:00",
                finishedAt: "2024-06-15 00:00:00",
            },
        );
        await insertEntry(
            entry.private,
            game.private,
            LibraryVisibility.Private,
            CollectionEntryStatus.PLANNED,
            { createdAt: "2026-01-06 00:00:00" },
        );
        await insertEntry(
            entry.followers,
            game.followers,
            LibraryVisibility.Followers,
            CollectionEntryStatus.DROPPED,
            { createdAt: "2026-01-07 00:00:00" },
        );
        await insertEntry(
            entry.finished2025,
            game.finished2025,
            LibraryVisibility.Public,
            CollectionEntryStatus.FINISHED,
            {
                createdAt: "2026-01-08 00:00:00",
                finishedAt: "2025-02-01 00:00:00",
            },
        );
        await insertEntry(
            entry.planned,
            game.planned,
            LibraryVisibility.Public,
            CollectionEntryStatus.PLANNED,
            { isFavorite: true, createdAt: "2026-01-09 00:00:00" },
        );
        await insertEntry(
            entry.playing,
            game.playing,
            LibraryVisibility.Public,
            CollectionEntryStatus.PLAYING,
            { isFavorite: true, createdAt: "2026-01-10 00:00:00" },
        );
        await insertEntry(
            entry.outside,
            game.outside,
            LibraryVisibility.Public,
            CollectionEntryStatus.FINISHED,
            {
                createdAt: "2026-01-11 00:00:00",
                finishedAt: "2025-03-01 00:00:00",
            },
        );
        await insertEntry(
            entry.privateCollectionOnly,
            game.privateCollectionOnly,
            LibraryVisibility.Public,
            CollectionEntryStatus.PLANNED,
            { createdAt: "2026-01-12 00:00:00" },
        );

        await insertEntry(
            entry.hidden,
            game.hidden,
            LibraryVisibility.Public,
            CollectionEntryStatus.PLANNED,
            { libraryUserId: hiddenOwner },
        );
        await insertEntry(
            entry.followersOnly,
            game.followersOnly,
            LibraryVisibility.Public,
            CollectionEntryStatus.PLANNED,
            { libraryUserId: followersOwner },
        );

        // The viewer's own library, private on purpose: in-common ignores its visibility.
        await insertEntry(
            entry.viewerOwn,
            game.played,
            LibraryVisibility.Private,
            CollectionEntryStatus.PLANNED,
            { libraryUserId: viewer },
        );
        await insertEntry(
            entry.viewerOwnSecond,
            game.finished2025,
            LibraryVisibility.Private,
            CollectionEntryStatus.PLANNED,
            { libraryUserId: viewer },
        );

        await source.query(
            `INSERT INTO collection_entry_collections_collection (collectionEntryId, collectionId, \`order\`) VALUES ${Array.from({ length: 8 }, () => "(?, ?, ?)").join(", ")}`,
            [
                entry.followers,
                publicCollectionId,
                5,
                entry.finished2024,
                publicCollectionId,
                10,
                entry.finished2025,
                publicCollectionId,
                20,
                entry.planned,
                publicCollectionId,
                30,
                entry.playing,
                publicCollectionId,
                40,
                entry.played,
                publicCollectionId,
                50,
                entry.private,
                privateCollectionId,
                10,
                entry.privateCollectionOnly,
                privateCollectionId,
                20,
            ],
        );

        const reviews: { entryId: string; gameId: number; rating: number }[] = [
            { entryId: entry.played, gameId: game.played, rating: 5 },
            {
                entryId: entry.finished2024,
                gameId: game.finished2024,
                rating: 3,
            },
            {
                entryId: entry.finished2025,
                gameId: game.finished2025,
                rating: 4,
            },
            { entryId: entry.playing, gameId: game.playing, rating: 4.5 },
        ];
        await source.query(
            `INSERT INTO review (id, rating, gameId, profileUserId, collectionEntryId) VALUES ${reviews.map(() => "(?, ?, ?, ?, ?)").join(", ")}`,
            reviews.flatMap(({ entryId, gameId, rating }) => [
                randomUUID(),
                rating,
                gameId,
                owner,
                entryId,
            ]),
        );

        await source.query(
            "INSERT IGNORE INTO `game_cover_option` (`gameId`, `kind`, `origin`, `igdbId`, `label`) VALUES (?, 'alternative', 'cover', 996001, 'summary')",
            [game.played],
        );
        const [{ id: coverOptionId }] = await source.query(
            "SELECT `id` FROM `game_cover_option` WHERE `origin` = 'cover' AND `igdbId` = 996001",
        );
        await source.query(
            "INSERT INTO `user_game_cover` (`userId`, `gameId`, `coverOptionId`) VALUES (?, ?, ?)",
            [owner, game.played, coverOptionId],
        );

        await source.query(
            `INSERT INTO user_playtime (profileUserId, gameId, source, platformId, totalPlaytimeSeconds) VALUES (?, ?, 'steam', ?, 3600), (?, ?, 'psn', ?, 1800), (?, ?, 'steam', ?, 100), (?, ?, 'retroachievements', ?, 7200), (?, ?, 'desktop', ?, 7000)`,
            [
                owner,
                game.played,
                platform.pc,
                owner,
                game.played,
                platform.ps5,
                owner,
                game.finished2024,
                platform.pc,
                owner,
                game.finished2025,
                platform.pc,
                // Measured twice on one platform: only the larger one counts.
                owner,
                game.finished2025,
                platform.pc,
            ],
        );

        await source.query(
            "INSERT INTO collection_entry_owned_platforms_game_platform (collectionEntryId, gamePlatformId) VALUES (?, ?), (?, ?), (?, ?), (?, ?), (?, ?), (?, ?)",
            [
                entry.played,
                platform.pc,
                entry.finished2024,
                platform.pc,
                entry.finished2024,
                platform.ps5,
                entry.followers,
                platform.pc,
                entry.finished2025,
                platform.pc,
                entry.planned,
                platform.ps5,
            ],
        );

        const libraryAccess = new LibraryAccessService(
            source.getRepository(Profile),
            source.getRepository(UserFollow),
            source.getRepository(CollectionEntry),
        );
        summaryService = new LibrarySummaryService(
            source.getRepository(CollectionEntry),
            libraryAccess,
        );
        const collections = new CollectionsService(
            source.getRepository(Collection),
            { isSupporter: jest.fn(async () => false) } as never,
            undefined,
            libraryAccess,
            { enqueue: jest.fn() } as never,
        );
        entriesService = new CollectionsEntriesService(
            source.getRepository(CollectionEntry),
            source.getRepository(CollectionEntryToCollection),
            { register: jest.fn() } as never,
            { addTrackingJob: jest.fn() } as never,
            { registerLevelExpIncreaseActivity: jest.fn() } as never,
            collections,
            { findOneByIdOrFail: jest.fn() } as never,
            source.getRepository(UserGameCover),
            undefined,
            libraryAccess,
        );
    }, 120000);

    afterAll(async () => {
        deleteDataSourceByName("default");
        if (source?.isInitialized) {
            await source.query(
                `DELETE FROM user_follow WHERE followerUserId IN (${userIds.map(() => "?").join(", ")}) OR followedUserId IN (${userIds.map(() => "?").join(", ")})`,
                [...userIds, ...userIds],
            );
            await source.query(
                `DELETE FROM library WHERE userId IN (${userIds.map(() => "?").join(", ")})`,
                userIds,
            );
            await source.query(
                `DELETE FROM profile WHERE userId IN (${userIds.map(() => "?").join(", ")})`,
                userIds,
            );
            await source.destroy();
        }
    });

    const allFacets = Object.values(LibrarySummaryFacet).join(",");

    it("returns only the requested facets", async () => {
        const result = await summaryService.findSummary(
            owner,
            owner,
            await summaryDto({
                facets: "statuses,collections",
            }),
        );

        expect(Object.keys(result).sort()).toEqual([
            "collections",
            "statuses",
            "total",
        ]);
        expect(result.total).toBe(9);
        expect(facetCounts(result.statuses!)).toEqual({
            playing: 2,
            finished: 3,
            planned: 3,
            dropped: 1,
        });
        expect(result.favorites).toBeUndefined();
    });

    it("returns only total when no facet is requested", async () => {
        const result = await summaryService.findSummary(
            viewer,
            owner,
            await summaryDto({}),
        );

        expect(result).toEqual({ total: 7 });
    });

    it("parses bracket lists and comma-separated facet keys", async () => {
        const bracketed = await summaryDto({
            "facets[]": ["statuses", "platforms"],
            "platformIds[]": ["9601"],
        });
        const commaSeparated = await summaryDto({
            facets: "statuses,platforms",
        });

        expect(bracketed.facets).toEqual([
            LibrarySummaryFacet.Statuses,
            LibrarySummaryFacet.Platforms,
        ]);
        expect(bracketed.platformIds).toEqual([platform.pc]);
        expect(commaSeparated.facets).toEqual(bracketed.facets);
    });

    it("rejects an unknown facet with 400", async () => {
        await expect(
            summaryDto({ facets: "statuses,unknownFacet" }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("counts every facet for the owner", async () => {
        const result = await summaryService.findSummary(
            owner,
            owner,
            await summaryDto({ facets: allFacets }),
        );
        const collections = collectionsById(result.collections!);

        expect(result.total).toBe(9);
        expect(facetCounts(result.statuses!)).toEqual({
            playing: 2,
            finished: 3,
            planned: 3,
            dropped: 1,
        });
        expect(facetCounts(result.platforms!)).toEqual({
            [platform.pc]: 4,
            [platform.ps5]: 2,
        });
        expect(facetCounts(result.genres!)).toEqual({
            [genre.action]: 3,
            [genre.rpg]: 3,
            [genre.strategy]: 3,
        });
        expect(facetCounts(result.categories!)).toEqual({ 0: 9 });
        expect(facetCounts(result.visibility!)).toEqual({
            public: 7,
            followers: 1,
            private: 1,
        });
        expect(facetCounts(result.releaseYears!)).toEqual({
            2020: 1,
            2015: 1,
            2022: 1,
            2018: 1,
            2017: 1,
            2016: 1,
            2014: 1,
            2013: 1,
            2012: 1,
        });
        expect(facetCounts(result.finishYears!)).toEqual({
            2024: 1,
            2025: 2,
        });
        expect(result.favorites).toBe(3);
        expect(result.hasCustomCover).toBe(1);
        expect(result.hasReview).toBe(4);
        expect(result.unrated).toBe(5);
        expect(result.outsideAnyCollection).toBe(1);
        expect(result.totalPlaytime).toBe(12700);

        expect(collections.get(publicCollectionId)).toEqual({
            collectionId: publicCollectionId,
            count: 6,
            gameIds: [
                game.followers,
                game.finished2024,
                game.finished2025,
                game.planned,
            ],
        });
        expect(collections.get(privateCollectionId)).toEqual({
            collectionId: privateCollectionId,
            count: 2,
            gameIds: [game.private, game.privateCollectionOnly],
        });
    });

    it("counts only visible entries and public collections for a visitor", async () => {
        const result = await summaryService.findSummary(
            viewer,
            owner,
            await summaryDto({ facets: allFacets }),
        );

        expect(result.total).toBe(7);
        expect(facetCounts(result.statuses!)).toEqual({
            playing: 2,
            finished: 3,
            planned: 2,
        });
        expect(facetCounts(result.platforms!)).toEqual({
            [platform.pc]: 3,
            [platform.ps5]: 2,
        });
        expect(facetCounts(result.genres!)).toEqual({
            [genre.action]: 3,
            [genre.rpg]: 3,
            [genre.strategy]: 2,
        });
        expect(result.visibility).toEqual([]);
        expect(facetCounts(result.finishYears!)).toEqual({
            2024: 1,
            2025: 2,
        });
        expect(result.favorites).toBe(3);
        expect(result.hasCustomCover).toBe(1);
        expect(result.hasReview).toBe(4);
        expect(result.unrated).toBe(3);
        expect(result.outsideAnyCollection).toBe(2);
        expect(result.inCommon).toBe(2);
        expect(result.totalPlaytime).toBe(12700);
        expect(result.collections).toEqual([
            {
                collectionId: publicCollectionId,
                count: 5,
                gameIds: [
                    game.finished2024,
                    game.finished2025,
                    game.planned,
                    game.playing,
                ],
            },
        ]);
    });

    it("keeps followers-only entries for a follower", async () => {
        const result = await summaryService.findSummary(
            follower,
            owner,
            await summaryDto({
                facets: "collections,visibility,totalPlaytime",
            }),
        );

        expect(result.total).toBe(8);
        expect(result.visibility).toEqual([]);
        expect(result.totalPlaytime).toBe(12700);
        expect(result.collections).toEqual([
            {
                collectionId: publicCollectionId,
                count: 6,
                gameIds: [
                    game.followers,
                    game.finished2024,
                    game.finished2025,
                    game.planned,
                ],
            },
        ]);
    });

    it("returns total 0 with empty facets for a hidden library", async () => {
        const result = await summaryService.findSummary(
            viewer,
            hiddenOwner,
            await summaryDto({
                facets: "statuses,favorites,collections,visibility,totalPlaytime,inCommon",
            }),
        );

        expect(result).toEqual({
            total: 0,
            statuses: [],
            favorites: 0,
            collections: [],
            visibility: [],
            totalPlaytime: 0,
            inCommon: 0,
        });
    });

    it("returns total 0 with empty facets for a non-follower of a followers-only library", async () => {
        const result = await summaryService.findSummary(
            viewer,
            followersOwner,
            await summaryDto({ facets: "statuses,favorites,totalPlaytime" }),
        );

        expect(result).toEqual({
            total: 0,
            statuses: [],
            favorites: 0,
            totalPlaytime: 0,
        });
    });

    it("matches the listing total for the same filters", async () => {
        const queries: object[] = [
            {},
            { "status[]": [CollectionEntryStatus.FINISHED] },
            { "platformIds[]": [platform.pc] },
            { "genreIds[]": [genre.action, genre.rpg] },
            {
                "platformIds[]": [platform.ps5],
                minRating: "5",
                match: "any",
            },
            { minRating: "4", includeUnrated: "true" },
            { playtimeMinSeconds: "2000", playtimeMaxSeconds: "8000" },
            { releaseYearFrom: "2015", releaseYearTo: "2020" },
            { addedFrom: "2026-01-05", addedTo: "2026-01-09" },
            { hasCustomCover: "true" },
            { "visibility[]": [LibraryVisibility.Private] },
            { "collectionIds[]": [privateCollectionId] },
            { notInCollection: "true" },
            { search: "Summary Game" },
            { inCommon: "true" },
        ];

        for (const queriedBy of [owner, viewer]) {
            for (const query of queries) {
                const [, listingTotal] =
                    await entriesService.findAllByUserIdWithPermissions(
                        queriedBy,
                        owner,
                        await listingDto(query),
                    );
                const result = await summaryService.findSummary(
                    queriedBy,
                    owner,
                    await summaryDto(query),
                );

                expect({ queriedBy, query, total: result.total }).toEqual({
                    queriedBy,
                    query,
                    total: listingTotal,
                });
                expect(Object.keys(result)).toEqual(["total"]);
            }
        }

        await expect(
            entriesService.findAllByUserIdWithPermissions(undefined, owner, {
                inCommon: true,
            }),
        ).resolves.toEqual([[], 0]);
        await expect(
            summaryService.findSummary(
                undefined,
                owner,
                await summaryDto({
                    inCommon: "true",
                    facets: "favorites,collections",
                }),
            ),
        ).resolves.toEqual({ total: 0, favorites: 0, collections: [] });
    });
});
