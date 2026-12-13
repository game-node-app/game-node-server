import { ValidationPipe } from "@nestjs/common";
import { ReviewsService } from "./reviews.service";
import { CreateReviewDto } from "./dto/create-review.dto";
import { ContentTranslationSourceType } from "../translation/translation.registry";

function fixture(existing: any = null, reviewedBefore = false) {
    const events: string[] = [];
    const levels = { registerLevelExpIncreaseActivity: jest.fn() };
    const historyInsert: any = {
        insert: () => historyInsert,
        into: () => historyInsert,
        values: () => historyInsert,
        orIgnore: () => historyInsert,
        updateEntity: () => historyInsert,
        execute: async () => ({
            raw: { affectedRows: reviewedBefore ? 0 : 1 },
        }),
    };
    const repository = {
        findOne: jest.fn().mockResolvedValue(existing),
        merge: jest.fn((review, input) => Object.assign(review, input)),
        update: jest.fn(async () => {
            events.push("updated");
        }),
        create: jest.fn((review) => review),
        manager: {
            transaction: jest.fn(
                async (action: (manager: any) => Promise<any>) => {
                    const saved = await action({
                        queryRunner: { isTransactionActive: true },
                        connection: { options: {} },
                        query: async () => ({ insertId: 1 }),
                        createQueryBuilder: () => historyInsert,
                        getRepository: () => ({
                            save: async (review: any) => {
                                events.push("inserted");
                                return { ...review, id: "review" };
                            },
                        }),
                    });
                    events.push("committed");
                    return saved;
                },
            ),
        },
    };
    const guildQueue = {
        enqueueEvaluation: jest.fn(() => {
            events.push("enqueued");
            return Promise.resolve();
        }),
    };
    const contentTranslation = { enqueue: jest.fn(async () => undefined) };
    const service = new ReviewsService(
        repository as any,
        { register: jest.fn() } as any,
        {
            findOneByUserIdAndGameIdOrFail: async () => ({ id: "entry" }),
        } as any,
        { addTrackingJob: jest.fn() } as any,
        levels as any,
        contentTranslation as any,
        undefined,
        guildQueue as any,
    );
    return {
        service,
        repository,
        guildQueue,
        contentTranslation,
        events,
        levels,
    };
}

describe("guild contract evaluation hook", () => {
    test("schedules evaluation after the new review is committed", async () => {
        const { service, guildQueue, contentTranslation, events } = fixture();

        await service.createOrUpdate("user", { gameId: 1, rating: 5 });

        expect(events).toEqual(["inserted", "committed", "enqueued"]);
        expect(guildQueue.enqueueEvaluation).toHaveBeenCalledWith(
            "user",
            "review",
        );
        expect(contentTranslation.enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.REVIEW,
            "review",
        );
    });

    test("does not wait for the evaluation queue before returning", async () => {
        const { service, guildQueue, events } = fixture();
        guildQueue.enqueueEvaluation.mockReturnValue(new Promise(() => {}));

        await expect(
            service.createOrUpdate("user", { gameId: 1, rating: 5 }),
        ).resolves.toBeUndefined();

        expect(events).toContain("committed");
    });

    test("schedules evaluation after an existing review is edited", async () => {
        const { service, repository, guildQueue, contentTranslation, events } =
            fixture({
                id: "review",
                rating: 3,
                content: "<p>old</p>",
                profile: { userId: "user", avatar: null },
            });

        await service.createOrUpdate("user", {
            gameId: 1,
            rating: 5,
            content: "<p>new</p>",
        });

        expect(events).toEqual(["updated", "enqueued"]);
        expect(repository.update).toHaveBeenCalledWith("review", {
            content: "<p>new</p>",
            rating: 5,
        });
        expect(guildQueue.enqueueEvaluation).toHaveBeenCalledWith(
            "user",
            "review",
        );
        expect(contentTranslation.enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.REVIEW,
            "review",
        );
    });
});

describe("review XP", () => {
    test("is granted only for the first review of a game", async () => {
        const first = fixture();
        const again = fixture(null, true);

        await first.service.createOrUpdate("user", { gameId: 1, rating: 5 });
        await again.service.createOrUpdate("user", { gameId: 1, rating: 5 });

        expect(
            first.levels.registerLevelExpIncreaseActivity,
        ).toHaveBeenCalledTimes(1);
        expect(
            again.levels.registerLevelExpIncreaseActivity,
        ).not.toHaveBeenCalled();
    });
});

describe("review read relations", () => {
    function readFixture() {
        const repository = {
            findOne: jest.fn(async () => null),
            findAndCount: jest.fn(async () => [[], 0]),
            find: jest.fn(async () => []),
        };
        const service = new ReviewsService(
            repository as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { enqueue: jest.fn() } as any,
        );
        return { service, repository };
    }

    test("embeds the author profile and avatar on every read query", async () => {
        const { service, repository } = readFixture();
        const relations = { profile: { avatar: true } };

        await service.findOneById("review");
        await service.findOneByUserIdAndGameId("user", 1);
        await service.findAllByUserId("user");
        await service.findAllByGameId(1);
        await service.findAllByUserIdAndGameIds("user", [1]);
        await service.findAllByIdIn(["review"]);

        expect(repository.findOne).toHaveBeenCalledWith(
            expect.objectContaining({ relations }),
        );
        expect(repository.findAndCount).toHaveBeenCalledWith(
            expect.objectContaining({ relations }),
        );
        expect(repository.find).toHaveBeenCalledWith(
            expect.objectContaining({ relations }),
        );
    });
});

describe("review creation mass assignment", () => {
    test("ignores body keys that are not review fields", async () => {
        const { service, repository } = fixture();
        // Same options as the global pipe in main.ts, which keeps unknown keys.
        const dto = await new ValidationPipe({
            transform: true,
            transformOptions: { enableImplicitConversion: true },
        }).transform(
            {
                gameId: 1,
                rating: 5,
                id: "victim-review",
                profileUserId: "victim",
                createdAt: "2000-01-01",
            },
            { type: "body", metatype: CreateReviewDto },
        );

        await service.createOrUpdate("user", dto);

        const created = repository.create.mock.calls[0][0];
        expect(created).not.toHaveProperty("id");
        expect(created).not.toHaveProperty("profileUserId");
        expect(created).not.toHaveProperty("createdAt");
        expect(created.profile).toEqual({ userId: "user" });
    });
});
