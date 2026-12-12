import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { NotFoundException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../../test/notifications/notification-test-harness";
import { CollectionEntry } from "../../collections/collections-entries/entities/collection-entry.entity";
import { CollectionEntryStatus } from "../../collections/collections-entries/collections-entries.constants";
import { MATURE_THEME_ID } from "../../game/game-filter/game-filter.constants";
import { EGameCategory } from "../../game/game-repository/game-repository.constants";
import { LibraryVisibility } from "../../libraries/library-visibility.constants";
import { PickerSnooze } from "./entities/picker-snooze.entity";
import { RecommendationPickerService } from "./picker.service";
import { PickerDailyKind, PickerReasonType } from "./dto/picker-response.dto";
import {
    PickerMood,
    PickerPlaytime,
    PickerStatus,
} from "./dto/picker-filters.dto";

/** Fixed ids so a crashed run is cleaned up by the next one; the game range is this spec's own. */
const USER = "25100000-0000-4000-8000-0000000000a1";
const FRIEND_A = "25100000-0000-4000-8000-0000000000a2";
const FRIEND_B = "25100000-0000-4000-8000-0000000000a3";
const USER_IDS = [USER, FRIEND_A, FRIEND_B];
const GAME_BASE = 9_870_000;
const GAME_MAX = GAME_BASE + 20;
const PC = 9_871_001;
const PS5 = 9_871_002;
const SWITCH = 9_871_003;
const PLATFORM_IDS = [PC, PS5, SWITCH];
const RELAX_GENRE_ID = 9; // IGDB "Puzzle", the only relax genre the fixtures attach.
const collectionId = randomUUID();

const game = (index: number) => GAME_BASE + index;
const gameName = (index: number) => `Picker Game ${index}`;

const daysAgo = (days: number) =>
    new Date(Date.now() - days * 86_400_000)
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");

type CapturedStatement = { query: string };

describe("Recommendation picker (MySQL)", () => {
    let source: DataSource;
    let service: RecommendationPickerService;
    let captured: CapturedStatement[] = [];
    let captureEnabled = false;
    let entryIds: Record<number, string> = {};

    async function insertRows(
        table: string,
        columns: string[],
        rows: unknown[][],
    ): Promise<void> {
        if (rows.length === 0) return;
        await source.query(
            `INSERT IGNORE INTO \`${table}\` (${columns
                .map((column) => `\`${column}\``)
                .join(", ")}) VALUES ${rows
                .map(() => `(${columns.map(() => "?").join(", ")})`)
                .join(", ")}`,
            rows.flat(),
        );
    }

    async function cleanupOwnRows(): Promise<void> {
        const placeholders = USER_IDS.map(() => "?").join(", ");
        await source.query(
            `DELETE FROM picker_snooze WHERE userId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM review WHERE profileUserId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM user_follow WHERE followerUserId IN (${placeholders}) OR followedUserId IN (${placeholders})`,
            [...USER_IDS, ...USER_IDS],
        );
        await source.query(
            `DELETE FROM collection_entry_collections_collection WHERE collectionEntryId IN (SELECT id FROM collection_entry WHERE libraryUserId IN (${placeholders})) OR collectionId = ?`,
            [...USER_IDS, collectionId],
        );
        await source.query(
            `DELETE FROM collection_entry_owned_platforms_game_platform WHERE collectionEntryId IN (SELECT id FROM collection_entry WHERE libraryUserId IN (${placeholders}))`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM collection_entry WHERE libraryUserId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query("DELETE FROM collection WHERE id = ?", [
            collectionId,
        ]);
        await source.query(
            `DELETE FROM library WHERE userId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM profile WHERE userId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            "DELETE FROM game_similar_games_game WHERE gameId_1 BETWEEN ? AND ?",
            [GAME_BASE, GAME_MAX],
        );
        await source.query(
            "DELETE FROM game_genres_game_genre WHERE gameId BETWEEN ? AND ?",
            [GAME_BASE, GAME_MAX],
        );
        await source.query(
            "DELETE FROM game_themes_game_theme WHERE gameId BETWEEN ? AND ?",
            [GAME_BASE, GAME_MAX],
        );
        await source.query(
            "DELETE FROM game_time_to_beat WHERE gameId BETWEEN ? AND ?",
            [GAME_BASE, GAME_MAX],
        );
        await source.query("DELETE FROM game WHERE id BETWEEN ? AND ?", [
            GAME_BASE,
            GAME_MAX,
        ]);
        await source.query(
            `DELETE FROM game_platform WHERE id IN (${PLATFORM_IDS.map(() => "?").join(", ")})`,
            PLATFORM_IDS,
        );
    }

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        source.setOptions({
            logger: {
                logQuery(query: string) {
                    if (captureEnabled && /^\s*(select|with)/i.test(query)) {
                        captured.push({ query });
                    }
                },
                logQueryError(error: string) {
                    console.error("query failed", error);
                },
                logQuerySlow() {},
            } as never,
        });

        await cleanupOwnRows();

        await insertRows(
            "profile",
            ["userId", "username", "libraryVisibility"],
            USER_IDS.map((userId, index) => [
                userId,
                `picker-user-${index}-${randomUUID().slice(0, 8)}`,
                LibraryVisibility.Public,
            ]),
        );
        await source.query(
            `INSERT INTO \`library\` (\`userId\`) VALUES ${USER_IDS.map(() => "(?)").join(", ")}`,
            USER_IDS,
        );
        await insertRows(
            "game_platform",
            ["id", "name", "abbreviation"],
            [
                [PC, "PC", "PC"],
                [PS5, "PlayStation 5", "PS5"],
                [SWITCH, "Nintendo Switch", "NS"],
            ],
        );
        await source.query(
            "INSERT IGNORE INTO `game_genre` (`id`, `name`, `slug`) VALUES (?, 'Puzzle', 'puzzle')",
            [RELAX_GENRE_ID],
        );
        await insertRows(
            "game",
            ["id", "name", "slug"],
            Array.from({ length: GAME_MAX - GAME_BASE + 1 }, (_, index) => [
                game(index),
                gameName(index),
                `picker-game-${index}`,
            ]),
        );
        // Game 0 is the only relax (Puzzle) game of the library.
        await insertRows(
            "game_genres_game_genre",
            ["gameId", "gameGenreId"],
            [[game(0), RELAX_GENRE_ID]],
        );
        await insertRows(
            "game_time_to_beat",
            ["gameId", "hastilySeconds", "fetchedAt"],
            [
                [game(0), 3 * 3_600, daysAgo(1)],
                [game(1), 20 * 3_600, daysAgo(1)],
                [game(2), 40 * 3_600, daysAgo(1)],
            ],
        );
        // User reviewed games 11 (4.5 stars) and 12 (4 stars); both are similar to planned games.
        await insertRows(
            "game_similar_games_game",
            ["gameId_1", "gameId_2"],
            [
                [game(0), game(11)],
                [game(2), game(12)],
            ],
        );
        await source.query(
            "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`) VALUES (?, ?, ?, 1)",
            [collectionId, USER, "Picker Collection"],
        );

        // Planned 0..8 (9 games), playing 9, dropped 10, finished 11/12 (the user's reviews).
        const entries: Array<{
            gameId: number;
            userId: string;
            status: CollectionEntryStatus;
            plannedAt: string | null;
            platforms: number[];
        }> = [
            {
                gameId: game(0),
                userId: USER,
                status: CollectionEntryStatus.PLANNED,
                plannedAt: daysAgo(10),
                platforms: [PC],
            },
            {
                gameId: game(1),
                userId: USER,
                status: CollectionEntryStatus.PLANNED,
                plannedAt: daysAgo(2_000),
                platforms: [PC, PS5],
            },
            {
                gameId: game(2),
                userId: USER,
                status: CollectionEntryStatus.PLANNED,
                plannedAt: daysAgo(300),
                platforms: [SWITCH],
            },
            {
                gameId: game(3),
                userId: USER,
                status: CollectionEntryStatus.PLANNED,
                plannedAt: daysAgo(20),
                platforms: [PC],
            },
            {
                gameId: game(4),
                userId: USER,
                status: CollectionEntryStatus.PLANNED,
                plannedAt: daysAgo(30),
                platforms: [PC],
            },
            {
                gameId: game(5),
                userId: USER,
                status: CollectionEntryStatus.PLANNED,
                plannedAt: daysAgo(40),
                platforms: [PC],
            },
            {
                gameId: game(6),
                userId: USER,
                status: CollectionEntryStatus.PLANNED,
                plannedAt: daysAgo(50),
                platforms: [PC],
            },
            {
                gameId: game(7),
                userId: USER,
                status: CollectionEntryStatus.PLANNED,
                plannedAt: daysAgo(60),
                platforms: [PC],
            },
            {
                gameId: game(8),
                userId: USER,
                status: CollectionEntryStatus.PLANNED,
                plannedAt: daysAgo(70),
                platforms: [PC],
            },
            {
                gameId: game(9),
                userId: USER,
                status: CollectionEntryStatus.PLAYING,
                plannedAt: null,
                platforms: [PC],
            },
            {
                gameId: game(10),
                userId: USER,
                status: CollectionEntryStatus.DROPPED,
                plannedAt: null,
                platforms: [PC],
            },
            {
                gameId: game(11),
                userId: USER,
                status: CollectionEntryStatus.FINISHED,
                plannedAt: null,
                platforms: [PC],
            },
            {
                gameId: game(12),
                userId: USER,
                status: CollectionEntryStatus.FINISHED,
                plannedAt: null,
                platforms: [PC],
            },
            // Both friends finished game 1.
            {
                gameId: game(1),
                userId: FRIEND_A,
                status: CollectionEntryStatus.FINISHED,
                plannedAt: null,
                platforms: [PC],
            },
            {
                gameId: game(1),
                userId: FRIEND_B,
                status: CollectionEntryStatus.FINISHED,
                plannedAt: null,
                platforms: [PC],
            },
        ];

        const ids = entries.map(() => randomUUID());
        await insertRows(
            "collection_entry",
            [
                "id",
                "libraryUserId",
                "gameId",
                "visibility",
                "status",
                "createdAt",
                "plannedAt",
            ],
            entries.map((entry, index) => [
                ids[index],
                entry.userId,
                entry.gameId,
                LibraryVisibility.Private,
                entry.status,
                daysAgo(100),
                entry.plannedAt,
            ]),
        );
        entryIds = Object.fromEntries(
            entries
                .map((entry, index) => [entry.gameId, ids[index]])
                .filter((_, index) => entries[index].userId === USER),
        );
        await insertRows(
            "collection_entry_owned_platforms_game_platform",
            ["collectionEntryId", "gamePlatformId"],
            entries.flatMap((entry, index) =>
                entry.platforms.map((platformId) => [ids[index], platformId]),
            ),
        );
        await insertRows(
            "collection_entry_collections_collection",
            ["collectionEntryId", "collectionId", "order"],
            [
                [entryIds[game(0)], collectionId, 1],
                [entryIds[game(1)], collectionId, 2],
            ],
        );
        await insertRows(
            "review",
            ["id", "rating", "gameId", "profileUserId", "collectionEntryId"],
            [
                [randomUUID(), 4.5, game(11), USER, entryIds[game(11)]],
                [randomUUID(), 4, game(12), USER, entryIds[game(12)]],
                [randomUUID(), 5, game(1), FRIEND_A, ids[entries.length - 2]],
                [randomUUID(), 4, game(1), FRIEND_B, ids[entries.length - 1]],
            ],
        );
        await insertRows(
            "user_follow",
            ["followerUserId", "followedUserId"],
            [
                [USER, FRIEND_A],
                [USER, FRIEND_B],
            ],
        );
        await source.query(
            "ANALYZE TABLE collection_entry, collection_entry_owned_platforms_game_platform, collection_entry_collections_collection, game_time_to_beat, review, game_similar_games_game",
        );

        service = new RecommendationPickerService(
            source.getRepository(CollectionEntry),
            source.getRepository(PickerSnooze),
            source,
        );
    }, 240_000);

    afterAll(async () => {
        if (source?.isInitialized) {
            try {
                await cleanupOwnRows();
            } finally {
                await source.destroy();
            }
        }
    }, 120_000);

    async function captureQueries<T>(
        run: () => Promise<T>,
    ): Promise<[T, number]> {
        captured = [];
        captureEnabled = true;
        try {
            return [await run(), captured.length];
        } finally {
            captureEnabled = false;
        }
    }

    it("counts the default planned library and applies every filter", async () => {
        expect(await service.count(USER, {})).toEqual({ count: 9 });
        expect(
            await service.count(USER, { statuses: [PickerStatus.PLAYING] }),
        ).toEqual({ count: 1 });
        expect(
            await service.count(USER, {
                statuses: [PickerStatus.PLANNED, PickerStatus.DROPPED],
            }),
        ).toEqual({ count: 10 });
        expect(await service.count(USER, { platformIds: [PS5] })).toEqual({
            count: 1,
        });
        expect(await service.count(USER, { platformIds: [PC] })).toEqual({
            count: 8,
        });
        expect(
            await service.count(USER, { playtime: PickerPlaytime.SHORT }),
        ).toEqual({ count: 1 });
        expect(
            await service.count(USER, { playtime: PickerPlaytime.MEDIUM }),
        ).toEqual({ count: 1 });
        expect(
            await service.count(USER, { playtime: PickerPlaytime.LONG }),
        ).toEqual({ count: 1 });
        expect(await service.count(USER, { mood: PickerMood.RELAX })).toEqual({
            count: 1,
        });
        expect(await service.count(USER, { collectionId })).toEqual({
            count: 2,
        });
        expect(
            await service.count(USER, {
                excludeGameIds: Array.from({ length: 8 }, (_, index) =>
                    game(index),
                ),
            }),
        ).toEqual({ count: 1 });
        expect(
            await service.count(USER, {
                playtime: PickerPlaytime.SHORT,
                platformIds: [PC],
            }),
        ).toEqual({ count: 1 });
    });

    it("draws the only remaining game with all its reasons", async () => {
        const [result, statements] = await captureQueries(() =>
            service.draw(USER, {
                excludeGameIds: [
                    game(0),
                    game(2),
                    game(3),
                    game(4),
                    game(5),
                    game(6),
                    game(7),
                    game(8),
                ],
                playtime: PickerPlaytime.MEDIUM,
            }),
        );

        expect(result.count).toBe(1);
        expect(result.suggestion?.gameId).toBe(game(1));
        expect(result.suggestion).toMatchObject({
            gameId: game(1),
            ttbMainSeconds: 20 * 3_600,
            platformAbbreviations: ["PC", "PS5"],
        });
        expect(result.suggestion?.plannedAt?.slice(0, 10)).toBe(
            daysAgo(2_000).slice(0, 10),
        );
        const reasons = result.suggestion?.reasons ?? [];
        expect(reasons.map((reason) => reason.type)).toEqual([
            PickerReasonType.QUEUED,
            PickerReasonType.FITS_PLAYTIME,
            PickerReasonType.FRIENDS_FINISHED,
        ]);
        expect(reasons[1]).toEqual({
            type: PickerReasonType.FITS_PLAYTIME,
            playtime: PickerPlaytime.MEDIUM,
        });
        expect(reasons[2]).toEqual({
            type: PickerReasonType.FRIENDS_FINISHED,
            count: 2,
            averageRating: 4.5,
        });
        // candidates + affinity + platforms + friends, no per-game query.
        expect(statements).toBeLessThanOrEqual(5);
    });

    it("reports the best rated similar game as a reason", async () => {
        const result = await service.draw(USER, {
            excludeGameIds: [0, 1, 3, 4, 5, 6, 7, 8].map(game),
        });
        expect(result.suggestion?.gameId).toBe(game(2));

        const suggestion = await service.suggestion(USER, game(2));
        expect(suggestion.reasons).toContainEqual({
            type: PickerReasonType.SIMILAR,
            similarGameId: game(12),
            similarGameName: gameName(12),
            rating: 4,
        });
    });

    it("returns up to 8 distinct duel candidates from the filtered library", async () => {
        const [result, statements] = await captureQueries(() =>
            service.duel(USER, {}),
        );
        const gameIds = result.items.map((item) => item.gameId);
        expect(gameIds).toHaveLength(8);
        expect(new Set(gameIds).size).toBe(8);
        for (const gameId of gameIds) {
            expect(gameId).toBeGreaterThanOrEqual(game(0));
            expect(gameId).toBeLessThanOrEqual(game(8));
        }
        expect(result.items[0]).toEqual(
            expect.objectContaining({
                platformAbbreviations: expect.any(Array),
                plannedAt: expect.any(String),
            }),
        );
        // candidates + affinity + platforms.
        expect(statements).toBeLessThanOrEqual(3);

        const shortDuel = await service.duel(USER, {
            playtime: PickerPlaytime.SHORT,
        });
        expect(shortDuel.items.map((item) => item.gameId)).toEqual([game(0)]);
    });

    it("picks the same three daily games for the same user and day", async () => {
        const now = new Date("2026-06-01T12:00:00.000Z");
        const [first, statements] = await captureQueries(() =>
            service.daily(USER, now),
        );
        const second = await service.daily(USER, now);

        expect(first.plannedCount).toBe(9);
        expect(first.items).toHaveLength(3);
        expect(new Set(first.items.map((item) => item.gameId)).size).toBe(3);
        expect(first.items.map((item) => item.kind)).toEqual([
            PickerDailyKind.SHORT_SESSION,
            PickerDailyKind.LONGEST_QUEUED,
            PickerDailyKind.MATCHES_YOU,
        ]);
        expect(first.items[0].gameId).toBe(game(0));
        expect(first.items[1].gameId).toBe(game(1));
        expect(first.items[2]).toEqual(
            expect.objectContaining({
                gameId: game(2),
                similarGameId: game(12),
                similarGameName: gameName(12),
                rating: 4,
            }),
        );
        expect(second).toEqual(first);

        // The "longest queued" card now varies between days instead of always taking game(1).
        const otherDays = await Promise.all(
            Array.from({ length: 7 }, (_, offset) =>
                service.daily(
                    USER,
                    new Date(
                        `2026-06-${String(offset + 2).padStart(2, "0")}T12:00:00.000Z`,
                    ),
                ),
            ),
        );
        const queuedPicks = new Set(
            [first, ...otherDays].flatMap((daily) =>
                daily.items
                    .filter(
                        (item) => item.kind === PickerDailyKind.LONGEST_QUEUED,
                    )
                    .map((item) => item.gameId),
            ),
        );
        expect(queuedPicks.size).toBeGreaterThan(1);
        expect(queuedPicks.has(game(0))).toBe(false);
        for (const gameId of queuedPicks) {
            expect(gameId).toBeGreaterThanOrEqual(game(0));
            expect(gameId).toBeLessThanOrEqual(game(8));
        }
        // candidates + planned count + affinity + platforms + one similar name.
        expect(statements).toBeLessThanOrEqual(6);
    });

    it("returns the same daily picks from morning to night", async () => {
        const morning = await service.daily(
            USER,
            new Date("2026-06-01T00:05:00.000Z"),
        );
        const evening = await service.daily(
            USER,
            new Date("2026-06-01T23:55:00.000Z"),
        );
        expect(evening).toEqual(morning);
    });

    it("prefers a better-rated, more popular game inside the longest-queued window", async () => {
        await source.query(
            "UPDATE game SET totalRating = ?, totalRatingCount = ? WHERE id = ?",
            [99, 5_000, game(5)],
        );
        try {
            const picks: number[] = [];
            for (let day = 1; day <= 20; day++) {
                const daily = await service.daily(
                    USER,
                    new Date(
                        `2026-08-${String(day).padStart(2, "0")}T12:00:00.000Z`,
                    ),
                );
                const queued = daily.items.find(
                    (item) => item.kind === PickerDailyKind.LONGEST_QUEUED,
                );
                if (queued) picks.push(queued.gameId);
            }
            // Uniform picking would land on game(5) two or three times in 20 days.
            expect(
                picks.filter((gameId) => gameId === game(5)).length,
            ).toBeGreaterThan(7);
        } finally {
            await source.query(
                "UPDATE game SET totalRating = NULL, totalRatingCount = NULL WHERE id = ?",
                [game(5)],
            );
        }
    });

    it("hides snoozed games from every result until the snooze expires", async () => {
        await service.snooze(USER, game(0));

        expect(await service.count(USER, {})).toEqual({ count: 8 });
        expect(
            (await service.duel(USER, {})).items.map((item) => item.gameId),
        ).not.toContain(game(0));
        const daily = await service.daily(
            USER,
            new Date("2026-06-01T12:00:00.000Z"),
        );
        expect(daily.plannedCount).toBe(9);
        expect(daily.items.map((item) => item.gameId)).not.toContain(game(0));

        // An expired snooze no longer hides the game.
        await source.query(
            "UPDATE picker_snooze SET snoozedUntil = ? WHERE userId = ? AND gameId = ?",
            [daysAgo(1), USER, game(0)],
        );
        expect(await service.count(USER, {})).toEqual({ count: 9 });

        await source.query(
            "DELETE FROM picker_snooze WHERE userId = ? AND gameId = ?",
            [USER, game(0)],
        );
    });

    it("lists status counts, own collections and platforms by usage", async () => {
        const options = await service.getOptions(USER);
        expect(options.plannedCount).toBe(9);
        expect(options.statusCounts).toEqual({
            planned: 9,
            playing: 1,
            dropped: 1,
        });
        expect(options.collections).toEqual([
            { id: collectionId, name: "Picker Collection", count: 2 },
        ]);
        // Most used first; the one-use platforms tie and break by name.
        expect(options.platforms).toEqual([
            { id: PC, name: "PC", abbreviation: "PC" },
            { id: SWITCH, name: "Nintendo Switch", abbreviation: "NS" },
            { id: PS5, name: "PlayStation 5", abbreviation: "PS5" },
        ]);
    });

    it("returns fewer daily items once planned games drop below five", async () => {
        await source.query(
            "UPDATE collection_entry SET status = ? WHERE libraryUserId = ? AND gameId IN (?, ?, ?, ?)",
            [
                CollectionEntryStatus.DROPPED,
                USER,
                game(0),
                game(2),
                game(3),
                game(4),
            ],
        );

        const exactlyFive = await service.daily(
            USER,
            new Date("2026-06-01T12:00:00.000Z"),
        );
        expect(exactlyFive.plannedCount).toBe(5);
        expect(exactlyFive.items.length).toBeGreaterThan(0);

        await source.query(
            "UPDATE collection_entry SET status = ? WHERE libraryUserId = ? AND gameId IN (?, ?, ?)",
            [CollectionEntryStatus.DROPPED, USER, game(6), game(7), game(8)],
        );
        const hidden = await service.daily(
            USER,
            new Date("2026-06-01T12:00:00.000Z"),
        );
        expect(hidden.plannedCount).toBe(2);
        expect(hidden.items).toEqual([]);

        await source.query(
            "UPDATE collection_entry SET status = ? WHERE libraryUserId = ? AND gameId IN (?, ?, ?, ?, ?, ?, ?)",
            [
                CollectionEntryStatus.PLANNED,
                USER,
                game(0),
                game(2),
                game(3),
                game(4),
                game(6),
                game(7),
                game(8),
            ],
        );
    });

    it("keeps fallback longest-queued picks inside the ten-oldest window", async () => {
        const extraGames = Array.from({ length: 8 }, (_, index) =>
            game(13 + index),
        );
        const extraIds = extraGames.map(() => randomUUID());
        await insertRows(
            "collection_entry",
            [
                "id",
                "libraryUserId",
                "gameId",
                "visibility",
                "status",
                "createdAt",
                "plannedAt",
            ],
            extraIds.map((id, index) => [
                id,
                USER,
                extraGames[index],
                LibraryVisibility.Private,
                CollectionEntryStatus.PLANNED,
                daysAgo(1),
                daysAgo(index + 1),
            ]),
        );
        try {
            // No short-session candidate and no affinity left, so the daily fill
            // has to use the fallback for every pick.
            await service.snooze(USER, game(0));
            await service.snooze(USER, game(2));

            const plannedAtByGame = new Map<number, string>([
                [game(1), daysAgo(2_000)],
                [game(3), daysAgo(20)],
                [game(4), daysAgo(30)],
                [game(5), daysAgo(40)],
                [game(6), daysAgo(50)],
                [game(7), daysAgo(60)],
                [game(8), daysAgo(70)],
                ...extraGames.map(
                    (gameId, index) =>
                        [gameId, daysAgo(index + 1)] as [number, string],
                ),
            ]);
            const candidates = () =>
                [...plannedAtByGame.entries()]
                    .map(([gameId, plannedAt]) => ({ gameId, plannedAt }))
                    .sort(
                        (a, b) =>
                            a.plannedAt.localeCompare(b.plannedAt) ||
                            a.gameId - b.gameId,
                    );

            for (let day = 1; day <= 30; day++) {
                const daily = await service.daily(
                    USER,
                    new Date(
                        `2026-09-${String(day).padStart(2, "0")}T12:00:00.000Z`,
                    ),
                );
                expect(daily.items).toHaveLength(3);
                // Replay the picks: each one must be inside the ten oldest of
                // the games still unpicked at that point.
                const remaining = candidates();
                for (const item of daily.items) {
                    expect(item.kind).toBe(PickerDailyKind.LONGEST_QUEUED);
                    const position = remaining.findIndex(
                        (candidate) => candidate.gameId === item.gameId,
                    );
                    expect(position).toBeGreaterThanOrEqual(0);
                    expect(position).toBeLessThan(10);
                    remaining.splice(position, 1);
                }
            }
        } finally {
            await source.query(
                "DELETE FROM picker_snooze WHERE userId = ? AND gameId IN (?, ?)",
                [USER, game(0), game(2)],
            );
            await source.query("DELETE FROM collection_entry WHERE id IN (?)", [
                extraIds,
            ]);
        }
    });

    it("rejects a suggestion request for a game outside the library", async () => {
        await expect(service.suggestion(USER, game(17))).rejects.toThrow(
            "Game not found in the library.",
        );
    });

    /**
     * The pool outside the library: own users, game and platform ids so nothing
     * above moves. Seeded and cleaned here, crashed-run leftovers included.
     */
    describe("external pool", () => {
        const EXT_USER = "25100000-0000-4000-8000-0000000000b1";
        const ONLY_USER = "25100000-0000-4000-8000-0000000000b2";
        const DUEL_USER = "25100000-0000-4000-8000-0000000000b3";
        const EXT_USER_IDS = [EXT_USER, ONLY_USER, DUEL_USER];
        const EXT_GAME_BASE = 9_880_000;
        const EXT_GAME_MAX = EXT_GAME_BASE + 60;
        const EXT_PC = 9_881_001;
        const EXT_PS5 = 9_881_002;
        const EXT_PLATFORM_IDS = [EXT_PC, EXT_PS5];
        const extGame = (index: number) => EXT_GAME_BASE + index;
        const extGameName = (index: number) => `Picker External Game ${index}`;
        const extCollectionId = randomUUID();
        const EXT = {
            /** Library games; the user rated 0, finished 1, favorited 2. */
            baseRated: extGame(0),
            baseFinished: extGame(1),
            baseFavorite: extGame(2),
            notBasePlanned: extGame(3),
            notBaseLowRating: extGame(4),
            inLibraryDropped: extGame(5),
            /** Bases of the user with no planned games. */
            onlyFinished: extGame(10),
            onlyRated4: extGame(11),
            onlyRated5: extGame(12),
            /** Eligible externals. */
            main: extGame(20),
            remake: extGame(21),
            remaster: extGame(22),
            expanded: extGame(23),
            /** One exclusion each. */
            future: extGame(25),
            undated: extGame(26),
            dlc: extGame(27),
            standalone: extGame(28),
            mature: extGame(29),
            fewRatings: extGame(30),
            /** Similar to a base that is neither rated 4+ nor finished nor a favorite. */
            notLikedPlanned: extGame(31),
            notLikedLowRating: extGame(32),
            onlyFinishedCandidate: extGame(40),
            onlyRatedCandidate: extGame(41),
            ineligible: extGame(45),
            duelLibrary: Array.from({ length: 6 }, (_, index) =>
                extGame(50 + index),
            ),
            duelExternal: Array.from({ length: 4 }, (_, index) =>
                extGame(56 + index),
            ),
        };
        const EXTERNAL_IDS = [EXT.main, EXT.remake, EXT.remaster, EXT.expanded];

        async function cleanupExternalRows(): Promise<void> {
            const placeholders = EXT_USER_IDS.map(() => "?").join(", ");
            await source.query(
                `DELETE FROM picker_snooze WHERE userId IN (${placeholders})`,
                EXT_USER_IDS,
            );
            await source.query(
                `DELETE FROM review WHERE profileUserId IN (${placeholders})`,
                EXT_USER_IDS,
            );
            await source.query(
                `DELETE FROM collection_entry_collections_collection WHERE collectionEntryId IN (SELECT id FROM collection_entry WHERE libraryUserId IN (${placeholders})) OR collectionId IN (SELECT id FROM collection WHERE libraryUserId IN (${placeholders}))`,
                [...EXT_USER_IDS, ...EXT_USER_IDS],
            );
            await source.query(
                `DELETE FROM collection_entry_owned_platforms_game_platform WHERE collectionEntryId IN (SELECT id FROM collection_entry WHERE libraryUserId IN (${placeholders}))`,
                EXT_USER_IDS,
            );
            await source.query(
                `DELETE FROM collection_entry WHERE libraryUserId IN (${placeholders})`,
                EXT_USER_IDS,
            );
            await source.query(
                `DELETE FROM collection WHERE libraryUserId IN (${placeholders})`,
                EXT_USER_IDS,
            );
            await source.query(
                `DELETE FROM library WHERE userId IN (${placeholders})`,
                EXT_USER_IDS,
            );
            await source.query(
                `DELETE FROM profile WHERE userId IN (${placeholders})`,
                EXT_USER_IDS,
            );
            // Either side: a crashed run may have written the pair from a base
            // that no longer exists.
            await source.query(
                "DELETE FROM game_similar_games_game WHERE gameId_1 BETWEEN ? AND ? OR gameId_2 BETWEEN ? AND ?",
                [EXT_GAME_BASE, EXT_GAME_MAX, EXT_GAME_BASE, EXT_GAME_MAX],
            );
            await source.query(
                "DELETE FROM game_genres_game_genre WHERE gameId BETWEEN ? AND ?",
                [EXT_GAME_BASE, EXT_GAME_MAX],
            );
            await source.query(
                "DELETE FROM game_themes_game_theme WHERE gameId BETWEEN ? AND ?",
                [EXT_GAME_BASE, EXT_GAME_MAX],
            );
            await source.query(
                "DELETE FROM game_time_to_beat WHERE gameId BETWEEN ? AND ?",
                [EXT_GAME_BASE, EXT_GAME_MAX],
            );
            await source.query(
                "DELETE FROM game_platform_games_game WHERE gameId BETWEEN ? AND ?",
                [EXT_GAME_BASE, EXT_GAME_MAX],
            );
            await source.query("DELETE FROM game WHERE id BETWEEN ? AND ?", [
                EXT_GAME_BASE,
                EXT_GAME_MAX,
            ]);
            await source.query(
                `DELETE FROM game_platform WHERE id IN (${EXT_PLATFORM_IDS.map(() => "?").join(", ")})`,
                EXT_PLATFORM_IDS,
            );
        }

        function withRandom<T>(
            value: number,
            run: () => Promise<T>,
        ): Promise<T> {
            const spy = jest.spyOn(Math, "random").mockReturnValue(value);
            return run().finally(() => spy.mockRestore());
        }

        beforeAll(async () => {
            await cleanupExternalRows();

            await insertRows(
                "profile",
                ["userId", "username", "libraryVisibility"],
                EXT_USER_IDS.map((userId) => [
                    userId,
                    `picker-ext-${randomUUID().slice(0, 8)}`,
                    LibraryVisibility.Public,
                ]),
            );
            await source.query(
                `INSERT INTO \`library\` (\`userId\`) VALUES ${EXT_USER_IDS.map(() => "(?)").join(", ")}`,
                EXT_USER_IDS,
            );
            await insertRows(
                "game_platform",
                ["id", "name", "abbreviation"],
                [
                    [EXT_PC, "External PC", "EXPC"],
                    [EXT_PS5, "External PS5", "EXPS"],
                ],
            );
            await source.query(
                "INSERT IGNORE INTO `game_genre` (`id`, `name`, `slug`) VALUES (?, 'Puzzle', 'puzzle')",
                [RELAX_GENRE_ID],
            );
            await source.query(
                "INSERT IGNORE INTO `game_theme` (`id`, `name`, `slug`) VALUES (?, 'Mature', 'mature')",
                [MATURE_THEME_ID],
            );
            await insertRows(
                "game",
                ["id", "name", "slug"],
                Array.from(
                    { length: EXT_GAME_MAX - EXT_GAME_BASE + 1 },
                    (_, index) => [
                        extGame(index),
                        extGameName(index),
                        `picker-external-game-${index}`,
                    ],
                ),
            );

            // Released and rated enough by default; each exclusion below breaks
            // exactly one criterion.
            const releasedIds = [
                EXT.main,
                EXT.remake,
                EXT.remaster,
                EXT.expanded,
                EXT.dlc,
                EXT.standalone,
                EXT.mature,
                EXT.fewRatings,
                EXT.notLikedPlanned,
                EXT.notLikedLowRating,
                EXT.onlyFinishedCandidate,
                EXT.onlyRatedCandidate,
                EXT.ineligible,
                ...EXT.duelExternal,
            ];
            await source.query(
                `UPDATE game SET firstReleaseDate = ?, totalRating = 90, totalRatingCount = 100, aggregatedRatingCount = 100 WHERE id IN (${releasedIds.map(() => "?").join(", ")})`,
                [daysAgo(400), ...releasedIds],
            );
            const setCategory = (category: EGameCategory, ids: number[]) =>
                source.query(
                    `UPDATE game SET category = ? WHERE id IN (${ids.map(() => "?").join(", ")})`,
                    [category, ...ids],
                );
            await setCategory(EGameCategory.Remake, [EXT.remake]);
            await setCategory(EGameCategory.Remaster, [EXT.remaster]);
            await setCategory(EGameCategory.ExpandedGame, [EXT.expanded]);
            await setCategory(EGameCategory.DlcAddon, [
                EXT.dlc,
                EXT.ineligible,
            ]);
            await setCategory(EGameCategory.StandaloneExpansion, [
                EXT.standalone,
            ]);
            await source.query(
                "UPDATE game SET firstReleaseDate = ? WHERE id = ?",
                [daysAgo(-3_650), EXT.future],
            );
            await source.query(
                "UPDATE game SET totalRatingCount = 100, aggregatedRatingCount = 100 WHERE id = ?",
                [EXT.undated],
            );
            await source.query(
                "UPDATE game SET totalRatingCount = NULL, aggregatedRatingCount = 30 WHERE id = ?",
                [EXT.expanded],
            );
            await source.query(
                "UPDATE game SET totalRatingCount = 9, aggregatedRatingCount = 9 WHERE id = ?",
                [EXT.fewRatings],
            );
            await insertRows(
                "game_themes_game_theme",
                ["gameId", "gameThemeId"],
                [[EXT.mature, MATURE_THEME_ID]],
            );
            await insertRows(
                "game_genres_game_genre",
                ["gameId", "gameGenreId"],
                [[EXT.remake, RELAX_GENRE_ID]],
            );
            await insertRows(
                "game_time_to_beat",
                ["gameId", "hastilySeconds", "fetchedAt"],
                [
                    [EXT.main, 5 * 3_600, daysAgo(1)],
                    [EXT.remake, 40 * 3_600, daysAgo(1)],
                    [EXT.remaster, 20 * 3_600, daysAgo(1)],
                ],
            );
            await insertRows(
                "game_similar_games_game",
                ["gameId_1", "gameId_2"],
                [
                    [EXT.baseRated, EXT.main],
                    [EXT.baseRated, EXT.expanded],
                    [EXT.baseRated, EXT.future],
                    [EXT.baseRated, EXT.undated],
                    [EXT.baseRated, EXT.dlc],
                    [EXT.baseRated, EXT.standalone],
                    [EXT.baseRated, EXT.mature],
                    [EXT.baseRated, EXT.fewRatings],
                    [EXT.baseRated, EXT.inLibraryDropped],
                    [EXT.baseFinished, EXT.remake],
                    [EXT.baseFinished, EXT.expanded],
                    [EXT.baseFavorite, EXT.remaster],
                    [EXT.notBasePlanned, EXT.notLikedPlanned],
                    [EXT.notBaseLowRating, EXT.notLikedLowRating],
                    [EXT.onlyFinished, EXT.onlyFinishedCandidate],
                    [EXT.onlyRated4, EXT.onlyRatedCandidate],
                    [EXT.onlyRated5, EXT.onlyRatedCandidate],
                    ...EXT.duelExternal.map((gameId) => [
                        EXT.duelLibrary[0],
                        gameId,
                    ]),
                ],
            );

            const entries: Array<{
                gameId: number;
                userId: string;
                status: CollectionEntryStatus;
                plannedAt: string | null;
                favorite?: boolean;
                platforms: number[];
            }> = [
                {
                    gameId: EXT.baseRated,
                    userId: EXT_USER,
                    status: CollectionEntryStatus.PLANNED,
                    plannedAt: daysAgo(50),
                    platforms: [EXT_PC],
                },
                {
                    gameId: EXT.baseFinished,
                    userId: EXT_USER,
                    status: CollectionEntryStatus.FINISHED,
                    plannedAt: null,
                    platforms: [EXT_PC],
                },
                {
                    gameId: EXT.baseFavorite,
                    userId: EXT_USER,
                    status: CollectionEntryStatus.DROPPED,
                    plannedAt: null,
                    favorite: true,
                    platforms: [EXT_PC],
                },
                {
                    gameId: EXT.notBasePlanned,
                    userId: EXT_USER,
                    status: CollectionEntryStatus.PLANNED,
                    plannedAt: daysAgo(40),
                    platforms: [EXT_PS5],
                },
                {
                    gameId: EXT.notBaseLowRating,
                    userId: EXT_USER,
                    status: CollectionEntryStatus.PLAYING,
                    plannedAt: null,
                    platforms: [EXT_PC],
                },
                {
                    gameId: EXT.inLibraryDropped,
                    userId: EXT_USER,
                    status: CollectionEntryStatus.DROPPED,
                    plannedAt: null,
                    platforms: [EXT_PC],
                },
                {
                    gameId: EXT.onlyFinished,
                    userId: ONLY_USER,
                    status: CollectionEntryStatus.FINISHED,
                    plannedAt: null,
                    platforms: [EXT_PC],
                },
                {
                    gameId: EXT.onlyRated4,
                    userId: ONLY_USER,
                    status: CollectionEntryStatus.FINISHED,
                    plannedAt: null,
                    platforms: [EXT_PC],
                },
                {
                    gameId: EXT.onlyRated5,
                    userId: ONLY_USER,
                    status: CollectionEntryStatus.FINISHED,
                    plannedAt: null,
                    platforms: [EXT_PC],
                },
                ...EXT.duelLibrary.map((gameId, index) => ({
                    gameId,
                    userId: DUEL_USER,
                    status: CollectionEntryStatus.PLANNED,
                    plannedAt: daysAgo(10 + index),
                    platforms: [EXT_PC],
                })),
            ];
            const ids = entries.map(() => randomUUID());
            const entryId = (userId: string, gameId: number) =>
                ids[
                    entries.findIndex(
                        (entry) =>
                            entry.userId === userId && entry.gameId === gameId,
                    )
                ];
            await insertRows(
                "collection_entry",
                [
                    "id",
                    "libraryUserId",
                    "gameId",
                    "visibility",
                    "status",
                    "isFavorite",
                    "createdAt",
                    "plannedAt",
                ],
                entries.map((entry, index) => [
                    ids[index],
                    entry.userId,
                    entry.gameId,
                    LibraryVisibility.Private,
                    entry.status,
                    entry.favorite ?? false,
                    daysAgo(100),
                    entry.plannedAt,
                ]),
            );
            await insertRows(
                "collection_entry_owned_platforms_game_platform",
                ["collectionEntryId", "gamePlatformId"],
                entries.flatMap((entry, index) =>
                    entry.platforms.map((platformId) => [
                        ids[index],
                        platformId,
                    ]),
                ),
            );
            await source.query(
                "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`) VALUES (?, ?, ?, 1)",
                [extCollectionId, EXT_USER, "External Filter Collection"],
            );
            await insertRows(
                "collection_entry_collections_collection",
                ["collectionEntryId", "collectionId", "order"],
                [[entryId(EXT_USER, EXT.baseRated), extCollectionId, 1]],
            );
            await insertRows(
                "review",
                [
                    "id",
                    "rating",
                    "gameId",
                    "profileUserId",
                    "collectionEntryId",
                ],
                [
                    [
                        randomUUID(),
                        4.5,
                        EXT.baseRated,
                        EXT_USER,
                        entryId(EXT_USER, EXT.baseRated),
                    ],
                    [
                        randomUUID(),
                        3.5,
                        EXT.notBaseLowRating,
                        EXT_USER,
                        entryId(EXT_USER, EXT.notBaseLowRating),
                    ],
                    [
                        randomUUID(),
                        4,
                        EXT.onlyRated4,
                        ONLY_USER,
                        entryId(ONLY_USER, EXT.onlyRated4),
                    ],
                    [
                        randomUUID(),
                        5,
                        EXT.onlyRated5,
                        ONLY_USER,
                        entryId(ONLY_USER, EXT.onlyRated5),
                    ],
                    [
                        randomUUID(),
                        4.5,
                        EXT.duelLibrary[0],
                        DUEL_USER,
                        entryId(DUEL_USER, EXT.duelLibrary[0]),
                    ],
                ],
            );
            await insertRows(
                "game_platform_games_game",
                ["gamePlatformId", "gameId"],
                [
                    [EXT_PC, EXT.main],
                    [EXT_PC, EXT.remake],
                    [EXT_PS5, EXT.remake],
                    [EXT_PS5, EXT.remaster],
                    [EXT_PS5, EXT.onlyFinishedCandidate],
                    [EXT_PC, EXT.onlyRatedCandidate],
                    [EXT_PS5, EXT.onlyRatedCandidate],
                    ...EXT.duelExternal.map((gameId) => [EXT_PC, gameId]),
                ],
            );
        }, 240_000);

        afterAll(async () => {
            if (source?.isInitialized) await cleanupExternalRows();
        }, 120_000);

        it("ignores the external pool unless includeExternal is set", async () => {
            expect(await service.count(EXT_USER, {})).toEqual({ count: 2 });
            expect(
                await service.count(EXT_USER, { includeExternal: false }),
            ).toEqual({ count: 2 });

            const drawn = await service.draw(EXT_USER, {});
            expect(drawn.count).toBe(2);
            expect([EXT.baseRated, EXT.notBasePlanned]).toContain(
                drawn.suggestion?.gameId,
            );
            expect(drawn.suggestion?.plannedAt).not.toBeNull();

            const duel = await service.duel(EXT_USER, {});
            expect(duel.items.map((item) => item.gameId).sort()).toEqual(
                [EXT.baseRated, EXT.notBasePlanned].sort(),
            );
            for (const item of duel.items) {
                expect(item.plannedAt).not.toBeNull();
            }
        });

        it("takes similar games of rated, finished and favorite games only", async () => {
            // 2 planned + main (rated 4.5 base), remake (finished base) and
            // remaster (favorite base).
            expect(
                await service.count(EXT_USER, { includeExternal: true }),
            ).toEqual({ count: 6 });
            for (const gameId of [EXT.main, EXT.remake, EXT.remaster]) {
                expect(
                    (await service.suggestion(EXT_USER, gameId)).plannedAt,
                ).toBeNull();
            }

            // A planned, unrated game and a 3.5 rating on a non-finished,
            // non-favorite game bring nothing.
            await expect(
                service.suggestion(EXT_USER, EXT.notLikedPlanned),
            ).rejects.toThrow("Game not found in the library.");
            await expect(
                service.suggestion(EXT_USER, EXT.notLikedLowRating),
            ).rejects.toThrow(NotFoundException);
        });

        it("keeps only released, rated-enough candidates of a kept category", async () => {
            // Main, remake and remaster are eligible; expanded only reaches the
            // threshold through aggregatedRatingCount, is similar to two bases
            // and still counts once. The dropped library game is excluded even
            // though no external filter would otherwise remove it.
            expect(
                await service.count(EXT_USER, { includeExternal: true }),
            ).toEqual({ count: 6 });
            const expanded = await service.suggestion(EXT_USER, EXT.expanded);
            expect(expanded.plannedAt).toBeNull();
            expect(expanded.reasons).toEqual([
                {
                    type: PickerReasonType.SIMILAR,
                    similarGameId: EXT.baseRated,
                    similarGameName: extGameName(0),
                    rating: 4.5,
                },
            ]);

            for (const gameId of [
                EXT.future,
                EXT.undated,
                EXT.dlc,
                EXT.standalone,
                EXT.mature,
                EXT.fewRatings,
            ]) {
                await expect(
                    service.suggestion(EXT_USER, gameId),
                ).rejects.toThrow(NotFoundException);
            }
        });

        it("applies platform, playtime, mood and exclusion filters to externals", async () => {
            // g0 is owned on PC and g3 on PS5; remake released for both, main
            // for PC and remaster for PS5 only.
            expect(
                await service.count(EXT_USER, {
                    includeExternal: true,
                    platformIds: [EXT_PC],
                }),
            ).toEqual({ count: 3 });
            expect(
                await service.count(EXT_USER, {
                    includeExternal: true,
                    platformIds: [EXT_PS5],
                }),
            ).toEqual({ count: 3 });
            expect(
                await service.count(EXT_USER, {
                    includeExternal: true,
                    playtime: PickerPlaytime.MEDIUM,
                }),
            ).toEqual({ count: 1 });
            expect(
                await service.count(EXT_USER, {
                    includeExternal: true,
                    mood: PickerMood.RELAX,
                }),
            ).toEqual({ count: 1 });
            expect(
                await service.count(EXT_USER, {
                    includeExternal: true,
                    excludeGameIds: [EXT.main],
                }),
            ).toEqual({ count: 5 });
        });

        it("ignores includeExternal when a collection restricts the draw", async () => {
            expect(
                await service.count(EXT_USER, {
                    collectionId: extCollectionId,
                    includeExternal: true,
                }),
            ).toEqual({ count: 1 });
            const drawn = await service.draw(EXT_USER, {
                collectionId: extCollectionId,
                includeExternal: true,
            });
            expect(drawn.count).toBe(1);
            expect(drawn.suggestion?.gameId).toBe(EXT.baseRated);
            expect(drawn.suggestion?.plannedAt).not.toBeNull();
        });

        it("draws an external game alone, with its released platforms and best base", async () => {
            expect(await service.count(ONLY_USER, {})).toEqual({ count: 0 });
            expect(
                await service.count(ONLY_USER, { includeExternal: true }),
            ).toEqual({ count: 2 });

            // A base that was only finished explains the game without a rating.
            const finishedOnly = await withRandom(0, () =>
                service.draw(ONLY_USER, { includeExternal: true }),
            );
            expect(finishedOnly.count).toBe(2);
            expect(finishedOnly.suggestion).toEqual({
                gameId: EXT.onlyFinishedCandidate,
                plannedAt: null,
                ttbMainSeconds: null,
                platformAbbreviations: ["EXPS"],
                reasons: [
                    {
                        type: PickerReasonType.SIMILAR,
                        similarGameId: EXT.onlyFinished,
                        similarGameName: extGameName(10),
                    },
                ],
            });

            // Two rated bases: the best rating wins.
            const rated = await withRandom(0.999, () =>
                service.draw(ONLY_USER, { includeExternal: true }),
            );
            expect(rated.suggestion).toEqual({
                gameId: EXT.onlyRatedCandidate,
                plannedAt: null,
                ttbMainSeconds: null,
                platformAbbreviations: ["EXPC", "EXPS"],
                reasons: [
                    {
                        type: PickerReasonType.SIMILAR,
                        similarGameId: EXT.onlyRated5,
                        similarGameName: extGameName(12),
                        rating: 5,
                    },
                ],
            });
        });

        it("draws 50/50 from both pools and counts them together", async () => {
            const library = await withRandom(0.1, () =>
                service.draw(EXT_USER, { includeExternal: true }),
            );
            expect(library.count).toBe(6);
            expect([EXT.baseRated, EXT.notBasePlanned]).toContain(
                library.suggestion?.gameId,
            );
            expect(library.suggestion?.plannedAt).not.toBeNull();

            const external = await withRandom(0.9, () =>
                service.draw(EXT_USER, { includeExternal: true }),
            );
            expect(external.count).toBe(6);
            expect(EXTERNAL_IDS).toContain(external.suggestion?.gameId);
            expect(external.suggestion?.plannedAt).toBeNull();
        });

        it("splits the duel between the pools and fills a short one from the other", async () => {
            const duel = await service.duel(DUEL_USER, {
                includeExternal: true,
            });
            const gameIds = duel.items.map((item) => item.gameId);
            expect(gameIds).toHaveLength(8);
            expect(new Set(gameIds).size).toBe(8);
            const external = duel.items
                .filter((item) => item.plannedAt === null)
                .map((item) => item.gameId);
            const library = duel.items
                .filter((item) => item.plannedAt !== null)
                .map((item) => item.gameId);
            expect(external).toHaveLength(4);
            expect(library).toHaveLength(4);
            for (const gameId of external) {
                expect(EXT.duelExternal).toContain(gameId);
            }
            for (const gameId of library) {
                expect(EXT.duelLibrary).toContain(gameId);
            }

            // Only two externals left: the library fills the two free slots.
            const filled = await service.duel(DUEL_USER, {
                includeExternal: true,
                excludeGameIds: EXT.duelExternal.slice(0, 2),
            });
            expect(
                filled.items.filter((item) => item.plannedAt === null),
            ).toHaveLength(2);
            expect(
                filled.items.filter((item) => item.plannedAt !== null),
            ).toHaveLength(6);
        });

        it("hides a snoozed external game but still details it", async () => {
            await service.snooze(EXT_USER, EXT.main);
            try {
                expect(
                    await service.count(EXT_USER, { includeExternal: true }),
                ).toEqual({ count: 5 });
                const drawn = await withRandom(0.9, () =>
                    service.draw(EXT_USER, { includeExternal: true }),
                );
                expect(drawn.count).toBe(5);
                expect(drawn.suggestion?.gameId).not.toBe(EXT.main);
                expect(drawn.suggestion?.plannedAt).toBeNull();

                const suggestion = await service.suggestion(EXT_USER, EXT.main);
                expect(suggestion).toMatchObject({
                    gameId: EXT.main,
                    plannedAt: null,
                });
                expect(suggestion.reasons).toContainEqual({
                    type: PickerReasonType.SIMILAR,
                    similarGameId: EXT.baseRated,
                    similarGameName: extGameName(0),
                    rating: 4.5,
                });

                // Outside the library and outside the pool.
                await expect(
                    service.suggestion(EXT_USER, EXT.ineligible),
                ).rejects.toThrow(NotFoundException);
            } finally {
                await source.query(
                    "DELETE FROM picker_snooze WHERE userId = ?",
                    [EXT_USER],
                );
            }
        });

        it("never returns an external game from the daily picks", async () => {
            const daily = await service.daily(
                DUEL_USER,
                new Date("2026-06-01T12:00:00.000Z"),
            );
            expect(daily.plannedCount).toBe(6);
            expect(daily.items).toHaveLength(3);
            for (const item of daily.items) {
                expect(EXT.duelLibrary).toContain(item.gameId);
            }
        });
    });
});
