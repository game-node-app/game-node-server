import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import {
    addTransactionalDataSource,
    deleteDataSourceByName,
    initializeTransactionalContext,
    StorageDriver,
} from "typeorm-transactional";
import { createAwardsTestDatabase } from "../../test/awards/awards-test-database";
import { achievementFixtures } from "../../test/achievements/achievement-fixtures";
import { AchievementsProgressService } from "../achievements/achievements-progress.service";
import { AchievementTier } from "../achievements/entities/achievement-tier.entity";
import { ObtainedAchievement } from "../achievements/entities/obtained-achievement.entity";
import { ActivityType } from "../activities/activities-queue/activities-queue.constants";
import { CollectionsEntriesBulkService } from "../collections/collections-entries/bulk/collections-entries-bulk.service";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { CollectionEntryStatusHistory } from "../collections/collections-entries/entities/collection-entry-status-history.entity";
import { CollectionEntryToCollection } from "../collections/collections-entries/entities/collection-entry-to-collection.entity";
import { CollectionEntryStatus } from "../collections/collections-entries/collections-entries.constants";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
import { Collection } from "../collections/entities/collection.entity";
import { CollectionsService } from "../collections/collections.service";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { UserGameCover } from "../game/game-cover/entities/user-game-cover.entity";
import { LevelService } from "../level/level.service";
import { UserLevel } from "../level/entities/user-level.entity";
import { LibraryAccessService } from "../libraries/library-access.service";
import { LibraryVisibility } from "../libraries/library-visibility.constants";
import { NotificationOutbox } from "../notifications/entity/notification-outbox.entity";
import { Profile } from "../profile/entities/profile.entity";
import { OnboardingService } from "./onboarding.service";
import { UserOnboarding } from "./entities/user-onboarding.entity";
import {
    OnboardingFocusMode,
    OnboardingStatus,
    OnboardingStep,
} from "./onboarding.constants";

const DATABASE = "onboarding_service_test";
const MILESTONE_ID = "first-shelf";
const LEVEL_ONE_TIER = 1;

/** Long enough for the other call to reach the row it has to wait for. */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("OnboardingService (integration)", () => {
    let ds: DataSource;
    let cleanup: () => Promise<void>;
    let f: ReturnType<typeof achievementFixtures>;
    let onboarding: OnboardingService;
    let entries: CollectionsEntriesService;
    let levelService: LevelService;
    const activities = { register: jest.fn() };
    const achievementsQueue = { addTrackingJob: jest.fn() };
    const guildQueue = { enqueueEvaluation: jest.fn() };
    let captureEnabled = false;
    let captured: string[] = [];

    const tierCount = () =>
        ds
            .getRepository(AchievementTier)
            .findOneByOrFail({
                definitionId: MILESTONE_ID,
                level: LEVEL_ONE_TIER,
            })
            .then((tier) => tier.obtainedCount);
    const tiersOf = (userId: string) =>
        ds
            .getRepository(ObtainedAchievement)
            .find({
                where: { profileUserId: userId },
                order: { tier: "ASC" },
            })
            .then((rows) => rows.map((row) => row.tier));
    const intentsOf = (userId: string) =>
        ds.getRepository(NotificationOutbox).find({
            where: {
                recipientUserId: userId,
                eventType: "achievement.unlocked",
            },
        });
    const rowsOf = (userId: string) =>
        ds.getRepository(UserOnboarding).findBy({ profileUserId: userId });
    const entryOf = (userId: string, gameId: number) =>
        ds
            .query(
                "SELECT id, status, isFavorite, visibility, startedAt, finishedAt, droppedAt, plannedAt FROM collection_entry WHERE libraryUserId = ? AND gameId = ?",
                [userId, gameId],
            )
            .then((rows) => rows[0]);
    const platformsOf = (entryId: string) =>
        ds
            .query(
                "SELECT gamePlatformId FROM collection_entry_owned_platforms_game_platform WHERE collectionEntryId = ? ORDER BY gamePlatformId",
                [entryId],
            )
            .then((rows) =>
                rows.map((row: { gamePlatformId: number }) =>
                    Number(row.gamePlatformId),
                ),
            );
    const collectionIdsOf = (entryId: string) =>
        ds
            .query(
                "SELECT collectionId FROM collection_entry_collections_collection WHERE collectionEntryId = ?",
                [entryId],
            )
            .then((rows) =>
                rows.map((row: { collectionId: string }) => row.collectionId),
            );
    const historyOf = (userId: string, gameId: number) =>
        ds.getRepository(CollectionEntryStatusHistory).find({
            where: { libraryUserId: userId, gameId },
            order: { id: "ASC" },
        });

    async function giveLibrary(userId: string, count: number) {
        for (let index = 0; index < count; index += 1) {
            await f.entry(userId, await f.game());
        }
    }

    async function insertEntry(
        userId: string,
        gameId: number,
        extra: {
            status?: CollectionEntryStatus;
            collectionId?: string;
            startedAt?: Date | null;
            finishedAt?: Date | null;
            isFavorite?: boolean;
        } = {},
    ) {
        const id = randomUUID();
        await ds.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status, visibility, isFavorite, startedAt, finishedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [
                id,
                gameId,
                userId,
                extra.status ?? CollectionEntryStatus.PLANNED,
                LibraryVisibility.Public,
                extra.isFavorite ?? false,
                extra.startedAt ?? null,
                extra.finishedAt ?? null,
            ],
        );
        if (extra.collectionId) {
            await ds.query(
                "INSERT INTO collection_entry_collections_collection (collectionEntryId, collectionId, `order`) VALUES (?, ?, 0)",
                [id, extra.collectionId],
            );
        }
        return id;
    }

    async function giveEntryPlatforms(entryId: string, platformIds: number[]) {
        await ds.query(
            `INSERT INTO collection_entry_owned_platforms_game_platform (collectionEntryId, gamePlatformId) VALUES ${platformIds
                .map(() => "(?, ?)")
                .join(", ")}`,
            platformIds.flatMap((platformId) => [entryId, platformId]),
        );
    }

    async function givePlatforms(gameId: number, platformIds: number[]) {
        await ds.query(
            `INSERT INTO game_platform_games_game (gameId, gamePlatformId) VALUES ${platformIds
                .map(() => "(?, ?)")
                .join(", ")}`,
            platformIds.flatMap((platformId) => [gameId, platformId]),
        );
    }

    async function statementsFor<T>(run: () => Promise<T>) {
        captured = [];
        captureEnabled = true;
        try {
            return [await run(), captured.length] as const;
        } finally {
            captureEnabled = false;
        }
    }

    beforeAll(async () => {
        initializeTransactionalContext({
            storageDriver: StorageDriver.ASYNC_LOCAL_STORAGE,
        });
        const disposable = await createAwardsTestDatabase(DATABASE);
        cleanup = disposable.destroy;
        ds = disposable.source;
        addTransactionalDataSource(ds);
        f = achievementFixtures(ds);

        // The schema comes from synchronize, so the migration's seed is inserted here.
        await ds.query(
            "INSERT INTO achievement_definition (id, name, description, category, metric, criteria, icon, isHidden, status, publishedAt, createdAt, updatedAt) VALUES (?, 'First Shelf', 'Fixture', 0, 'manual', '{}', ?, 0, 'published', CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6))",
            [MILESTONE_ID, JSON.stringify({ kind: "glyph", name: "book" })],
        );
        await ds.query(
            "INSERT INTO achievement_tier (definitionId, level, threshold, expReward) VALUES (?, ?, 1, 150)",
            [MILESTONE_ID, LEVEL_ONE_TIER],
        );
        await ds.query(
            "INSERT INTO game_platform (id, name, abbreviation) VALUES (6, 'PC', 'PC'), (7, 'PlayStation 5', 'PS5')",
        );

        levelService = new LevelService(ds.getRepository(UserLevel));
        const achievementsProgress = new AchievementsProgressService(
            ds,
            levelService,
            activities as any,
        );
        const libraryAccess = new LibraryAccessService(
            ds.getRepository(Profile),
            ds.getRepository(UserFollow),
            ds.getRepository(CollectionEntry),
        );
        const collections = new CollectionsService(
            ds.getRepository(Collection),
            { isSupporter: jest.fn(async () => false) } as any,
            undefined,
            libraryAccess,
            { enqueue: jest.fn() } as any,
        );
        entries = new CollectionsEntriesService(
            ds.getRepository(CollectionEntry),
            ds.getRepository(CollectionEntryToCollection),
            { register: jest.fn() } as any,
            { addTrackingJob: jest.fn() } as any,
            // Only the onboarding grant is under test.
            { registerLevelExpIncreaseActivity: jest.fn() } as any,
            collections,
            { findOneByIdOrFail: jest.fn() } as any,
            ds.getRepository(UserGameCover),
            undefined,
            libraryAccess,
            { enqueueEvaluation: jest.fn() } as any,
        );
        const bulk = new CollectionsEntriesBulkService(
            ds.getRepository(CollectionEntry),
            entries,
            collections,
            libraryAccess,
            achievementsQueue as any,
            levelService,
            activities as any,
            undefined,
            guildQueue as any,
        );
        onboarding = new OnboardingService(
            ds.getRepository(UserOnboarding),
            ds.getRepository(Game),
            entries,
            bulk,
            { findAllActiveByUserId: jest.fn(async () => []) } as any,
            achievementsProgress,
            levelService,
        );

        // Counts the statements a call issues; real writes still run.
        ds.setOptions({
            logger: {
                logQuery(query: string) {
                    if (captureEnabled) captured.push(query);
                },
            } as any,
        });
    }, 120000);

    beforeEach(() => {
        activities.register.mockReset();
        achievementsQueue.addTrackingJob.mockReset();
        guildQueue.enqueueEvaluation.mockReset();
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        deleteDataSourceByName("default");
        await cleanup?.();
    });

    it("never reopens a completion committed before a PATCH", async () => {
        const userId = await f.user();
        await onboarding.update(userId, {
            status: OnboardingStatus.IN_PROGRESS,
            step: OnboardingStep.GAMES,
        });

        // A completion is committed while the PATCH is already running.
        const runner = ds.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        await runner.query(
            "UPDATE user_onboarding SET status = 'completed', step = 'done', completedAt = NOW(6) WHERE profileUserId = ?",
            [userId],
        );
        const pending = onboarding.update(userId, {
            status: OnboardingStatus.IN_PROGRESS,
            step: OnboardingStep.GAMES,
            focusModes: [OnboardingFocusMode.BACKLOG],
        });
        await wait(150);
        await runner.commitTransaction();
        await runner.release();

        const state = await pending;
        expect(state.status).toBe(OnboardingStatus.COMPLETED);
        expect(state.step).toBe(OnboardingStep.DONE);
        expect(state.focusModes).toEqual([OnboardingFocusMode.BACKLOG]);
        expect(state.completedAt).not.toBeNull();
        expect(await rowsOf(userId)).toEqual([
            expect.objectContaining({
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                focusModes: [OnboardingFocusMode.BACKLOG],
            }),
        ]);
    });

    it("rolls the completion back when the grant fails, and a retry grants once", async () => {
        const userId = await f.user();
        await giveLibrary(userId, 5);
        const countBefore = await tierCount();
        const increaseExp = jest
            .spyOn(levelService, "increaseExp")
            .mockRejectedValueOnce(new Error("exp unavailable"));

        await expect(onboarding.complete(userId, {})).rejects.toThrow(
            "exp unavailable",
        );

        // The completion write and the grant share one transaction.
        expect(await rowsOf(userId)).toEqual([]);
        expect(await tiersOf(userId)).toEqual([]);
        expect(await tierCount()).toBe(countBefore);
        expect(await intentsOf(userId)).toEqual([]);
        expect(activities.register).not.toHaveBeenCalled();

        increaseExp.mockRestore();
        const result = await onboarding.complete(userId, {});

        expect(result.milestone).toEqual(
            expect.objectContaining({ unlocked: true, justUnlocked: true }),
        );
        expect(await rowsOf(userId)).toHaveLength(1);
        expect(await tiersOf(userId)).toEqual([LEVEL_ONE_TIER]);
        expect(await tierCount()).toBe(countBefore + 1);
        expect(await intentsOf(userId)).toHaveLength(1);
        expect(activities.register).toHaveBeenCalledTimes(1);
    });

    it("grants once when two completions run concurrently", async () => {
        const userId = await f.user();
        await giveLibrary(userId, 5);
        const countBefore = await tierCount();

        const results = await Promise.all([
            onboarding.complete(userId, {}),
            onboarding.complete(userId, {}),
        ]);

        expect(await rowsOf(userId)).toHaveLength(1);
        expect(await tiersOf(userId)).toEqual([LEVEL_ONE_TIER]);
        expect(await tierCount()).toBe(countBefore + 1);
        expect(await intentsOf(userId)).toHaveLength(1);
        expect(activities.register).toHaveBeenCalledTimes(1);
        expect(
            results
                .map(({ milestone }) => milestone.justUnlocked)
                .filter(Boolean),
        ).toHaveLength(1);
        expect(results.every(({ milestone }) => milestone.unlocked)).toBe(true);
        // completedAt is the first completion's, read from the locked row. The column stores whole
        // seconds, so the two answers differ only by the truncated milliseconds.
        expect(
            await rowsOf(userId).then((rows) => rows[0].completedAt),
        ).toBeInstanceOf(Date);
        expect(
            Math.abs(
                Date.parse(results[0].state.completedAt!) -
                    Date.parse(results[1].state.completedAt!),
            ),
        ).toBeLessThan(1000);
    });

    it("does not deadlock when many calls reach an existing row at once", async () => {
        const userId = await f.user();
        await onboarding.update(userId, { step: OnboardingStep.GAMES });

        for (let round = 0; round < 10; round += 1) {
            const results = await Promise.allSettled([
                ...Array.from({ length: 4 }, () =>
                    onboarding.update(userId, { step: OnboardingStep.GAMES }),
                ),
                ...Array.from({ length: 4 }, () =>
                    onboarding.complete(userId, {}),
                ),
            ]);
            expect(
                results.filter(({ status }) => status === "rejected"),
            ).toEqual([]);
        }
        expect((await rowsOf(userId))[0].status).toBe(
            OnboardingStatus.COMPLETED,
        );
    });

    it("reports the milestone for a holder whose library is below the threshold", async () => {
        const userId = await f.user();
        await giveLibrary(userId, 2);
        await ds.query(
            "INSERT INTO obtained_achievement (achievementId, profileUserId, tier) VALUES (?, ?, ?)",
            [MILESTONE_ID, userId, LEVEL_ONE_TIER],
        );
        const countBefore = await tierCount();

        const result = await onboarding.complete(userId, {});

        expect(result.totalGames).toBe(2);
        expect(result.milestone).toEqual({
            achievementId: MILESTONE_ID,
            unlocked: true,
            justUnlocked: false,
            expReward: 150,
            requiredGames: 5,
        });
        expect(await tiersOf(userId)).toEqual([LEVEL_ONE_TIER]);
        expect(await tierCount()).toBe(countBefore);
        expect(await intentsOf(userId)).toEqual([]);
        expect(activities.register).not.toHaveBeenCalled();
    });

    it("keeps the platforms of an entry created between the read and the write", async () => {
        const userId = await f.user();
        const gameId = await f.game();
        await givePlatforms(gameId, [6, 7]);
        const entryId = randomUUID();

        // Another writer holds the library row and inserts the entry before releasing it.
        const runner = ds.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        await runner.query(
            "SELECT userId FROM library WHERE userId = ? FOR UPDATE",
            [userId],
        );
        const pending = onboarding.saveGames(userId, {
            picks: [
                {
                    gameId,
                    status: CollectionEntryStatus.FINISHED,
                    isFavorite: false,
                },
            ],
        });
        await wait(150);
        await runner.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status, visibility, isFavorite) VALUES (?, ?, ?, ?, ?, 0)",
            [
                entryId,
                gameId,
                userId,
                CollectionEntryStatus.PLAYING,
                LibraryVisibility.Public,
            ],
        );
        await runner.query(
            "INSERT INTO collection_entry_owned_platforms_game_platform (collectionEntryId, gamePlatformId) VALUES (?, 7)",
            [entryId],
        );
        await runner.commitTransaction();
        await runner.release();

        const result = await pending;

        expect(result.createdGameIds).toEqual([]);
        expect(result.savedCount).toBe(1);
        const entry = await entryOf(userId, gameId);
        expect(entry.id).toBe(entryId);
        expect(entry.status).toBe(CollectionEntryStatus.FINISHED);
        // The guessed PC platform never replaced the imported one.
        expect(await platformsOf(entryId)).toEqual([7]);
    });

    it("changes a collection's default status to the picked one and keeps the entry in it", async () => {
        const userId = await f.user();
        const gameId = await f.game();
        await givePlatforms(gameId, [6]);
        const collectionId = randomUUID();
        await ds.query(
            "INSERT INTO collection (id, libraryUserId, name, isPublic, defaultEntryStatus) VALUES (?, ?, 'Finished shelf', 1, ?)",
            [collectionId, userId, CollectionEntryStatus.FINISHED],
        );
        const finishedAt = new Date("2025-01-01T00:00:00Z");
        const entryId = await insertEntry(userId, gameId, {
            status: CollectionEntryStatus.FINISHED,
            collectionId,
            finishedAt,
        });

        const result = await onboarding.saveGames(userId, {
            picks: [
                {
                    gameId,
                    status: CollectionEntryStatus.PLAYING,
                    isFavorite: false,
                },
            ],
        });

        expect(result.savedCount).toBe(1);
        expect(result.createdGameIds).toEqual([]);
        const entry = await entryOf(userId, gameId);
        expect(entry.id).toBe(entryId);
        expect(entry.status).toBe(CollectionEntryStatus.PLAYING);
        // Going back to playing clears the finish date, like the old onboarding call.
        expect(entry.finishedAt).toBeNull();
        expect(await collectionIdsOf(entryId)).toEqual([collectionId]);
        const history = await historyOf(userId, gameId);
        expect(history).toHaveLength(1);
        expect(history[0]).toMatchObject({
            fromStatus: CollectionEntryStatus.FINISHED,
            toStatus: CollectionEntryStatus.PLAYING,
            source: "manual",
        });
    });

    it("saves 50 mixed picks and writes only what moved", async () => {
        const userId = await f.user();
        const startedStored = new Date("2020-01-01T00:00:00Z");
        const finishedStored = new Date("2021-01-01T00:00:00Z");
        const statuses = [
            CollectionEntryStatus.PLAYING,
            CollectionEntryStatus.FINISHED,
            CollectionEntryStatus.PLANNED,
            CollectionEntryStatus.DROPPED,
            CollectionEntryStatus.ONGOING,
        ];
        const moves = [
            {
                from: CollectionEntryStatus.FINISHED,
                to: CollectionEntryStatus.PLAYING,
                startedAt: startedStored,
                finishedAt: finishedStored,
            },
            {
                from: CollectionEntryStatus.PLAYING,
                to: CollectionEntryStatus.FINISHED,
                startedAt: startedStored,
                finishedAt: null,
            },
            {
                from: CollectionEntryStatus.PLANNED,
                to: CollectionEntryStatus.FINISHED,
                startedAt: null,
                finishedAt: null,
            },
            {
                from: CollectionEntryStatus.DROPPED,
                to: CollectionEntryStatus.PLAYING,
                startedAt: null,
                finishedAt: null,
            },
            {
                from: CollectionEntryStatus.ONGOING,
                to: CollectionEntryStatus.DROPPED,
                startedAt: startedStored,
                finishedAt: null,
            },
        ].flatMap((move) => [move, move]);

        const picks: Array<{
            gameId: number;
            status: CollectionEntryStatus;
            isFavorite: boolean;
        }> = [];
        const newGames: number[] = [];
        for (let index = 0; index < 10; index += 1) {
            const gameId = await f.game();
            await givePlatforms(gameId, [6, 7]);
            newGames.push(gameId);
            picks.push({
                gameId,
                status: statuses[index % statuses.length],
                isFavorite: index % 2 === 0,
            });
        }
        const moved: Array<{
            gameId: number;
            entryId: string;
            move: (typeof moves)[number];
        }> = [];
        for (const move of moves) {
            const gameId = await f.game();
            await givePlatforms(gameId, [6, 7]);
            const entryId = await insertEntry(userId, gameId, {
                status: move.from,
                startedAt: move.startedAt,
                finishedAt: move.finishedAt,
            });
            await giveEntryPlatforms(entryId, [7]);
            moved.push({ gameId, entryId, move });
            picks.push({ gameId, status: move.to, isFavorite: false });
        }
        const favoriteOnly: number[] = [];
        const unchanged: number[] = [];
        for (let index = 0; index < 10; index += 1) {
            const favoriteGame = await f.game();
            await givePlatforms(favoriteGame, [6]);
            await insertEntry(userId, favoriteGame, {
                status: CollectionEntryStatus.PLAYING,
                isFavorite: false,
            });
            favoriteOnly.push(favoriteGame);
            picks.push({
                gameId: favoriteGame,
                status: CollectionEntryStatus.PLAYING,
                isFavorite: true,
            });

            const unchangedGame = await f.game();
            await givePlatforms(unchangedGame, [6]);
            await insertEntry(userId, unchangedGame, {
                status: CollectionEntryStatus.PLAYING,
                isFavorite: true,
            });
            unchanged.push(unchangedGame);
            picks.push({
                gameId: unchangedGame,
                status: CollectionEntryStatus.PLAYING,
                isFavorite: true,
            });
        }
        const unknown = Array.from(
            { length: 10 },
            (_, index) => 2_000_000_000 + index,
        );
        for (const gameId of unknown)
            picks.push({
                gameId,
                status: CollectionEntryStatus.PLANNED,
                isFavorite: false,
            });

        expect(picks).toHaveLength(50);
        const result = await onboarding.saveGames(userId, { picks });

        expect(result.savedCount).toBe(30);
        expect([...result.createdGameIds].sort()).toEqual([...newGames].sort());
        expect(result.totalGames).toBe(40);

        // New entries: the guessed PC platform, public, the picked favourite and its dates.
        for (const [index, gameId] of newGames.entries()) {
            const entry = await entryOf(userId, gameId);
            const status = statuses[index % statuses.length];
            expect(entry.status).toBe(status);
            expect(Boolean(entry.isFavorite)).toBe(index % 2 === 0);
            expect(entry.visibility).toBe(LibraryVisibility.Public);
            expect(await platformsOf(entry.id)).toEqual([6]);
            expect(entry.startedAt != null).toBe(
                status === CollectionEntryStatus.PLAYING ||
                    status === CollectionEntryStatus.ONGOING,
            );
            expect(entry.finishedAt != null).toBe(
                status === CollectionEntryStatus.FINISHED,
            );
            expect(entry.droppedAt != null).toBe(
                status === CollectionEntryStatus.DROPPED,
            );
            expect(entry.plannedAt != null).toBe(
                status === CollectionEntryStatus.PLANNED,
            );
            const history = await historyOf(userId, gameId);
            expect(history).toHaveLength(1);
            expect(history[0]).toMatchObject({
                fromStatus: null,
                toStatus: status,
                source: "manual",
            });
        }

        // Moved entries: only the status and its dates, keeping a stored start and platform.
        for (const { gameId, entryId, move } of moved) {
            const entry = await entryOf(userId, gameId);
            expect(entry.status).toBe(move.to);
            expect(await platformsOf(entryId)).toEqual([7]);
            if (move.startedAt) expect(entry.startedAt != null).toBe(true);
            expect(entry.finishedAt != null).toBe(
                move.to === CollectionEntryStatus.FINISHED,
            );
            const history = await historyOf(userId, gameId);
            expect(history).toHaveLength(1);
            expect(history[0]).toMatchObject({
                fromStatus: move.from,
                toStatus: move.to,
                source: "manual",
            });
        }

        for (const gameId of favoriteOnly) {
            const entry = await entryOf(userId, gameId);
            expect(entry.status).toBe(CollectionEntryStatus.PLAYING);
            expect(Boolean(entry.isFavorite)).toBe(true);
            expect(await historyOf(userId, gameId)).toEqual([]);
        }
        for (const gameId of unchanged) {
            const entry = await entryOf(userId, gameId);
            expect(Boolean(entry.isFavorite)).toBe(true);
            expect(await historyOf(userId, gameId)).toEqual([]);
        }
        for (const gameId of unknown)
            expect(await entryOf(userId, gameId)).toBeUndefined();
    });

    it("enqueues the side effects once, with the summed exp and the collections of moved entries", async () => {
        const userId = await f.user();
        const increaseExp = jest
            .spyOn(levelService, "increaseExp")
            .mockImplementation(async () => undefined);
        const collectionId = randomUUID();
        await ds.query(
            "INSERT INTO collection (id, libraryUserId, name, isPublic) VALUES (?, ?, 'Moved shelf', 1)",
            [collectionId, userId],
        );
        const finishedGames = [await f.game(), await f.game()];
        const playingGame = await f.game();
        for (const gameId of [...finishedGames, playingGame])
            await givePlatforms(gameId, [6]);
        const movedGame = await f.game();
        await givePlatforms(movedGame, [6]);
        const movedEntryId = await insertEntry(userId, movedGame, {
            status: CollectionEntryStatus.PLANNED,
            collectionId,
        });

        const result = await onboarding.saveGames(userId, {
            picks: [
                ...finishedGames.map((gameId) => ({
                    gameId,
                    status: CollectionEntryStatus.FINISHED,
                    isFavorite: false,
                })),
                {
                    gameId: playingGame,
                    status: CollectionEntryStatus.PLAYING,
                    isFavorite: false,
                },
                {
                    gameId: movedGame,
                    status: CollectionEntryStatus.PLAYING,
                    isFavorite: false,
                },
            ],
        });

        expect(result.savedCount).toBe(4);
        expect(achievementsQueue.addTrackingJob).toHaveBeenCalledTimes(2);
        expect([
            ...new Set(
                achievementsQueue.addTrackingJob.mock.calls.map(
                    ([job]) => job.metric,
                ),
            ),
        ]).toEqual(["library_games", "games_finished"]);
        expect(guildQueue.enqueueEvaluation).toHaveBeenCalledTimes(1);
        // Three creations and two first finishes, in one increase.
        expect(increaseExp).toHaveBeenCalledTimes(1);
        expect(increaseExp).toHaveBeenCalledWith(
            userId,
            150,
            expect.anything(),
        );
        expect(activities.register).toHaveBeenCalledTimes(1);
        expect(activities.register).toHaveBeenCalledWith({
            sourceId: movedEntryId,
            complementarySourceId: collectionId,
            type: ActivityType.COLLECTION_ENTRY,
            profileUserId: userId,
        });
    });

    it("grants no exp for a game the user already had in the library", async () => {
        const userId = await f.user();
        const gameId = await f.game();
        await givePlatforms(gameId, [6]);
        const save = () =>
            onboarding.saveGames(userId, {
                picks: [
                    {
                        gameId,
                        status: CollectionEntryStatus.FINISHED,
                        isFavorite: false,
                    },
                ],
            });
        const level = () =>
            ds.getRepository(UserLevel).findOneByOrFail({ userId });

        await save();
        const { currentLevel, currentLevelExp } = await level();
        expect({ currentLevel, currentLevelExp }).toEqual({
            currentLevel: 1,
            currentLevelExp: 60,
        });

        // The history outlives the entry, so adding it again is not a first add.
        await ds.query("DELETE FROM collection_entry WHERE libraryUserId = ?", [
            userId,
        ]);
        expect((await save()).createdGameIds).toEqual([gameId]);
        expect(await level()).toMatchObject({ currentLevel, currentLevelExp });
    });

    it("sums exp into the same level as the individual grants", async () => {
        const single = await f.user();
        const split = await f.user();

        const grant = (userId: string, amount: number) =>
            ds.transaction((manager) =>
                levelService.increaseExp(userId, amount, manager),
            );
        await grant(single, 300);
        for (let index = 0; index < 6; index += 1) await grant(split, 50);

        const one = await ds
            .getRepository(UserLevel)
            .findOneByOrFail({ userId: single });
        const many = await ds
            .getRepository(UserLevel)
            .findOneByOrFail({ userId: split });
        expect(one.currentLevel).toBeGreaterThan(2);
        expect({
            currentLevel: one.currentLevel,
            currentLevelExp: one.currentLevelExp,
            levelUpExpCost: one.levelUpExpCost,
        }).toEqual({
            currentLevel: many.currentLevel,
            currentLevelExp: many.currentLevelExp,
            levelUpExpCost: many.levelUpExpCost,
        });
    });

    it("writes and enqueues nothing when the transaction rolls back", async () => {
        const userId = await f.user();
        const newGame = await f.game();
        await givePlatforms(newGame, [6]);
        const movedGame = await f.game();
        await givePlatforms(movedGame, [6]);
        await insertEntry(userId, movedGame, {
            status: CollectionEntryStatus.PLANNED,
        });
        jest.spyOn(entries, "appendStatusHistoryForBulk").mockRejectedValueOnce(
            new Error("history unavailable"),
        );

        await expect(
            onboarding.saveGames(userId, {
                picks: [
                    {
                        gameId: newGame,
                        status: CollectionEntryStatus.PLAYING,
                        isFavorite: true,
                    },
                    {
                        gameId: movedGame,
                        status: CollectionEntryStatus.FINISHED,
                        isFavorite: false,
                    },
                ],
            }),
        ).rejects.toThrow("history unavailable");

        expect(await entryOf(userId, newGame)).toBeUndefined();
        expect((await entryOf(userId, movedGame)).status).toBe(
            CollectionEntryStatus.PLANNED,
        );
        expect(achievementsQueue.addTrackingJob).not.toHaveBeenCalled();
        expect(guildQueue.enqueueEvaluation).not.toHaveBeenCalled();
        expect(activities.register).not.toHaveBeenCalled();
    });

    it("creates each entry once when two identical requests run together", async () => {
        const userId = await f.user();
        const games: number[] = [];
        for (let index = 0; index < 5; index += 1) {
            const gameId = await f.game();
            await givePlatforms(gameId, [6]);
            games.push(gameId);
        }
        const dto = {
            picks: games.map((gameId) => ({
                gameId,
                status: CollectionEntryStatus.FINISHED,
                isFavorite: true,
            })),
        };

        const results = await Promise.all([
            onboarding.saveGames(userId, dto),
            onboarding.saveGames(userId, dto),
        ]);

        const [{ total }] = await ds.query(
            "SELECT COUNT(*) AS total FROM collection_entry WHERE libraryUserId = ?",
            [userId],
        );
        expect(Number(total)).toBe(5);
        expect(
            results
                .flatMap(({ createdGameIds }) => createdGameIds)
                .sort((left, right) => left - right),
        ).toEqual([...games].sort((left, right) => left - right));
        expect(results.every(({ totalGames }) => totalGames === 5)).toBe(true);
        const [{ history }] = await ds.query(
            "SELECT COUNT(*) AS history FROM collection_entry_status_history WHERE libraryUserId = ?",
            [userId],
        );
        expect(Number(history)).toBe(5);
    });

    it("issues the same number of statements for 5 and for 50 picks", async () => {
        // The exp grant must not add statements to the measured window.
        jest.spyOn(levelService, "increaseExp").mockResolvedValue(undefined);
        const run = async (pickCount: number) => {
            const userId = await f.user();
            const picks: Array<{
                gameId: number;
                status: CollectionEntryStatus;
                isFavorite: boolean;
            }> = [];
            for (let index = 0; index < pickCount / 5; index += 1) {
                const newGame = await f.game();
                await givePlatforms(newGame, [6]);
                picks.push({
                    gameId: newGame,
                    status: CollectionEntryStatus.PLAYING,
                    isFavorite: false,
                });

                const movedGame = await f.game();
                await givePlatforms(movedGame, [6]);
                await insertEntry(userId, movedGame, {
                    status: CollectionEntryStatus.PLANNED,
                });
                picks.push({
                    gameId: movedGame,
                    status: CollectionEntryStatus.FINISHED,
                    isFavorite: false,
                });

                const favoriteGame = await f.game();
                await givePlatforms(favoriteGame, [6]);
                await insertEntry(userId, favoriteGame, {
                    status: CollectionEntryStatus.PLAYING,
                });
                picks.push({
                    gameId: favoriteGame,
                    status: CollectionEntryStatus.PLAYING,
                    isFavorite: true,
                });

                const unchangedGame = await f.game();
                await givePlatforms(unchangedGame, [6]);
                await insertEntry(userId, unchangedGame, {
                    status: CollectionEntryStatus.PLAYING,
                    isFavorite: false,
                });
                picks.push({
                    gameId: unchangedGame,
                    status: CollectionEntryStatus.PLAYING,
                    isFavorite: false,
                });

                picks.push({
                    gameId: 2_000_000_000 + index,
                    status: CollectionEntryStatus.PLANNED,
                    isFavorite: false,
                });
            }
            return statementsFor(() => onboarding.saveGames(userId, { picks }));
        };

        const [, fivePicks] = await run(5);
        const [, fiftyPicks] = await run(50);

        expect(fiftyPicks).toBe(fivePicks);
    });
});
