import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import {
    OnboardingService,
    chooseOnboardingPlatform,
} from "./onboarding.service";
import { UserOnboarding } from "./entities/user-onboarding.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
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
import type { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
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
        Pick<Repository<UserOnboarding>, "findOneBy" | "update" | "upsert">
    >;
    let gameRepository: jest.Mocked<Pick<Repository<Game>, "find">>;
    let collectionsEntriesService: jest.Mocked<
        Pick<
            CollectionsEntriesService,
            | "findOneByUserIdAndGameId"
            | "createOrUpdate"
            | "changeFavoriteStatus"
            | "findGameIdsForUser"
        >
    >;
    let achievementsProgressService: jest.Mocked<
        Pick<AchievementsProgressService, "findEvaluable" | "grantTiers">
    >;
    let levelService: jest.Mocked<Pick<LevelService, "findOneByUserIdOrFail">>;

    beforeEach(async () => {
        const module: TestingModule = await Test.createTestingModule({
            providers: [
                OnboardingService,
                {
                    provide: getRepositoryToken(UserOnboarding),
                    useValue: {
                        findOneBy: jest.fn(),
                        update: jest.fn(),
                        upsert: jest.fn(),
                    },
                },
                {
                    provide: getRepositoryToken(Game),
                    useValue: { find: jest.fn() },
                },
                {
                    provide: CollectionsEntriesService,
                    useValue: {
                        findOneByUserIdAndGameId: jest.fn(),
                        createOrUpdate: jest.fn(),
                        changeFavoriteStatus: jest.fn(),
                        findGameIdsForUser: jest.fn(async () => []),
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
                        grantTiers: jest.fn(async () => ({
                            obtainedAchievementId: 1,
                            tier: 1,
                        })),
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
        repository.findOneBy
            .mockResolvedValueOnce(
                onboardingRow({
                    status: OnboardingStatus.COMPLETED,
                    step: OnboardingStep.DONE,
                }),
            )
            .mockResolvedValueOnce(
                onboardingRow({
                    status: OnboardingStatus.COMPLETED,
                    step: OnboardingStep.DONE,
                    focusModes: [OnboardingFocusMode.BACKLOG],
                }),
            );

        await service.update(userId, {
            status: OnboardingStatus.IN_PROGRESS,
            step: OnboardingStep.GAMES,
            focusModes: [OnboardingFocusMode.BACKLOG],
        });

        // A partial upsert fails in MySQL (focusModes has no default), so an existing row is updated.
        expect(repository.upsert).not.toHaveBeenCalled();
        expect(repository.update).toHaveBeenCalledWith(
            { profileUserId: userId },
            {
                profileUserId: userId,
                status: OnboardingStatus.COMPLETED,
                focusModes: [OnboardingFocusMode.BACKLOG],
            },
        );
    });

    it("starts the flow when a row does not exist yet", async () => {
        repository.findOneBy.mockResolvedValue(null);

        await service.update(userId, { step: OnboardingStep.GAMES });

        expect(repository.upsert).toHaveBeenCalledWith(
            {
                profileUserId: userId,
                status: OnboardingStatus.IN_PROGRESS,
                step: OnboardingStep.GAMES,
                focusModes: [],
            },
            ["profileUserId"],
        );
    });

    it("completes, grants the milestone and returns the level after its exp", async () => {
        repository.findOneBy.mockResolvedValue(null);
        collectionsEntriesService.findGameIdsForUser.mockResolvedValueOnce([
            1, 2, 3, 4, 5,
        ]);

        const result = await service.complete(userId, {
            focusModes: [OnboardingFocusMode.TRACK],
        });

        expect(repository.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                profileUserId: userId,
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                focusModes: [OnboardingFocusMode.TRACK],
            }),
            ["profileUserId"],
        );
        expect(achievementsProgressService.grantTiers).toHaveBeenCalledWith(
            userId,
            expect.objectContaining({ id: "first-shelf" }),
            [1],
            "live",
        );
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
        repository.findOneBy.mockResolvedValue(
            onboardingRow({
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                completedAt: new Date("2026-01-01T00:00:00.000Z"),
                focusModes: [OnboardingFocusMode.COMMUNITY],
            }),
        );
        collectionsEntriesService.findGameIdsForUser.mockResolvedValueOnce([
            1, 2, 3, 4, 5,
        ]);
        achievementsProgressService.grantTiers.mockResolvedValueOnce(null);

        const result = await service.complete(userId, {});

        expect(repository.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                completedAt: new Date("2026-01-01T00:00:00.000Z"),
                focusModes: [OnboardingFocusMode.COMMUNITY],
            }),
            ["profileUserId"],
        );
        expect(result.milestone).toEqual(
            expect.objectContaining({ unlocked: true, justUnlocked: false }),
        );
    });

    it("completes without unlocking the milestone on a shelf under five games", async () => {
        repository.findOneBy.mockResolvedValue(null);
        collectionsEntriesService.findGameIdsForUser.mockResolvedValueOnce([
            1, 2, 3, 4,
        ]);

        const result = await service.complete(userId, {});

        expect(achievementsProgressService.grantTiers).not.toHaveBeenCalled();
        expect(result.totalGames).toBe(4);
        expect(result.milestone).toEqual({
            achievementId: "first-shelf",
            unlocked: false,
            justUnlocked: false,
            expReward: 150,
            requiredGames: 5,
        });
    });

    it("changes only the status and favourite of an entry that already exists", async () => {
        gameRepository.find.mockResolvedValueOnce([
            { id: 1, platforms: [{ id: 6 }] },
            { id: 2, platforms: [{ id: 6 }] },
        ] as unknown as Game[]);
        const existingEntry = {
            gameId: 1,
            status: CollectionEntryStatus.PLAYING,
            isFavorite: false,
            visibility: "public",
            startedAt: null,
            finishedAt: null,
            ownedPlatforms: [{ id: 10 }],
            collectionsMap: [{ collectionId: "collection-1" }],
        } as unknown as CollectionEntry;
        collectionsEntriesService.findOneByUserIdAndGameId.mockImplementation(
            (async (_userId: string, gameId: number) =>
                (gameId === 1
                    ? existingEntry
                    : null) as unknown as CollectionEntry) as never,
        );
        collectionsEntriesService.findGameIdsForUser.mockResolvedValueOnce([
            1, 2,
        ]);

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

        expect(
            collectionsEntriesService.createOrUpdate,
        ).toHaveBeenNthCalledWith(1, userId, {
            gameId: 1,
            collectionIds: ["collection-1"],
            platformIds: [10],
            status: CollectionEntryStatus.FINISHED,
            visibility: "public",
            finishedAt: undefined,
            startedAt: undefined,
        });
        expect(
            collectionsEntriesService.createOrUpdate,
        ).toHaveBeenNthCalledWith(2, userId, {
            gameId: 2,
            collectionIds: [],
            platformIds: [6],
            status: CollectionEntryStatus.PLAYING,
        });
        expect(
            collectionsEntriesService.changeFavoriteStatus,
        ).toHaveBeenCalledWith(userId, 1, true);
        expect(result).toEqual({
            savedCount: 2,
            totalGames: 2,
            createdGameIds: [2],
        });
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
