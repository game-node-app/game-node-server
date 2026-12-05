import { ActivityType } from "../activities-queue/activities-queue.constants";
import { ActivitiesRepositoryService } from "./activities-repository.service";

describe("ActivitiesRepositoryService.findLatestBy visibility join gating", () => {
    const createFixture = () => {
        const leftJoin = jest.fn().mockReturnThis();
        const andWhere = jest.fn().mockReturnThis();
        const qb: any = {
            setFindOptions: jest.fn().mockReturnThis(),
            offset: jest.fn().mockReturnThis(),
            limit: jest.fn().mockReturnThis(),
            leftJoin,
            andWhere,
            getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
            getOne: jest.fn().mockResolvedValue(null),
        };
        const repo = {
            createQueryBuilder: jest.fn(() => qb),
        };
        const service = new ActivitiesRepositoryService(
            repo as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        return { service, leftJoin, andWhere };
    };

    it("skips visibility predicates when filtering by an ungated activity type", async () => {
        const { service, leftJoin, andWhere } = createFixture();

        await service.findLatest({ type: ActivityType.REVIEW, limit: 8 });

        expect(leftJoin).not.toHaveBeenCalled();
        expect(andWhere).not.toHaveBeenCalled();
    });

    it("applies both collection_entry and obtained_game_achievement visibility for unfiltered feeds", async () => {
        const { service, leftJoin, andWhere } = createFixture();

        await service.findLatest({ limit: 8 }, "viewer-1");

        expect(leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
        expect(andWhere).toHaveBeenCalledWith(
            expect.stringContaining("collectionEntryActivityType"),
            {
                collectionEntryActivityType: ActivityType.COLLECTION_ENTRY,
                viewerId: "viewer-1",
            },
        );
        expect(andWhere).toHaveBeenCalledWith(
            expect.stringContaining("obtained_game_achievement_activity"),
            {
                obtainedGameAchievementActivityType:
                    ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                viewerId: "viewer-1",
            },
        );
    });

    it("applies only collection_entry visibility for COLLECTION_ENTRY feeds", async () => {
        const { service, leftJoin, andWhere } = createFixture();

        await service.findLatest({
            type: ActivityType.COLLECTION_ENTRY,
            limit: 8,
        });

        expect(leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
        expect(andWhere).toHaveBeenCalledTimes(1);
        expect(andWhere).toHaveBeenCalledWith(
            expect.stringContaining("collectionEntryActivityType"),
            {
                collectionEntryActivityType: ActivityType.COLLECTION_ENTRY,
                viewerId: null,
            },
        );
    });

    it("applies obtained_game_achievement visibility without joining collection_entry for achievement feeds", async () => {
        const { service, leftJoin, andWhere } = createFixture();

        await service.findLatest(
            {
                userId: "owner-1",
                type: ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                limit: 8,
            },
            undefined,
        );

        expect(leftJoin).not.toHaveBeenCalled();
        expect(andWhere).toHaveBeenCalledTimes(1);
        expect(andWhere).toHaveBeenCalledWith(
            expect.stringContaining("obtained_game_achievement_activity"),
            {
                obtainedGameAchievementActivityType:
                    ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                viewerId: null,
            },
        );
    });

    it("applies obtained_game_achievement visibility on detail lookups", async () => {
        const { service, leftJoin, andWhere } = createFixture();

        await expect(
            service.findOneByOrFail({ where: { id: "act-1" } }, "viewer-2"),
        ).rejects.toThrow("No activity found.");

        expect(leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
        expect(andWhere).toHaveBeenCalledWith(
            expect.stringContaining("obtained_game_achievement_activity"),
            {
                obtainedGameAchievementActivityType:
                    ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                viewerId: "viewer-2",
            },
        );
    });
});
