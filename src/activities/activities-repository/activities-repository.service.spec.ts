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

    it("skips the collection_entry visibility join when filtering by a non-collection-entry type", async () => {
        const { service, leftJoin, andWhere } = createFixture();

        await service.findLatest({ type: ActivityType.REVIEW, limit: 8 });

        expect(leftJoin).not.toHaveBeenCalled();
        expect(andWhere).not.toHaveBeenCalled();
    });

    it("keeps the collection_entry visibility join for unfiltered and COLLECTION_ENTRY feeds", async () => {
        const unfiltered = createFixture();
        await unfiltered.service.findLatest({ limit: 8 });
        expect(unfiltered.leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );

        const collectionOnly = createFixture();
        await collectionOnly.service.findLatest({
            type: ActivityType.COLLECTION_ENTRY,
            limit: 8,
        });
        expect(collectionOnly.leftJoin).toHaveBeenCalledWith(
            "activity.collectionEntry",
            "entry",
        );
    });
});
