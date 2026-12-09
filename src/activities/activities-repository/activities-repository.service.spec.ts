import { ActivityType } from "../activities-queue/activities-queue.constants";
import { ActivitiesRepositoryService } from "./activities-repository.service";

describe("ActivitiesRepositoryService.findLatestBy visibility join gating", () => {
    const createFixture = (
        counts: number[] = [10, 2],
        hiddenOwners: { userId: string }[] = [],
    ) => {
        const builders: any[] = [];
        const managerBuilders: any[] = [];
        let rawIdx = 0;
        const makeQb = (list: any[]) => {
            const qb: any = {
                setFindOptions: jest.fn().mockReturnThis(),
                select: jest.fn().mockReturnThis(),
                where: jest.fn().mockReturnThis(),
                offset: jest.fn().mockReturnThis(),
                limit: jest.fn().mockReturnThis(),
                leftJoin: jest.fn().mockReturnThis(),
                innerJoin: jest.fn().mockReturnThis(),
                andWhere: jest.fn().mockReturnThis(),
                getMany: jest.fn().mockResolvedValue([]),
                getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
                getOne: jest.fn().mockResolvedValue(null),
                getRawOne: jest.fn(async () => ({
                    cnt: String(counts[rawIdx++] ?? 0),
                })),
                getRawMany: jest.fn().mockResolvedValue(hiddenOwners),
            };
            list.push(qb);
            return qb;
        };
        const repo = {
            createQueryBuilder: jest.fn(() => makeQb(builders)),
            manager: {
                createQueryBuilder: jest.fn(() => makeQb(managerBuilders)),
            },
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
        return { service, builders, managerBuilders };
    };

    it("skips visibility predicates when filtering by an ungated activity type", async () => {
        const { service, builders, managerBuilders } = createFixture();

        await service.findLatest({ type: ActivityType.REVIEW, limit: 8 });

        expect(builders).toHaveLength(1);
        expect(managerBuilders).toHaveLength(0);
        expect(builders[0].leftJoin).not.toHaveBeenCalled();
        expect(builders[0].andWhere).not.toHaveBeenCalled();
        expect(builders[0].getManyAndCount).toHaveBeenCalledTimes(1);
    });

    it("applies both collection_entry and obtained_game_achievement visibility for unfiltered feeds", async () => {
        const { service, builders } = createFixture();

        await service.findLatest({ limit: 8 }, "viewer-1");

        expect(builders[0].leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
        expect(builders[0].andWhere).toHaveBeenCalledWith(
            expect.stringContaining("collectionEntryActivityType"),
            {
                collectionEntryActivityType: ActivityType.COLLECTION_ENTRY,
                viewerId: "viewer-1",
            },
        );
        expect(builders[0].andWhere).toHaveBeenCalledWith(
            expect.stringContaining("obtained_game_achievement_activity"),
            {
                obtainedGameAchievementActivityType:
                    ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                viewerId: "viewer-1",
            },
        );
    });

    it("applies only collection_entry visibility for COLLECTION_ENTRY feeds", async () => {
        const { service, builders } = createFixture();

        await service.findLatest({
            type: ActivityType.COLLECTION_ENTRY,
            limit: 8,
        });

        expect(builders[0].leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
        expect(builders[0].andWhere).toHaveBeenCalledTimes(1);
        expect(builders[0].andWhere).toHaveBeenCalledWith(
            expect.stringContaining("collectionEntryActivityType"),
            {
                collectionEntryActivityType: ActivityType.COLLECTION_ENTRY,
                viewerId: null,
            },
        );
    });

    it("applies obtained_game_achievement visibility without joining collection_entry for achievement feeds", async () => {
        const { service, builders } = createFixture();

        await service.findLatest(
            {
                userId: "owner-1",
                type: ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                limit: 8,
            },
            undefined,
        );

        expect(builders[0].leftJoin).not.toHaveBeenCalled();
        expect(builders[0].andWhere).toHaveBeenCalledTimes(1);
        expect(builders[0].andWhere).toHaveBeenCalledWith(
            expect.stringContaining("obtained_game_achievement_activity"),
            {
                obtainedGameAchievementActivityType:
                    ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                viewerId: null,
            },
        );
    });

    it("applies obtained_game_achievement visibility on detail lookups", async () => {
        const { service, builders } = createFixture();

        await expect(
            service.findOneByOrFail({ where: { id: "act-1" } }, "viewer-2"),
        ).rejects.toThrow("No activity found.");

        expect(builders[0].leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
        expect(builders[0].andWhere).toHaveBeenCalledWith(
            expect.stringContaining("obtained_game_achievement_activity"),
            {
                obtainedGameAchievementActivityType:
                    ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                viewerId: "viewer-2",
            },
        );
    });

    it("splits page and subtraction counts and skips library joins when no non-public profiles are hidden", async () => {
        const unfiltered = createFixture([100, 3, 2], []);
        const [, unfilteredTotal] = await unfiltered.service.findLatest({
            limit: 8,
        });
        expect(unfilteredTotal).toBe(95);
        expect(unfiltered.builders).toHaveLength(4);
        expect(unfiltered.managerBuilders).toHaveLength(1);
        const [pageQb, totalQb, hiddenEntryQb, hiddenAchievementEntryQb] =
            unfiltered.builders;
        expect(pageQb.leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
        expect(pageQb.getMany).toHaveBeenCalledTimes(1);
        expect(pageQb.getManyAndCount).not.toHaveBeenCalled();
        expect(totalQb.leftJoin).not.toHaveBeenCalled();
        expect(totalQb.select).toHaveBeenCalledWith("COUNT(*)", "cnt");
        expect(hiddenEntryQb.innerJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
        expect(hiddenEntryQb.select).toHaveBeenCalledWith("COUNT(*)", "cnt");
        expect(hiddenAchievementEntryQb.innerJoin).toHaveBeenCalledWith(
            "activity.obtainedGameAchievementActivity",
            "oga",
        );
        expect(hiddenAchievementEntryQb.innerJoin).toHaveBeenCalledWith(
            "oga.externalGame",
            "eg",
        );
        expect(hiddenAchievementEntryQb.andWhere).toHaveBeenCalledWith(
            "entry.visibility IN (:...nonPublicLevels)",
            expect.objectContaining({
                nonPublicLevels: ["followers", "private"],
            }),
        );
        expect(hiddenAchievementEntryQb.andWhere).not.toHaveBeenCalledWith(
            expect.stringContaining("NOT COALESCE"),
            expect.anything(),
        );
    });

    it("subtracts hidden library activities by owner ids when non-public profiles are hidden", async () => {
        const collectionOnly = createFixture(
            [20, 4, 2],
            [{ userId: "owner-1" }],
        );
        const [, collectionTotal] = await collectionOnly.service.findLatest({
            type: ActivityType.COLLECTION_ENTRY,
            limit: 8,
        });
        expect(collectionTotal).toBe(14);
        expect(collectionOnly.builders).toHaveLength(4);
        const [pageQb, , , hiddenLibraryQb] = collectionOnly.builders;
        expect(pageQb.leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
        expect(pageQb.getMany).toHaveBeenCalledTimes(1);
        expect(pageQb.getManyAndCount).not.toHaveBeenCalled();
        expect(hiddenLibraryQb.andWhere).toHaveBeenCalledWith(
            "entry.libraryUserId IN (:...hiddenOwnerIds)",
            { hiddenOwnerIds: ["owner-1"] },
        );
    });

    it("partitions hidden achievement counts by hidden library owners and disjoint non-public entries", async () => {
        const achOnly = createFixture([30, 5, 1], [{ userId: "owner-1" }]);
        const [, achTotal] = await achOnly.service.findLatest({
            type: ActivityType.OBTAINED_GAME_ACHIEVEMENT,
            limit: 8,
        });
        expect(achTotal).toBe(24);
        // page + total + hiddenAchByLibrary + hiddenAchByEntry (collection_entry counts skipped)
        expect(achOnly.builders).toHaveLength(4);
        expect(achOnly.managerBuilders).toHaveLength(1);
        const [, , hiddenAchLibraryQb, hiddenAchEntryQb] = achOnly.builders;
        expect(hiddenAchLibraryQb.innerJoin).toHaveBeenCalledWith(
            "activity.obtainedGameAchievementActivity",
            "oga",
        );
        expect(hiddenAchLibraryQb.andWhere).toHaveBeenCalledWith(
            "oga.profileUserId IN (:...hiddenOwnerIds)",
            { hiddenOwnerIds: ["owner-1"] },
        );
        expect(hiddenAchEntryQb.andWhere).toHaveBeenCalledWith(
            "entry.libraryUserId NOT IN (:...hiddenOwnerIds)",
            { hiddenOwnerIds: ["owner-1"] },
        );
    });

    it("falls back to profile joins without double-counting when over 500 non-public profiles are hidden", async () => {
        const manyHiddenOwners = Array.from({ length: 501 }, (_, idx) => ({
            userId: `owner-${idx}`,
        }));
        const achOnly = createFixture([100, 10, 4], manyHiddenOwners);
        const [, achTotal] = await achOnly.service.findLatest(
            {
                type: ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                limit: 8,
            },
            "viewer-1",
        );
        expect(achTotal).toBe(86);
        const [, , hiddenAchLibraryQb, hiddenAchEntryQb] = achOnly.builders;
        expect(hiddenAchLibraryQb.andWhere).toHaveBeenCalledWith(
            "lv_profile.libraryVisibility IN (:...nonPublicLevels)",
            expect.objectContaining({
                nonPublicLevels: ["followers", "private"],
            }),
        );
        expect(hiddenAchEntryQb.andWhere).toHaveBeenCalledWith(
            expect.stringContaining(
                "ach_profile.libraryVisibility = :publicVisibility OR NOT",
            ),
            expect.objectContaining({
                publicVisibility: "public",
                viewerId: "viewer-1",
            }),
        );
    });
});
