jest.mock("typeorm-transactional", () => ({
    runInTransaction: (work: () => Promise<unknown>) => work(),
}));
import { Test, TestingModule } from "@nestjs/testing";
import { LevelService } from "./level.service";
import { getMockRepositoryProvider } from "../../test/mocks/repositoryMocks";
import { UserLevel } from "./entities/user-level.entity";
import Mocked = jest.Mocked;
import { Repository } from "typeorm";
import { getRepositoryToken } from "@nestjs/typeorm";
import { Profile } from "../profile/entities/profile.entity";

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

/** The level exp cost of the row as it would be stored after reaching `level`. */
function levelUpExpCostOf(level: number) {
    return level * 100 * (0.7 + level / 50);
}

describe("UserLevelService", () => {
    let service: LevelService;
    let repository: Mocked<Repository<UserLevel>>;

    beforeEach(async () => {
        const module: TestingModule = await Test.createTestingModule({
            providers: [getMockRepositoryProvider(UserLevel), LevelService],
        }).compile();

        service = module.get<LevelService>(LevelService);
        repository = module.get(getRepositoryToken(UserLevel));
    });

    /** The entity handed to `save`, i.e. what the next read would see. */
    async function increaseExpAndCapture(expAmount: number) {
        let saved: Partial<UserLevel> = {};
        repository.findOne.mockResolvedValueOnce(
            structuredClone(getMockUserLevel()),
        );
        repository.save.mockImplementation(async (entity) => {
            saved = entity as Partial<UserLevel>;
            return entity as UserLevel;
        });
        await service.increaseExp(getMockUserLevel().profile.userId, expAmount);
        return saved;
    }

    it("should be defined", () => {
        expect(service).toBeDefined();
    });

    it("should increase exp without increasing user-level", async () => {
        const saved = await increaseExpAndCapture(50);
        expect(saved).toEqual(
            expect.objectContaining({
                currentLevel: 1,
                currentLevelExp: 50,
            } satisfies Partial<UserLevel>),
        );
    });

    it("should increase user-level and bank exactly the remaining exp", async () => {
        // 150 at level 1 costs 100: level 2 must hold the 50 left over, not 100.
        const saved = await increaseExpAndCapture(150);
        expect(saved).toEqual(
            expect.objectContaining({
                currentLevel: 2,
                currentLevelExp: 50,
                levelUpExpCost: levelUpExpCostOf(2),
            } satisfies Partial<UserLevel>),
        );
    });

    it("should conserve every experience point across multiple levels", async () => {
        const expAmount = 1000;
        const saved = await increaseExpAndCapture(expAmount);
        const currentLevel = saved.currentLevel as number;
        const currentLevelExp = saved.currentLevelExp as number;

        expect(currentLevel).toBe(5);
        expect(currentLevelExp).toBe(212);
        // Level 1 costs the row's own 100; every later one costs the formula's value.
        const costs = [
            100,
            levelUpExpCostOf(2),
            levelUpExpCostOf(3),
            levelUpExpCostOf(4),
        ];
        expect(
            costs.reduce((total, cost) => total + cost, currentLevelExp),
        ).toBe(expAmount);
    });
});
