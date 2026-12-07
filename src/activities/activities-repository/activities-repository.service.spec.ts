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

    it("skips the collection_entry visibility join and uses getManyAndCount when filtering by a non-collection-entry type", async () => {
        const { service, builders, managerBuilders } = createFixture();

        await service.findLatest({ type: ActivityType.REVIEW, limit: 8 });

        expect(builders).toHaveLength(1);
        expect(managerBuilders).toHaveLength(0);
        expect(builders[0].leftJoin).not.toHaveBeenCalled();
        expect(builders[0].andWhere).not.toHaveBeenCalled();
        expect(builders[0].getManyAndCount).toHaveBeenCalledTimes(1);
    });

    it("splits page and subtraction counts and skips library join when no non-public profiles are hidden", async () => {
        const unfiltered = createFixture([100, 3], []);
        const [, unfilteredTotal] = await unfiltered.service.findLatest({
            limit: 8,
        });
        expect(unfilteredTotal).toBe(97);
        expect(unfiltered.builders).toHaveLength(3);
        expect(unfiltered.managerBuilders).toHaveLength(1);
        const [pageQb, totalQb, hiddenEntryQb] = unfiltered.builders;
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
});
