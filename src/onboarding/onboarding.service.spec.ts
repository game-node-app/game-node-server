import "../../test/mocks/typeorm-transactional";
import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import {
    OnboardingService,
    chooseOnboardingPlatform,
} from "./onboarding.service";
import { UserOnboarding } from "./entities/user-onboarding.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
import { CollectionsEntriesBulkService } from "../collections/collections-entries/bulk/collections-entries-bulk.service";
import { PreferredPlatformService } from "../preferred-platform/preferred-platform.service";
import { AchievementsProgressService } from "../achievements/achievements-progress.service";
import { LevelService } from "../level/level.service";
import {
    OnboardingFocusMode,
    OnboardingStatus,
    OnboardingStep,
} from "./onboarding.constants";
import { CollectionEntryStatus } from "../collections/collections-entries/collections-entries.constants";
import type { AchievementDefinition } from "../achievements/entities/achievement-definition.entity";
import type { Repository } from "typeorm";

const userId = "user-1";

function definitionFixture() {
    return {
        id: "first-shelf",
        tiers: [{ level: 1, threshold: 1, expReward: 150 }],
    } as unknown as AchievementDefinition;
}

function onboardingRow(overrides: Partial<UserOnboarding> = {}) {
    const row = new UserOnboarding();
    row.profileUserId = userId;
    row.status = OnboardingStatus.NOT_STARTED;
    row.step = OnboardingStep.WELCOME;
    row.focusModes = [];
    row.completedAt = null;
    return Object.assign(row, overrides);
}

describe("OnboardingService", () => {
    let service: OnboardingService;
    let repository: jest.Mocked<
        Pick<Repository<UserOnboarding>, "findOneBy" | "findOne" | "update">
    > & {
        manager: {
            query: jest.Mock;
            getRepository: jest.Mock;
        };
    };
    let gameRepository: jest.Mocked<Pick<Repository<Game>, "find">>;
    let collectionsEntriesService: jest.Mocked<
        Pick<CollectionsEntriesService, "countByUserId">
    >;
    let collectionsEntriesBulkService: jest.Mocked<
        Pick<CollectionsEntriesBulkService, "saveOnboardingPicks">
    >;
    let achievementsProgressService: jest.Mocked<
        Pick<
            AchievementsProgressService,
            "findEvaluable" | "grantTiersWithManager" | "registerGrantActivity"
        >
    >;
    let levelService: jest.Mocked<Pick<LevelService, "findOneByUserIdOrFail">>;
    let ownedAchievements: { existsBy: jest.Mock };

    beforeEach(async () => {
        ownedAchievements = { existsBy: jest.fn(async () => false) };
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                OnboardingService,
                {
                    provide: getRepositoryToken(UserOnboarding),
                    useValue: {
                        findOneBy: jest.fn(),
                        findOne: jest.fn(),
                        update: jest.fn(),
                        manager: {
                            query: jest.fn(),
                            getRepository: jest.fn(() => ownedAchievements),
                        },
                    },
                },
                {
                    provide: getRepositoryToken(Game),
                    useValue: { find: jest.fn() },
                },
                {
                    provide: CollectionsEntriesService,
                    useValue: {
                        countByUserId: jest.fn(async () => 0),
                    },
                },
                {
                    provide: CollectionsEntriesBulkService,
                    useValue: {
                        saveOnboardingPicks: jest.fn(async () => ({
                            changed: 0,
                            createdGameIds: [],
                        })),
                    },
                },
                {
                    provide: PreferredPlatformService,
                    useValue: {
                        findAllActiveByUserId: jest.fn(async () => []),
                    },
                },
                {
                    provide: AchievementsProgressService,
                    useValue: {
                        findEvaluable: jest.fn(async () => [
                            definitionFixture(),
                        ]),
                        grantTiersWithManager: jest.fn(async () => ({
                            obtainedAchievementId: 1,
                            tier: 1,
                        })),
                        registerGrantActivity: jest.fn(),
                    },
                },
                {
                    provide: LevelService,
                    useValue: {
                        findOneByUserIdOrFail: jest.fn(async () => ({
                            currentLevel: 2,
                            currentLevelExp: 50,
                            levelUpExpCost: 148,
                        })),
                    },
                },
            ],
        }).compile();

        service = module.get(OnboardingService);
        repository = module.get(getRepositoryToken(UserOnboarding));
        gameRepository = module.get(getRepositoryToken(Game));
        collectionsEntriesService = module.get(CollectionsEntriesService);
        collectionsEntriesBulkService = module.get(
            CollectionsEntriesBulkService,
        );
        achievementsProgressService = module.get(AchievementsProgressService);
        levelService = module.get(LevelService);
    });

    it("reads a legacy user without a row as already done", async () => {
        repository.findOneBy.mockResolvedValueOnce(null);
        await expect(service.findState(userId)).resolves.toEqual({
            status: OnboardingStatus.COMPLETED,
            step: OnboardingStep.DONE,
            focusModes: [],
            completedAt: null,
        });
    });

    it("never moves a completed row back to another status", async () => {
        repository.findOne.mockResolvedValueOnce(
            onboardingRow({
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                completedAt: new Date("2026-01-01T00:00:00.000Z"),
            }),
        );

        const state = await service.update(userId, {
            status: OnboardingStatus.IN_PROGRESS,
            step: OnboardingStep.GAMES,
            focusModes: [OnboardingFocusMode.BACKLOG],
        });

        // The row is created with INSERT IGNORE and then read under a lock.
        expect(repository.manager.query).toHaveBeenCalledWith(
            expect.stringContaining("INSERT IGNORE"),
            [
                userId,
                OnboardingStatus.IN_PROGRESS,
                OnboardingStep.GAMES,
                JSON.stringify([OnboardingFocusMode.BACKLOG]),
            ],
        );
        expect(repository.findOne).toHaveBeenCalledWith({
            where: { profileUserId: userId },
            lock: { mode: "pessimistic_write" },
        });
        expect(repository.update).toHaveBeenCalledWith(
            { profileUserId: userId },
            {
                status: OnboardingStatus.COMPLETED,
                focusModes: [OnboardingFocusMode.BACKLOG],
            },
        );
        expect(state).toEqual({
            status: OnboardingStatus.COMPLETED,
            step: OnboardingStep.DONE,
            focusModes: [OnboardingFocusMode.BACKLOG],
            completedAt: "2026-01-01T00:00:00.000Z",
        });
    });

    it("starts the flow when a row does not exist yet", async () => {
        repository.findOne.mockResolvedValueOnce(
            onboardingRow({
                status: OnboardingStatus.IN_PROGRESS,
                step: OnboardingStep.GAMES,
            }),
        );

        await expect(
            service.update(userId, { step: OnboardingStep.GAMES }),
        ).resolves.toMatchObject({
            status: OnboardingStatus.IN_PROGRESS,
            step: OnboardingStep.GAMES,
        });
        expect(repository.manager.query).toHaveBeenCalledWith(
            expect.stringContaining("INSERT IGNORE"),
            [userId, OnboardingStatus.IN_PROGRESS, OnboardingStep.GAMES, "[]"],
        );
        expect(repository.update).toHaveBeenCalledWith(
            { profileUserId: userId },
            {
                status: OnboardingStatus.IN_PROGRESS,
                step: OnboardingStep.GAMES,
            },
        );
    });

    it("answers 404 when the user has no profile", async () => {
        // INSERT IGNORE swallowed the foreign key violation, so no row comes back.
        repository.findOne.mockResolvedValueOnce(null);

        await expect(
            service.update(userId, { step: OnboardingStep.GAMES }),
        ).rejects.toMatchObject({ status: 404 });
        expect(repository.update).not.toHaveBeenCalled();
    });

    it("completes with a warning when the milestone is not published", async () => {
        repository.findOne.mockResolvedValueOnce(onboardingRow());
        achievementsProgressService.findEvaluable.mockResolvedValueOnce([]);
        collectionsEntriesService.countByUserId.mockResolvedValueOnce(5);

        const result = await service.complete(userId, {});

        expect(
            achievementsProgressService.grantTiersWithManager,
        ).not.toHaveBeenCalled();
        expect(result.state.status).toBe(OnboardingStatus.COMPLETED);
        expect(result.milestone).toEqual({
            achievementId: "first-shelf",
            unlocked: false,
            justUnlocked: false,
            expReward: 0,
            requiredGames: 5,
        });
    });

    it("completes, grants the milestone and returns the level after its exp", async () => {
        repository.findOne.mockResolvedValueOnce(onboardingRow());
        collectionsEntriesService.countByUserId.mockResolvedValueOnce(5);

        const result = await service.complete(userId, {
            focusModes: [OnboardingFocusMode.TRACK],
        });

        expect(repository.update).toHaveBeenCalledWith(
            { profileUserId: userId },
            expect.objectContaining({
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                focusModes: [OnboardingFocusMode.TRACK],
            }),
        );
        expect(
            achievementsProgressService.grantTiersWithManager,
        ).toHaveBeenCalledWith(
            repository.manager,
            userId,
            expect.objectContaining({ id: "first-shelf" }),
            [1],
            "live",
        );
        expect(
            achievementsProgressService.registerGrantActivity,
        ).toHaveBeenCalledWith(userId, {
            obtainedAchievementId: 1,
            tier: 1,
        });
        expect(result).toEqual({
            state: {
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                focusModes: [OnboardingFocusMode.TRACK],
                completedAt: expect.any(String),
            },
            totalGames: 5,
            milestone: {
                achievementId: "first-shelf",
                unlocked: true,
                justUnlocked: true,
                expReward: 150,
                requiredGames: 5,
            },
            level: {
                currentLevel: 2,
                currentLevelExp: 50,
                levelUpExpCost: 148,
            },
        });
        expect(levelService.findOneByUserIdOrFail).toHaveBeenCalledWith(userId);
    });

    it("is idempotent: completing twice only reports the first grant", async () => {
        repository.findOne.mockResolvedValueOnce(
            onboardingRow({
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                completedAt: new Date("2026-01-01T00:00:00.000Z"),
                focusModes: [OnboardingFocusMode.COMMUNITY],
            }),
        );
        collectionsEntriesService.countByUserId.mockResolvedValueOnce(5);
        achievementsProgressService.grantTiersWithManager.mockResolvedValueOnce(
            null,
        );

        const result = await service.complete(userId, {});

        expect(repository.update).toHaveBeenCalledWith(
            { profileUserId: userId },
            expect.objectContaining({
                completedAt: new Date("2026-01-01T00:00:00.000Z"),
                focusModes: [OnboardingFocusMode.COMMUNITY],
            }),
        );
        expect(result.milestone).toEqual(
            expect.objectContaining({ unlocked: true, justUnlocked: false }),
        );
        expect(
            achievementsProgressService.registerGrantActivity,
        ).not.toHaveBeenCalled();
    });

    it("reports the milestone of a holder whose library shrank below the threshold", async () => {
        repository.findOne.mockResolvedValueOnce(onboardingRow());
        ownedAchievements.existsBy.mockResolvedValueOnce(true);
        collectionsEntriesService.countByUserId.mockResolvedValueOnce(2);

        const result = await service.complete(userId, {});

        expect(ownedAchievements.existsBy).toHaveBeenCalledWith({
            profileUserId: userId,
            achievementId: "first-shelf",
            tier: 1,
        });
        expect(
            achievementsProgressService.grantTiersWithManager,
        ).not.toHaveBeenCalled();
        expect(result.totalGames).toBe(2);
        expect(result.milestone).toEqual({
            achievementId: "first-shelf",
            unlocked: true,
            justUnlocked: false,
            expReward: 150,
            requiredGames: 5,
        });
    });

    it("completes without unlocking the milestone on a shelf under five games", async () => {
        repository.findOne.mockResolvedValueOnce(onboardingRow());
        collectionsEntriesService.countByUserId.mockResolvedValueOnce(4);

        const result = await service.complete(userId, {});

        expect(
            achievementsProgressService.grantTiersWithManager,
        ).not.toHaveBeenCalled();
        expect(result.totalGames).toBe(4);
        expect(result.milestone).toEqual({
            achievementId: "first-shelf",
            unlocked: false,
            justUnlocked: false,
            expReward: 150,
            requiredGames: 5,
        });
    });

    it("resolves the picks' platform and delegates every write to one batch", async () => {
        gameRepository.find.mockResolvedValueOnce([
            { id: 1, platforms: [{ id: 6 }] },
            { id: 2, platforms: [{ id: 6 }, { id: 7 }] },
        ] as unknown as Game[]);
        collectionsEntriesBulkService.saveOnboardingPicks.mockResolvedValueOnce(
            {
                changed: 2,
                createdGameIds: [2],
            },
        );
        collectionsEntriesService.countByUserId.mockResolvedValueOnce(2);

        const result = await service.saveGames(userId, {
            picks: [
                {
                    gameId: 1,
                    status: CollectionEntryStatus.FINISHED,
                    isFavorite: true,
                },
                {
                    gameId: 2,
                    status: CollectionEntryStatus.PLAYING,
                    isFavorite: false,
                },
                {
                    gameId: 99,
                    status: CollectionEntryStatus.PLANNED,
                    isFavorite: false,
                },
            ],
        });

        // One read of the games and platforms; the unknown id never reaches the batch.
        expect(gameRepository.find).toHaveBeenCalledTimes(1);
        expect(
            collectionsEntriesBulkService.saveOnboardingPicks,
        ).toHaveBeenCalledWith(userId, [
            {
                gameId: 1,
                status: CollectionEntryStatus.FINISHED,
                isFavorite: true,
                platformIds: [6],
            },
            {
                gameId: 2,
                status: CollectionEntryStatus.PLAYING,
                isFavorite: false,
                platformIds: [6],
            },
        ]);
        expect(collectionsEntriesService.countByUserId).toHaveBeenCalledWith(
            userId,
        );
        expect(result).toEqual({
            savedCount: 2,
            totalGames: 2,
            createdGameIds: [2],
        });
    });

    it("skips every unknown game without touching the library", async () => {
        gameRepository.find.mockResolvedValueOnce([] as Game[]);

        await service.saveGames(userId, {
            picks: [
                {
                    gameId: 99,
                    status: CollectionEntryStatus.PLANNED,
                    isFavorite: false,
                },
            ],
        });

        expect(
            collectionsEntriesBulkService.saveOnboardingPicks,
        ).toHaveBeenCalledWith(userId, []);
    });
});

describe("chooseOnboardingPlatform", () => {
    it("prefers the user's own platform for the game", () => {
        expect(chooseOnboardingPlatform([3, 6], [3])).toBe(3);
    });

    it("falls back to PC, then to the game's first platform, then to PC", () => {
        expect(chooseOnboardingPlatform([3, 6], [8])).toBe(6);
        expect(chooseOnboardingPlatform([3, 4], [8])).toBe(3);
        expect(chooseOnboardingPlatform([], [8])).toBe(6);
    });
});
