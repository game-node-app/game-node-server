import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { ReviewsService } from "../reviews/reviews.service";
import { Review } from "../reviews/entities/review.entity";
import { LevelService } from "./level.service";
import { LevelIncreaseActivities } from "./level.constants";
import { UserLevel } from "./entities/user-level.entity";

describe("XP grants", () => {
    let dataSource: DataSource;
    let levels: LevelService;

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        levels = new LevelService(dataSource.getRepository(UserLevel));
    });

    afterAll(async () => {
        if (dataSource?.isInitialized) await dataSource.destroy();
    });

    // Same rows sign-up creates: profile, library and level.
    async function createUser() {
        const userId = randomUUID();
        await dataSource.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [userId, `user_${userId.slice(0, 8)}`],
        );
        await dataSource.query("INSERT INTO library (userId) VALUES (?)", [
            userId,
        ]);
        await levels.findOneOrCreateByUserId(userId);
        return userId;
    }

    const levelOf = (userId: string) =>
        dataSource.getRepository(UserLevel).findOneByOrFail({ userId });

    it("keeps both of two concurrent grants", async () => {
        const userId = await createUser();
        const grant = () =>
            dataSource.transaction((manager) =>
                levels.registerLevelExpIncreaseActivity(
                    userId,
                    LevelIncreaseActivities.GAME_FINISHED,
                    manager,
                ),
            );

        await Promise.all([grant(), grant()]);

        expect((await levelOf(userId)).currentLevelExp).toBe(60);
    });

    it("pays review XP once per game, even after a delete", async () => {
        const userId = await createUser();
        const entryId = randomUUID();
        await dataSource.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, 1, ?, 'planned')",
            [entryId, userId],
        );
        const queue = {
            register: jest.fn(),
            addTrackingJob: jest.fn(),
            enqueueEvaluation: jest.fn(),
        };
        const reviews = new ReviewsService(
            dataSource.getRepository(Review),
            queue as any,
            {
                findOneByUserIdAndGameIdOrFail: async () => ({ id: entryId }),
            } as any,
            queue as any,
            levels,
            { enqueue: jest.fn() } as any,
        );

        await reviews.createOrUpdate(userId, { gameId: 1, rating: 4 });
        const review = await dataSource
            .getRepository(Review)
            .findOneByOrFail({ profileUserId: userId });
        await reviews.delete(userId, review.id);
        await reviews.createOrUpdate(userId, { gameId: 1, rating: 5 });

        expect((await levelOf(userId)).currentLevelExp).toBe(75);
    });
});
