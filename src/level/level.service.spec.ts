import { Test, TestingModule } from "@nestjs/testing";
import { LevelService } from "./level.service";
import { getMockRepositoryProvider } from "../../test/mocks/repositoryMocks";
import { UserLevel } from "./entities/user-level.entity";
import Mocked = jest.Mocked;
import { EntityManager, Repository } from "typeorm";
import { getRepositoryToken } from "@nestjs/typeorm";
import { Profile } from "../profile/entities/profile.entity";
import type { DeepPartial } from "typeorm";

function getMockUserLevel() {
    const mockUserLevel = new UserLevel();
    mockUserLevel.currentLevel = 1;
    mockUserLevel.currentLevelExp = 0;
    mockUserLevel.levelUpExpCost = 100;
    mockUserLevel.expMultiplier = 1;
    mockUserLevel.profile = {
        userId: "12345",
    } as Profile;
    return mockUserLevel;
}

describe("UserLevelService", () => {
    let service: LevelService;
    let repository: Mocked<Repository<UserLevel>>;
    let manager: EntityManager;

    beforeEach(async () => {
        const module: TestingModule = await Test.createTestingModule({
            providers: [getMockRepositoryProvider(UserLevel), LevelService],
        }).compile();

        service = module.get<LevelService>(LevelService);
        repository = module.get(getRepositoryToken(UserLevel));
        manager = { getRepository: () => repository } as any;
    });

    it("should be defined", () => {
        expect(service).toBeDefined();
    });

    it("should increase exp without increasing user-level", async () => {
        const mockUserLevel = getMockUserLevel();
        repository.findOne.mockResolvedValue(mockUserLevel);
        repository.create.mockReturnValueOnce(mockUserLevel);
        await service.increaseExp(mockUserLevel.profile.userId, 50, manager);
        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({
                currentLevel: 1,
                currentLevelExp: 50,
            } satisfies Partial<UserLevel>),
        );
    });

    it("should increase user-level when exp reaches threshold", async () => {
        const mockUserLevel = structuredClone(getMockUserLevel());
        repository.findOne.mockResolvedValueOnce(mockUserLevel);
        repository.create.mockReturnValueOnce(mockUserLevel);
        await service.increaseExp(
            mockUserLevel.profile.userId,
            mockUserLevel.levelUpExpCost,
            manager,
        );
        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({
                currentLevel:
                    structuredClone(getMockUserLevel()).currentLevel + 1,
            } satisfies Partial<UserLevel>),
        );
    });

    it("should increase user-level multiple times when exp reaches threshold multiple times", async () => {
        const minimumLevelUpIncrease = 2;
        const mockUserLevel = getMockUserLevel();
        const expAmount = 1000;
        repository.findOne.mockResolvedValueOnce(
            structuredClone(mockUserLevel),
        );
        repository.create.mockReturnValueOnce(structuredClone(mockUserLevel));
        let finalResult: DeepPartial<UserLevel> = {};
        repository.save.mockImplementation(async (entity) => {
            finalResult = entity;
            return entity as DeepPartial<UserLevel> & UserLevel;
        });
        await service.increaseExp(
            mockUserLevel.profile.userId,
            expAmount,
            manager,
        );

        expect(finalResult.currentLevel).toBeGreaterThan(
            mockUserLevel.currentLevel + minimumLevelUpIncrease,
        );
        expect(finalResult.levelUpExpCost).toBeGreaterThan(
            mockUserLevel.levelUpExpCost,
        );
    });

    it("should not bank exp twice when one grant crosses several levels", async () => {
        const userLevel = getMockUserLevel();
        repository.findOne.mockResolvedValue(userLevel);
        repository.create.mockReturnValue(userLevel);

        await service.increaseExp(userLevel.profile.userId, 1000, manager);
        // 100 + 148 + 228 + 312 = 788 spent on four levels
        expect(userLevel).toMatchObject({
            currentLevel: 5,
            currentLevelExp: 212,
            levelUpExpCost: 400,
        });
        await service.increaseExp(userLevel.profile.userId, 30, manager);
        expect(userLevel).toMatchObject({
            currentLevel: 5,
            currentLevelExp: 242,
        });
    });

    it("should stop at level 50 without banking exp", async () => {
        const userLevel = getMockUserLevel();
        repository.findOne.mockResolvedValue(userLevel);
        repository.create.mockReturnValue(userLevel);

        await service.increaseExp(
            userLevel.profile.userId,
            10_000_000,
            manager,
        );

        expect(userLevel.currentLevel).toBe(50);
        expect(userLevel.currentLevelExp).toBe(userLevel.levelUpExpCost);
    });
});
