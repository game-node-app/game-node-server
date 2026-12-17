import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { ReviewsService } from "./reviews.service";
import { Capture } from "../captures/entities/capture.entity";
import {
    CaptureProcessingStatus,
    CaptureVisibility,
} from "../captures/captures.constants";
import { hasReviewHtmlContent } from "./review-feed-hydration";
import { CreateReviewDto } from "./dto/create-review.dto";
import { ContentTranslationSourceType } from "../translation/translation.registry";
import {
    decodeReviewFeedCursor,
    decodeReviewRatingCursor,
    encodeReviewFeedCursor,
    encodeReviewRatingCursor,
} from "./review-feed-cursor";
import { GameReviewsFeedSort } from "./dto/find-game-reviews-feed.dto";
import { ProfileReviewsFeedSort } from "./dto/find-profile-reviews-feed.dto";
import { StatisticsSourceType } from "../statistics/statistics.constants";
import { StatisticsRankingMode } from "../statistics/dto/statistics-api.dto";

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

function makeFeedQueryBuilder({
    entities = [],
    raw = [],
    rawMany = [],
}: {
    entities?: any[];
    raw?: any[];
    rawMany?: any[];
}) {
    const qb: any = {
        wheres: [] as string[],
        params: {} as Record<string, unknown>,
        orders: [] as string[],
        limitValue: undefined as number | undefined,
        getRawMany: jest.fn(async () => rawMany),
        getRawAndEntities: jest.fn(async () => ({ entities, raw })),
        getMany: jest.fn(async () => entities),
    };
    for (const method of [
        "leftJoinAndSelect",
        "addSelect",
        "select",
        "groupBy",
        "addGroupBy",
        "where",
        "andWhere",
        "orderBy",
        "addOrderBy",
        "limit",
    ]) {
        qb[method] = jest.fn((...args: any[]) => {
            if (method === "where" || method === "andWhere") {
                qb.wheres.push(String(args[0]));
                if (args[1] && typeof args[1] === "object") {
                    Object.assign(qb.params, args[1]);
                }
            } else if (method === "orderBy" || method === "addOrderBy") {
                qb.orders.push(`${args[0]} ${args[1]}`);
            } else if (method === "limit") {
                qb.limitValue = args[0];
            }
            return qb;
        });
    }
    return qb;
}

function feedFixture(
    options: {
        entities?: any[];
        raw?: any[];
        ownReviewEntity?: any;
        ratings?: any[];
        coverRows?: any[];
        rankingItems?: any[];
    } = {},
) {
    const queryBuilders: any[] = [];
    const repository = {
        findOne: jest.fn(async () => options.ownReviewEntity ?? null),
        find: jest.fn(async () => options.ratings ?? []),
        createQueryBuilder: jest.fn(() => {
            const qb = makeFeedQueryBuilder({
                entities: options.entities ?? [],
                raw: options.raw ?? [],
            });
            queryBuilders.push(qb);
            return qb;
        }),
        manager: {
            query: jest.fn(async (sql: string) => {
                if (typeof sql === "string" && sql.includes("bucketRank")) {
                    return options.coverRows ?? [];
                }
                return [];
            }),
            createQueryBuilder: jest.fn(),
        },
    };
    const statisticsRankingService = {
        findRankings: jest.fn(async () => ({
            items: options.rankingItems ?? [],
        })),
    };
    const service = new ReviewsService(
        repository as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { enqueue: jest.fn() } as any,
        undefined,
        undefined,
        undefined,
        statisticsRankingService as any,
    );
    const getScore = jest.fn(async () => ({
        median: 4,
        distribution: { "1": 0, "2": 0, "3": 0, "4": 1, "5": 0, total: 1 },
    }));
    (service as any).getScore = getScore;
    const hydrateFeedItems = jest.fn(async (reviews: any[]) =>
        reviews.map((review) => ({
            id: review.id,
            rating: review.rating,
            gameId: review.gameId,
            profileUserId: review.profileUserId,
        })),
    );
    (service as any).hydrateFeedItems = hydrateFeedItems;
    const loadFeedViewer = jest.fn(async (viewerUserId?: string) =>
        viewerUserId ? { preferredPlatformIds: [7] } : null,
    );
    (service as any).loadFeedViewer = loadFeedViewer;
    const getProfileReviewsSummary = jest.fn(async () => ({
        total: 3,
        median: 4,
        buckets: [],
    }));
    (service as any).getProfileReviewsSummary = getProfileReviewsSummary;
    return {
        service,
        repository,
        statisticsRankingService,
        queryBuilders,
        getScore,
        hydrateFeedItems,
        loadFeedViewer,
        getProfileReviewsSummary,
    };
}

describe("review feed median", () => {
    function medianService() {
        const repository = {
            find: jest.fn(async () => []),
            createQueryBuilder: jest.fn(),
            manager: {},
        };
        return new ReviewsService(
            repository as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { enqueue: jest.fn() } as any,
        );
    }

    test("handles empty, single, odd and even score lists", () => {
        const service = medianService();
        const median = (scores: number[]) =>
            (service as any).getScoresMedian(scores);

        expect(median([])).toBe(0);
        expect(median([4])).toBe(4);
        expect(median([2, 5, 4])).toBe(4);
        expect(median([2, 5, 4, 1])).toBe(3);
        expect(median([5, 4])).toBe(4.5);
    });
});

describe("findGameFeed", () => {
    const rawRow = (id: string, createdAt: string) => ({
        review_id: id,
        review_feed_created_at: createdAt,
    });

    test("applies the integer rating ceiling filter, content filter, own-review exclusion and first-page extras", async () => {
        const ownEntity = {
            id: "own-1",
            rating: 5,
            gameId: 10,
            profileUserId: "viewer-1",
        };
        const pageEntity = {
            id: "r1",
            rating: 3.5,
            gameId: 10,
            profileUserId: "author-1",
        };
        const { service, queryBuilders, hydrateFeedItems, getScore } =
            feedFixture({
                entities: [pageEntity],
                raw: [rawRow("r1", "2026-12-15 10:00:00.000000")],
                ownReviewEntity: ownEntity,
            });

        const result = await service.findGameFeed(
            10,
            {
                sort: GameReviewsFeedSort.RECENT,
                rating: 4,
                withContent: true,
                limit: 20,
            },
            "viewer-1",
        );

        expect(queryBuilders).toHaveLength(1);
        const qb = queryBuilders[0];
        const whereSql = qb.wheres.join("\n");
        expect(whereSql).toContain("review.gameId = :gameId");
        expect(qb.params.gameId).toBe(10);
        expect(whereSql).toContain("review.profileUserId <> :feedViewerId");
        expect(qb.params.feedViewerId).toBe("viewer-1");
        expect(whereSql).toContain(
            "review.rating > :gameRatingLow AND review.rating <= :gameRatingHigh",
        );
        expect(qb.params.gameRatingLow).toBe(3);
        expect(qb.params.gameRatingHigh).toBe(4);
        expect(whereSql).toContain("REGEXP");
        expect(qb.orders).toEqual(["review.createdAt DESC", "review.id DESC"]);
        expect(qb.limitValue).toBe(21);
        expect(getScore).toHaveBeenCalledWith(10);
        expect(hydrateFeedItems).toHaveBeenCalledWith([ownEntity], "viewer-1");
        expect(result.data).toEqual([
            {
                id: "r1",
                rating: 3.5,
                gameId: 10,
                profileUserId: "author-1",
            },
        ]);
        expect(result.score).toEqual({
            median: 4,
            distribution: { "1": 0, "2": 0, "3": 0, "4": 1, "5": 0, total: 1 },
        });
        expect(result.ownReview).toEqual({
            id: "own-1",
            rating: 5,
            gameId: 10,
            profileUserId: "viewer-1",
        });
        expect(result.nextCursor).toBeNull();
        expect(result.hasNextPage).toBe(false);
    });

    test("returns a keyset next cursor for recent mode and skips first-page extras after the first page", async () => {
        const entities = [
            { id: "r3", rating: 4, gameId: 10, profileUserId: "a" },
            { id: "r2", rating: 3, gameId: 10, profileUserId: "b" },
            { id: "r1", rating: 2, gameId: 10, profileUserId: "c" },
        ];
        const { service, queryBuilders, getScore } = feedFixture({
            entities,
            raw: [
                rawRow("r3", "2026-12-15 09:00:00.000000"),
                rawRow("r2", "2026-12-15 08:00:00.000000"),
                rawRow("r1", "2026-12-15 07:00:00.000000"),
            ],
        });

        const result = await service.findGameFeed(10, {
            sort: GameReviewsFeedSort.RECENT,
            limit: 2,
            cursor: encodeReviewFeedCursor({
                createdAt: "2026-12-15 10:00:00.000000",
                id: "r4",
            }),
        });

        const qb = queryBuilders[0];
        expect(qb.wheres.join("\n")).toContain(
            "review.createdAt <= :cursorCreatedAt",
        );
        expect(qb.params.cursorCreatedAt).toBe("2026-12-15 10:00:00.000000");
        expect(qb.params.cursorId).toBe("r4");
        expect(result.data).toHaveLength(2);
        expect(result.hasNextPage).toBe(true);
        expect(result.score).toBeNull();
        expect(result.ownReview).toBeNull();
        expect(getScore).not.toHaveBeenCalled();
        expect(decodeReviewFeedCursor(result.nextCursor!)).toEqual({
            createdAt: "2026-12-15 08:00:00.000000",
            id: "r2",
        });
    });

    test("orders by rating and paginates with the rating keyset cursor", async () => {
        const entities = [
            { id: "r3", rating: 4.5, gameId: 10, profileUserId: "a" },
            { id: "r2", rating: 4, gameId: 10, profileUserId: "b" },
            { id: "r1", rating: 3.5, gameId: 10, profileUserId: "c" },
        ];
        const { service, queryBuilders, getScore } = feedFixture({
            entities,
            raw: [
                rawRow("r3", "2026-12-15 09:00:00.000000"),
                rawRow("r2", "2026-12-15 08:00:00.000000"),
                rawRow("r1", "2026-12-15 07:00:00.000000"),
            ],
            ownReviewEntity: {
                id: "own",
                rating: 5,
                gameId: 10,
                profileUserId: "viewer",
            },
        });

        const result = await service.findGameFeed(
            10,
            {
                sort: GameReviewsFeedSort.RATING,
                limit: 2,
                cursor: encodeReviewRatingCursor({
                    rating: 4.5,
                    createdAt: "2026-12-15 10:00:00.000000",
                    id: "r4",
                }),
            },
            "viewer",
        );

        const qb = queryBuilders[0];
        expect(qb.wheres.join("\n")).toContain(
            "ROUND(review.rating, 4) < ROUND(:cursorRating, 4)",
        );
        expect(qb.params.cursorRating).toBe(4.5);
        expect(qb.params.cursorCreatedAt).toBe("2026-12-15 10:00:00.000000");
        expect(qb.params.cursorId).toBe("r4");
        expect(qb.orders).toEqual([
            "review_feed_sort_rating DESC",
            "review.createdAt DESC",
            "review.id DESC",
        ]);
        expect(result.hasNextPage).toBe(true);
        expect(result.score).toBeNull();
        expect(result.ownReview).toBeNull();
        expect(getScore).not.toHaveBeenCalled();
        expect(decodeReviewRatingCursor(result.nextCursor!)).toEqual({
            rating: 4,
            createdAt: "2026-12-15 08:00:00.000000",
            id: "r2",
        });
    });

    test("loads first-page extras with rating sort as well", async () => {
        const { service } = feedFixture({
            entities: [{ id: "r1", rating: 4, gameId: 10, profileUserId: "a" }],
            raw: [rawRow("r1", "2026-12-15 07:00:00.000000")],
            ownReviewEntity: {
                id: "own",
                rating: 5,
                gameId: 10,
                profileUserId: "viewer",
            },
        });

        const result = await service.findGameFeed(
            10,
            { sort: GameReviewsFeedSort.RATING, limit: 20 },
            "viewer",
        );

        expect(result.score).toBeTruthy();
        expect(result.ownReview?.id).toBe("own");
        expect(result.hasNextPage).toBe(false);
        expect(result.nextCursor).toBeNull();
    });

    test("uses game-scoped rankings for trending and returns no cursor", async () => {
        const entities = [
            { id: "r1", rating: 4, gameId: 10, profileUserId: "a" },
            { id: "r2", rating: 5, gameId: 10, profileUserId: "b" },
            { id: "r3", rating: 3, gameId: 10, profileUserId: "c" },
        ];
        const { service, queryBuilders, statisticsRankingService } =
            feedFixture({
                entities,
                rankingItems: [
                    { sourceId: "r2" },
                    { sourceId: "r1" },
                    { sourceId: "r3" },
                ],
                ownReviewEntity: {
                    id: "own",
                    rating: 5,
                    gameId: 10,
                    profileUserId: "viewer",
                },
            });

        const result = await service.findGameFeed(
            10,
            { sort: GameReviewsFeedSort.TRENDING, rating: 4, limit: 2 },
            "viewer",
        );

        expect(statisticsRankingService.findRankings).toHaveBeenCalledWith(
            "viewer",
            {
                sourceType: StatisticsSourceType.REVIEW,
                mode: StatisticsRankingMode.POPULAR,
                period: "all",
                gameId: 10,
                excludeOwn: true,
                offset: 0,
                limit: 50,
            },
        );
        const qb = queryBuilders[0];
        const whereSql = qb.wheres.join("\n");
        expect(whereSql).toContain("review.id IN (:...rankedIds)");
        expect(qb.params.rankedIds).toEqual(["r2", "r1", "r3"]);
        expect(whereSql).toContain(
            "review.rating > :gameRatingLow AND review.rating <= :gameRatingHigh",
        );
        expect(whereSql).toContain("review.profileUserId <> :feedViewerId");
        expect(result.data.map((item) => item.id)).toEqual(["r2", "r1"]);
        expect(result.nextCursor).toBeNull();
        expect(result.hasNextPage).toBe(false);
        expect(result.score).toBeTruthy();
        expect(result.ownReview?.id).toBe("own");
    });

    test("falls back to recent reviews when trending has no ranked ids", async () => {
        const entities = [
            { id: "r1", rating: 4, gameId: 10, profileUserId: "a" },
            { id: "r2", rating: 5, gameId: 10, profileUserId: "b" },
        ];
        const { service, queryBuilders, statisticsRankingService } =
            feedFixture({ entities, rankingItems: [] });

        const result = await service.findGameFeed(10, {
            sort: GameReviewsFeedSort.TRENDING,
            withContent: true,
            limit: 20,
        });

        expect(statisticsRankingService.findRankings).toHaveBeenCalledWith(
            undefined,
            expect.objectContaining({
                gameId: 10,
                excludeOwn: false,
                limit: 50,
            }),
        );
        const qb = queryBuilders[0];
        expect(qb.wheres.join("\n")).toContain("REGEXP");
        expect(qb.orders).toEqual(["review.createdAt DESC", "review.id DESC"]);
        expect(qb.limitValue).toBe(20);
        expect(result.data.map((item) => item.id)).toEqual(["r1", "r2"]);
        expect(result.nextCursor).toBeNull();
        expect(result.hasNextPage).toBe(false);
    });

    test("tops up filtered trending from recent matching reviews when ranked matches fall short", async () => {
        const { service, queryBuilders } = feedFixture({
            entities: [],
            rankingItems: [{ sourceId: "r-ranked-other-rating" }],
        });

        const qbSequence = [
            [],
            [
                {
                    id: "r-recent-match",
                    rating: 4,
                    gameId: 10,
                    profileUserId: "a",
                },
            ],
        ];
        const origCreate = (service as any).reviewsRepository
            .createQueryBuilder;
        let idx = 0;
        (service as any).reviewsRepository.createQueryBuilder = jest.fn(() => {
            const qb = origCreate();
            const batch = qbSequence[idx++] ?? [];
            qb.getMany = jest.fn(async () => batch);
            return qb;
        });

        const result = await service.findGameFeed(10, {
            sort: GameReviewsFeedSort.TRENDING,
            rating: 4,
            limit: 10,
        });

        expect(queryBuilders).toHaveLength(2);
        expect(queryBuilders[1].orders).toEqual([
            "review.createdAt DESC",
            "review.id DESC",
        ]);
        expect(queryBuilders[1].limitValue).toBe(10);
        expect(result.data.map((item) => item.id)).toEqual(["r-recent-match"]);
    });

    test("falls back to recent reviews when the ranking service is unavailable", async () => {
        const entities = [
            { id: "r1", rating: 4, gameId: 10, profileUserId: "a" },
        ];
        const { service, queryBuilders } = feedFixture({ entities });
        (service as any).statisticsRankingService = undefined;

        const result = await service.findGameFeed(10, {
            sort: GameReviewsFeedSort.TRENDING,
            limit: 20,
        });

        expect(queryBuilders[0].orders).toEqual([
            "review.createdAt DESC",
            "review.id DESC",
        ]);
        expect(result.data.map((item) => item.id)).toEqual(["r1"]);
        expect(result.nextCursor).toBeNull();
        expect(result.hasNextPage).toBe(false);
    });
});

describe("findProfileFeed", () => {
    const rawRow = (id: string, createdAt: string) => ({
        review_id: id,
        review_feed_created_at: createdAt,
    });

    test("filters by profile and half-star rating range and loads first-page summary and viewer", async () => {
        const entities = [
            { id: "r1", rating: 4.5, gameId: 10, profileUserId: "author" },
        ];
        const {
            service,
            queryBuilders,
            getProfileReviewsSummary,
            loadFeedViewer,
        } = feedFixture({
            entities,
            raw: [rawRow("r1", "2026-12-15 07:00:00.000000")],
        });

        const result = await service.findProfileFeed(
            "author",
            {
                sort: ProfileReviewsFeedSort.RECENT,
                rating: 4.5,
                withContent: true,
                limit: 20,
            },
            "viewer",
        );

        const qb = queryBuilders[0];
        const whereSql = qb.wheres.join("\n");
        expect(whereSql).toContain("review.profileUserId = :profileUserId");
        expect(qb.params.profileUserId).toBe("author");
        expect(whereSql).toContain(
            "review.rating >= :feedRatingLow AND review.rating < :feedRatingHigh",
        );
        expect(qb.params.feedRatingLow).toBe(4.25);
        expect(qb.params.feedRatingHigh).toBe(4.75);
        expect(whereSql).toContain("REGEXP");
        expect(whereSql).not.toContain("feedViewerId");
        expect(qb.orders).toEqual(["review.createdAt DESC", "review.id DESC"]);
        expect(qb.limitValue).toBe(21);
        expect(getProfileReviewsSummary).toHaveBeenCalledWith("author");
        expect(loadFeedViewer).toHaveBeenCalledWith("viewer");
        expect(result.data).toEqual([
            {
                id: "r1",
                rating: 4.5,
                gameId: 10,
                profileUserId: "author",
            },
        ]);
        expect(result.summary).toEqual({ total: 3, median: 4, buckets: [] });
        expect(result.viewer).toEqual({ preferredPlatformIds: [7] });
        expect(result.nextCursor).toBeNull();
        expect(result.hasNextPage).toBe(false);
    });

    test("paginates recent mode with a cursor and skips summary/viewer after the first page", async () => {
        const entities = [
            { id: "r3", rating: 4, gameId: 10, profileUserId: "author" },
            { id: "r2", rating: 3, gameId: 10, profileUserId: "author" },
            { id: "r1", rating: 2, gameId: 10, profileUserId: "author" },
        ];
        const {
            service,
            queryBuilders,
            getProfileReviewsSummary,
            loadFeedViewer,
        } = feedFixture({
            entities,
            raw: [
                rawRow("r3", "2026-12-15 09:00:00.000000"),
                rawRow("r2", "2026-12-15 08:00:00.000000"),
                rawRow("r1", "2026-12-15 07:00:00.000000"),
            ],
        });

        const result = await service.findProfileFeed(
            "author",
            {
                sort: ProfileReviewsFeedSort.RECENT,
                limit: 2,
                cursor: encodeReviewFeedCursor({
                    createdAt: "2026-12-15 10:00:00.000000",
                    id: "r4",
                }),
            },
            "viewer",
        );

        const qb = queryBuilders[0];
        expect(qb.params.cursorCreatedAt).toBe("2026-12-15 10:00:00.000000");
        expect(qb.params.cursorId).toBe("r4");
        expect(result.data).toHaveLength(2);
        expect(result.hasNextPage).toBe(true);
        expect(result.summary).toBeNull();
        expect(result.viewer).toBeNull();
        expect(getProfileReviewsSummary).not.toHaveBeenCalled();
        expect(loadFeedViewer).not.toHaveBeenCalled();
        expect(decodeReviewFeedCursor(result.nextCursor!)).toEqual({
            createdAt: "2026-12-15 08:00:00.000000",
            id: "r2",
        });
    });

    test("orders by rating and paginates with a rating cursor", async () => {
        const entities = [
            { id: "r3", rating: 5, gameId: 10, profileUserId: "author" },
            { id: "r2", rating: 4.5, gameId: 10, profileUserId: "author" },
            { id: "r1", rating: 4, gameId: 10, profileUserId: "author" },
        ];
        const { service, queryBuilders } = feedFixture({
            entities,
            raw: [
                rawRow("r3", "2026-12-15 09:00:00.000000"),
                rawRow("r2", "2026-12-15 08:00:00.000000"),
                rawRow("r1", "2026-12-15 07:00:00.000000"),
            ],
        });

        const result = await service.findProfileFeed("author", {
            sort: ProfileReviewsFeedSort.RATING,
            limit: 2,
            cursor: encodeReviewRatingCursor({
                rating: 5,
                createdAt: "2026-12-15 10:00:00.000000",
                id: "r4",
            }),
        });

        const qb = queryBuilders[0];
        expect(qb.wheres.join("\n")).toContain(
            "ROUND(review.rating, 4) < ROUND(:cursorRating, 4)",
        );
        expect(qb.params.cursorRating).toBe(5);
        expect(qb.params.cursorCreatedAt).toBe("2026-12-15 10:00:00.000000");
        expect(qb.params.cursorId).toBe("r4");
        expect(qb.orders).toEqual([
            "review_feed_sort_rating DESC",
            "review.createdAt DESC",
            "review.id DESC",
        ]);
        expect(result.hasNextPage).toBe(true);
        expect(result.summary).toBeNull();
        expect(result.viewer).toBeNull();
        expect(decodeReviewRatingCursor(result.nextCursor!)).toEqual({
            rating: 4.5,
            createdAt: "2026-12-15 08:00:00.000000",
            id: "r2",
        });
    });
});

describe("getProfileReviewsSummary", () => {
    test("computes total, median from positive ratings and all ten half-star buckets", async () => {
        const coverRows = [
            {
                bucket: 4.5,
                reviewId: "r1",
                profileUserId: "author",
                authorUsername: "alice",
                gameId: 10,
                gameName: "Game",
                gameSlug: "game",
                coverId: 2,
                coverImageId: "img",
                coverUrl: "url",
                coverWidth: 264,
                coverHeight: 352,
                coverAlphaChannel: 0,
                coverAnimated: 0,
            },
        ];
        const repository = {
            find: jest.fn(async () => [
                { rating: 4.5 },
                { rating: 4 },
                { rating: 2.5 },
                { rating: 0 },
            ]),
            manager: {
                query: jest.fn(async () => coverRows),
            },
        };
        const service = new ReviewsService(
            repository as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { enqueue: jest.fn() } as any,
        );

        const summary = await service.getProfileReviewsSummary("author");

        expect(repository.find).toHaveBeenCalledWith({
            where: { profileUserId: "author" },
            select: { rating: true },
        });
        const [sql, params] = (repository.manager.query as jest.Mock).mock
            .calls[0] as [string, unknown[]];
        expect(sql).toContain("r.profileUserId = ?");
        expect(sql).toContain("r.rating > 0");
        expect(sql).toContain("ROW_NUMBER() OVER");
        expect(sql).toContain("bucketRank <= 9");
        expect(params).toEqual(["author"]);
        expect(summary.total).toBe(4);
        expect(summary.median).toBe(4);
        expect(summary.buckets.map((b) => b.rating)).toEqual([
            0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5,
        ]);
        const counts = Object.fromEntries(
            summary.buckets.map((bucket) => [bucket.rating, bucket.count]),
        );
        expect(counts[2.5]).toBe(1);
        expect(counts[4]).toBe(1);
        expect(counts[4.5]).toBe(1);
        expect(counts[5]).toBe(0);
        const bucket45 = summary.buckets.find(
            (bucket) => bucket.rating === 4.5,
        )!;
        expect(bucket45.covers).toEqual([
            {
                reviewId: "r1",
                profileUserId: "author",
                username: "alice",
                game: {
                    id: 10,
                    name: "Game",
                    slug: "game",
                    cover: {
                        id: 2,
                        imageId: "img",
                        url: "url",
                        width: 264,
                        height: 352,
                        alphaChannel: false,
                        animated: false,
                    },
                },
            },
        ]);
    });

    test("returns null median and zero total when the profile has no reviews", async () => {
        const repository = {
            find: jest.fn(async () => []),
            manager: {
                query: jest.fn(async () => []),
            },
        };
        const service = new ReviewsService(
            repository as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { enqueue: jest.fn() } as any,
        );

        const summary = await service.getProfileReviewsSummary("author");

        expect(summary.total).toBe(0);
        expect(summary.median).toBeNull();
        expect(summary.buckets).toHaveLength(10);
        expect(summary.buckets.every((bucket) => bucket.count === 0)).toBe(
            true,
        );
        expect(
            summary.buckets.every((bucket) => bucket.covers.length === 0),
        ).toBe(true);
    });
});

describe("review capture blocks", () => {
    const capId = (n: number) =>
        `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const marker = (...ids: string[]) =>
        `<div data-review-captures="${ids.join(",")}"></div>`;
    const contentWith = (...blocks: string[][]) =>
        `<p>Review</p>${blocks.map((ids) => marker(...ids)).join("")}`;

    function capture(overrides: Record<string, unknown> = {}) {
        return {
            id: capId(1),
            profileUserId: "user",
            processingStatus: CaptureProcessingStatus.READY,
            visibility: CaptureVisibility.PUBLIC,
            ...overrides,
        };
    }

    function captureTransactionFixture(
        options: {
            existing?: any;
            captures?: any[];
            reviewedBefore?: boolean;
            withCapturesService?: boolean;
        } = {},
    ) {
        const events: string[] = [];
        const captures = options.captures ?? [];
        const reviewSaves: any[] = [];
        const reviewUpdates: Array<{ id: string; patch: any }> = [];
        const reviewCaptureDeletes: any[] = [];
        const reviewCaptureSaves: any[] = [];
        const captureUpdates: Array<{ criteria: any; patch: any }> = [];
        const captureFind = jest.fn(async () => captures);
        const captureRepository = {
            find: captureFind,
            update: jest.fn(async (criteria: any, patch: any) => {
                captureUpdates.push({ criteria, patch });
                events.push("captureUpdated");
                return { affected: 1 };
            }),
        };
        const reviewCaptureRepository = {
            delete: jest.fn(async (criteria: any) => {
                reviewCaptureDeletes.push(criteria);
                events.push("captureLinksCleared");
                return { affected: 1 };
            }),
            create: jest.fn((value: any) => value),
            save: jest.fn(async (rows: any) => {
                reviewCaptureSaves.push(
                    ...(Array.isArray(rows) ? rows : [rows]),
                );
                events.push("captureLinksSaved");
                return rows;
            }),
        };
        const reviewRepository = {
            save: jest.fn(async (review: any) => {
                reviewSaves.push(review);
                events.push("inserted");
                return { ...review, id: "review" };
            }),
            update: jest.fn(async (id: string, patch: any) => {
                reviewUpdates.push({ id, patch });
                events.push("updated");
                return { affected: 1 };
            }),
        };
        const historyInsert: any = {
            insert: () => historyInsert,
            into: () => historyInsert,
            values: () => historyInsert,
            orIgnore: () => historyInsert,
            updateEntity: () => historyInsert,
            execute: async () => ({
                raw: { affectedRows: options.reviewedBefore ? 0 : 1 },
            }),
        };
        const manager = {
            queryRunner: { isTransactionActive: true },
            connection: { options: {} },
            query: async () => ({ insertId: 1 }),
            createQueryBuilder: () => historyInsert,
            getRepository: jest.fn((entity: unknown) => {
                if (entity === Capture) return captureRepository;
                if (
                    (entity as { name?: string } | undefined)?.name ===
                    "ReviewCapture"
                ) {
                    return reviewCaptureRepository;
                }
                return reviewRepository;
            }),
        };
        const repository = {
            findOne: jest.fn().mockResolvedValue(options.existing ?? null),
            merge: jest.fn((review, input) => Object.assign(review, input)),
            update: jest.fn(async (id: string, patch: any) => {
                events.push("updated");
                reviewUpdates.push({ id, patch });
            }),
            create: jest.fn((review) => review),
            manager: {
                transaction: jest.fn(
                    async (action: (manager: any) => Promise<any>) => {
                        const result = await action(manager);
                        events.push("committed");
                        return result;
                    },
                ),
            },
        };
        const levels = { registerLevelExpIncreaseActivity: jest.fn() };
        const guildQueue = {
            enqueueEvaluation: jest.fn(() => {
                events.push("enqueued");
                return Promise.resolve();
            }),
        };
        const contentTranslation = { enqueue: jest.fn(async () => undefined) };
        const capturesService = options.withCapturesService
            ? {
                  hydrateCaptures: jest.fn(async (entities: any[]) =>
                      entities.map((entity) => ({
                          id: entity.id,
                          profileUserId: entity.profileUserId,
                          visibility: entity.visibility,
                          processingStatus: entity.processingStatus,
                      })),
                  ),
              }
            : undefined;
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
            undefined,
            undefined,
            capturesService as any,
        );
        return {
            service,
            repository,
            manager,
            capturesService,
            captureRepository,
            reviewCaptureRepository,
            reviewRepository,
            events,
            captureFind,
            reviewSaves,
            reviewUpdates,
            reviewCaptureDeletes,
            reviewCaptureSaves,
            captureUpdates,
            guildQueue,
            contentTranslation,
            levels,
        };
    }

    test("creates a review and links owned ready/processing captures in content order inside the transaction", async () => {
        const ready = capture({
            id: capId(1),
            visibility: CaptureVisibility.PUBLIC,
        });
        const processing = capture({
            id: capId(2),
            processingStatus: CaptureProcessingStatus.PROCESSING,
            visibility: CaptureVisibility.PRIVATE,
        });
        const failed = capture({
            id: capId(3),
            processingStatus: CaptureProcessingStatus.FAILED,
            visibility: CaptureVisibility.PRIVATE,
        });
        const fixture = captureTransactionFixture({
            captures: [failed, processing, ready],
        });

        await fixture.service.createOrUpdate("user", {
            gameId: 1,
            rating: 5,
            content: contentWith([capId(3), capId(2), capId(1)], [capId(99)]),
        } as any);

        expect(fixture.events).toEqual([
            "inserted",
            "captureLinksCleared",
            "captureLinksSaved",
            "captureUpdated",
            "committed",
            "enqueued",
        ]);
        expect(fixture.reviewCaptureDeletes).toEqual([{ reviewId: "review" }]);
        expect(fixture.reviewCaptureSaves).toEqual([
            { reviewId: "review", captureId: capId(2), position: 0 },
            { reviewId: "review", captureId: capId(1), position: 1 },
        ]);
        expect(fixture.captureUpdates).toHaveLength(1);
        expect(fixture.captureUpdates[0].patch).toEqual({
            visibility: CaptureVisibility.PUBLIC,
        });
        expect(fixture.contentTranslation.enqueue).toHaveBeenCalled();
    });

    test("rejects another user's capture with 400 before saving or promoting anything", async () => {
        const foreign = capture({
            id: capId(1),
            profileUserId: "someone-else",
            visibility: CaptureVisibility.PRIVATE,
        });
        const fixture = captureTransactionFixture({ captures: [foreign] });

        await expect(
            fixture.service.createOrUpdate("user", {
                gameId: 1,
                rating: 5,
                content: contentWith([capId(1)]),
            } as any),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(fixture.reviewSaves).toHaveLength(0);
        expect(fixture.captureUpdates).toHaveLength(0);
        expect(fixture.events).not.toContain("committed");
    });

    test("rejects malformed markers before touching the database", async () => {
        const fixture = captureTransactionFixture();
        const cases = [
            `<div data-review-captures=""></div>`,
            marker(capId(1), capId(2), capId(3), capId(4)),
        ];
        for (const content of cases) {
            await expect(
                fixture.service.createOrUpdate("user", {
                    gameId: 1,
                    rating: 5,
                    content,
                } as any),
            ).rejects.toBeInstanceOf(BadRequestException);
        }
        const duplicate = contentWith([capId(1), capId(2)], [capId(2)]);
        await expect(
            fixture.service.createOrUpdate("user", {
                gameId: 1,
                rating: 5,
                content: duplicate,
            } as any),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(fixture.repository.manager.transaction).not.toHaveBeenCalled();
    });

    test("sanitizes stored HTML on write while preserving capture markers", async () => {
        const fixture = captureTransactionFixture({
            captures: [capture({ id: capId(1) })],
        });
        const raw = `<p>Hi</p><script>alert(1)</script><a href="javascript:alert(1)" onclick="evil()">bad</a><img src="x" onerror="alert(1)"><div data-review-captures="${capId(1)}"></div><div onclick="evil()">plain</div>`;

        await fixture.service.createOrUpdate("user", {
            gameId: 1,
            rating: 5,
            content: raw,
        } as any);

        const savedContent = fixture.reviewSaves[0]?.content as string;
        expect(savedContent).toContain(
            `<div data-review-captures="${capId(1)}"></div>`,
        );
        expect(savedContent).not.toContain("script");
        expect(savedContent).not.toContain("onerror");
        expect(savedContent).not.toContain("onclick");
        expect(savedContent).not.toContain("javascript:");
        expect(savedContent).not.toContain("<img");
        expect(savedContent).toContain("<p>Hi</p>");
        expect(savedContent).toContain("<a>bad</a>");
        expect(savedContent).toContain("<div>plain</div>");
        expect(fixture.reviewCaptureSaves).toEqual([
            { reviewId: "review", captureId: capId(1), position: 0 },
        ]);
    });

    test("rejects more than ten total capture references", async () => {
        const fixture = captureTransactionFixture();
        const ids = Array.from({ length: 11 }, (_, index) => capId(index + 1));
        const content = [
            marker(ids[0], ids[1], ids[2]),
            marker(ids[3], ids[4], ids[5]),
            marker(ids[6], ids[7], ids[8]),
            marker(ids[9], ids[10]),
        ].join("");

        await expect(
            fixture.service.createOrUpdate("user", {
                gameId: 1,
                rating: 5,
                content,
            } as any),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(fixture.repository.manager.transaction).not.toHaveBeenCalled();
    });

    test("updates an existing review with markers inside a transaction, replacing links and promoting visibility", async () => {
        const existing = {
            id: "review",
            rating: 3,
            content: "<p>old</p>",
            profileUserId: "user",
        };
        const privateReady = capture({
            id: capId(1),
            visibility: CaptureVisibility.FOLLOWERS,
        });
        const ready = capture({ id: capId(2) });
        const fixture = captureTransactionFixture({
            existing,
            captures: [ready, privateReady],
        });

        await fixture.service.createOrUpdate("user", {
            gameId: 1,
            rating: 5,
            content: contentWith([capId(2), capId(1)]),
        } as any);

        expect(fixture.events).toEqual([
            "updated",
            "captureLinksCleared",
            "captureLinksSaved",
            "captureUpdated",
            "committed",
            "enqueued",
        ]);
        expect(fixture.repository.update).not.toHaveBeenCalled();
        expect(fixture.reviewUpdates).toEqual([
            {
                id: "review",
                patch: {
                    content: contentWith([capId(2), capId(1)]),
                    rating: 5,
                },
            },
        ]);
        expect(fixture.reviewCaptureDeletes).toEqual([{ reviewId: "review" }]);
        expect(fixture.reviewCaptureSaves).toEqual([
            { reviewId: "review", captureId: capId(2), position: 0 },
            { reviewId: "review", captureId: capId(1), position: 1 },
        ]);
        expect(fixture.captureUpdates[0].patch).toEqual({
            visibility: CaptureVisibility.PUBLIC,
        });
    });

    test("clears old links when an update removes all capture markers", async () => {
        const existing = {
            id: "review",
            rating: 3,
            content: contentWith([capId(1)]),
            profileUserId: "user",
        };
        const fixture = captureTransactionFixture({ existing });

        await fixture.service.createOrUpdate("user", {
            gameId: 1,
            rating: 4,
            content: "<p>no captures now</p>",
        } as any);

        expect(fixture.events).toEqual([
            "updated",
            "captureLinksCleared",
            "committed",
            "enqueued",
        ]);
        expect(fixture.reviewCaptureDeletes).toEqual([{ reviewId: "review" }]);
        expect(fixture.reviewCaptureSaves).toEqual([]);
        expect(fixture.captureUpdates).toEqual([]);
    });

    test("loads the existing review with a lightweight select during save", async () => {
        const existing = {
            id: "review",
            rating: 3,
            content: "<p>old</p>",
            profileUserId: "user",
        };
        const fixture = captureTransactionFixture({ existing });

        await fixture.service.createOrUpdate("user", {
            gameId: 1,
            rating: 4,
            content: "<p>new</p>",
        } as any);

        expect(fixture.repository.findOne).toHaveBeenCalledWith({
            where: { profileUserId: "user", gameId: 1 },
            select: { id: true, content: true, rating: true },
        });
        expect(fixture.captureFind).not.toHaveBeenCalled();
    });

    test("keeps the fast update path for content without markers", async () => {
        const existing = {
            id: "review",
            rating: 3,
            content: "<p>old</p>",
            profileUserId: "user",
        };
        const fixture = captureTransactionFixture({ existing });

        await fixture.service.createOrUpdate("user", {
            gameId: 1,
            rating: 4,
            content: "<p>plain</p>",
        } as any);

        expect(fixture.events).toEqual(["updated", "enqueued"]);
        expect(fixture.repository.manager.transaction).not.toHaveBeenCalled();
    });

    test("tolerates missing and failed own captures on write", async () => {
        const failed = capture({
            id: capId(2),
            processingStatus: CaptureProcessingStatus.FAILED,
        });
        const ready = capture({ id: capId(1) });
        const fixture = captureTransactionFixture({
            captures: [failed, ready],
        });

        await fixture.service.createOrUpdate("user", {
            gameId: 1,
            rating: 5,
            content: contentWith([capId(1), capId(2), capId(3)]),
        } as any);

        expect(fixture.reviewCaptureSaves).toEqual([
            { reviewId: "review", captureId: capId(1), position: 0 },
        ]);
        expect(fixture.events).toContain("committed");
    });

    test("counts capture markers as review content", () => {
        expect(hasReviewHtmlContent(contentWith([capId(1)]))).toBe(true);
        expect(
            hasReviewHtmlContent('<p data-test="data-review-captures"></p>'),
        ).toBe(false);
        expect((ReviewsService as any).REVIEW_FEED_WITH_CONTENT_SQL).toContain(
            "data-review-captures[[:space:]]*=",
        );
    });

    test("hydrates feed captures ready, public, author-owned and in content order", async () => {
        const authorCapB = capture({ id: capId(2), profileUserId: "author-1" });
        const authorCapA = capture({ id: capId(1), profileUserId: "author-1" });
        const privateCap = capture({
            id: capId(3),
            profileUserId: "author-1",
            visibility: CaptureVisibility.PRIVATE,
        });
        const followersCap = capture({
            id: capId(4),
            profileUserId: "author-1",
            visibility: CaptureVisibility.FOLLOWERS,
        });
        const processingCap = capture({
            id: capId(5),
            profileUserId: "author-1",
            processingStatus: CaptureProcessingStatus.PROCESSING,
        });
        const otherAuthorCap = capture({
            id: capId(6),
            profileUserId: "author-2",
        });
        const captures = [
            authorCapA,
            authorCapB,
            privateCap,
            followersCap,
            processingCap,
            otherAuthorCap,
        ];
        const captureFind = jest.fn(async () => captures);
        const linkFind = jest.fn(async () => [
            { reviewId: "review-1", captureId: capId(2), position: 0 },
            { reviewId: "review-1", captureId: capId(1), position: 1 },
            { reviewId: "review-1", captureId: capId(3), position: 2 },
            { reviewId: "review-1", captureId: capId(4), position: 3 },
            { reviewId: "review-1", captureId: capId(5), position: 4 },
            { reviewId: "review-1", captureId: capId(6), position: 5 },
        ]);
        const repository = {
            findOne: jest.fn(async () => null),
            find: jest.fn(async () => []),
            createQueryBuilder: jest.fn(),
            manager: {
                query: jest.fn(async () => []),
                createQueryBuilder: jest.fn(),
                getRepository: jest.fn((entity: unknown) => {
                    if (entity === Capture) return { find: captureFind };
                    if ((entity as { name?: string })?.name === "ReviewCapture")
                        return { find: linkFind };
                    return { find: jest.fn(async () => []) };
                }),
            },
        };
        const capturesService = {
            hydrateCaptures: jest.fn(async (entities: any[]) =>
                entities.map((entity) => ({
                    id: entity.id,
                    profileUserId: entity.profileUserId,
                })),
            ),
        };
        const service = new ReviewsService(
            repository as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { enqueue: jest.fn() } as any,
            undefined,
            undefined,
            undefined,
            undefined,
            capturesService as any,
        );
        const review = {
            id: "review-1",
            content: contentWith(
                [capId(2), capId(1), capId(3)],
                [capId(4), capId(5), capId(6)],
            ),
            rating: 4,
            gameId: 10,
            profileUserId: "author-1",
            profile: { userId: "author-1", username: "rook", avatar: null },
            game: { id: 10, name: "Game", slug: "game", cover: null },
            createdAt: new Date("2026-01-01T00:00:00Z"),
            updatedAt: new Date("2026-01-01T00:00:00Z"),
        };
        const plainReview = {
            ...review,
            id: "review-2",
            content: "<p>text only</p>",
        };

        const items = await (service as any).hydrateFeedItems(
            [review, plainReview],
            "viewer-1",
        );

        expect(linkFind).toHaveBeenCalled();
        expect(captureFind).toHaveBeenCalled();
        expect(capturesService.hydrateCaptures).toHaveBeenCalledWith(
            expect.arrayContaining([authorCapA, authorCapB]),
            "viewer-1",
        );
        const hydratedArgs = capturesService.hydrateCaptures.mock
            .calls[0][0] as any[];
        expect(hydratedArgs).toHaveLength(2);
        expect(
            hydratedArgs.every(
                (entry) =>
                    entry.profileUserId === "author-1" &&
                    entry.processingStatus === CaptureProcessingStatus.READY &&
                    entry.visibility === CaptureVisibility.PUBLIC,
            ),
        ).toBe(true);
        expect(items[0].captures.map((entry: any) => entry.id)).toEqual([
            capId(2),
            capId(1),
        ]);
        expect(items[0].captureStatuses).toEqual([
            { id: capId(5), processingStatus: "processing" },
        ]);
        expect(items[1].captures).toEqual([]);
        expect(items[1].captureStatuses).toEqual([]);
    });

    test("hydrates own ready captures plus processing states in the editor", async () => {
        const publicCap = capture({
            id: capId(1),
            profileUserId: "author-1",
        });
        const privateCap = capture({
            id: capId(2),
            profileUserId: "author-1",
            visibility: CaptureVisibility.PRIVATE,
        });
        const followersCap = capture({
            id: capId(3),
            profileUserId: "author-1",
            visibility: CaptureVisibility.FOLLOWERS,
        });
        const processingCap = capture({
            id: capId(4),
            profileUserId: "author-1",
            processingStatus: CaptureProcessingStatus.PROCESSING,
        });
        const failedCap = capture({
            id: capId(5),
            profileUserId: "author-1",
            processingStatus: CaptureProcessingStatus.FAILED,
        });
        const otherCap = capture({
            id: capId(6),
            profileUserId: "author-2",
        });
        const captures = [
            otherCap,
            failedCap,
            processingCap,
            followersCap,
            privateCap,
            publicCap,
        ];
        const captureFind = jest.fn(async () => captures);
        const linkFind = jest.fn(async () => [
            { reviewId: "review-1", captureId: capId(2), position: 0 },
            { reviewId: "review-1", captureId: capId(1), position: 1 },
            { reviewId: "review-1", captureId: capId(3), position: 2 },
            { reviewId: "review-1", captureId: capId(4), position: 3 },
            { reviewId: "review-1", captureId: capId(5), position: 4 },
            { reviewId: "review-1", captureId: capId(6), position: 5 },
        ]);
        const repository = {
            findOne: jest.fn(async () => ({
                id: "review-1",
                content: contentWith(
                    [capId(2), capId(1), capId(3)],
                    [capId(4), capId(5), capId(6)],
                ),
                rating: 4,
                gameId: 10,
                profileUserId: "author-1",
            })),
            manager: {
                getRepository: jest.fn((entity: unknown) => {
                    if (entity === Capture) return { find: captureFind };
                    if ((entity as { name?: string })?.name === "ReviewCapture")
                        return { find: linkFind };
                    return { find: jest.fn(async () => []) };
                }),
            },
        };
        const capturesService = {
            hydrateCaptures: jest.fn(async (entities: any[]) =>
                entities.map((entity) => ({
                    id: entity.id,
                    visibility: entity.visibility,
                })),
            ),
            findFollowedUserIds: jest.fn(async () => new Set<string>()),
        };
        const service = new ReviewsService(
            repository as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { enqueue: jest.fn() } as any,
            undefined,
            undefined,
            undefined,
            undefined,
            capturesService as any,
        );

        const review = await service.findOneByUserIdAndGameId(
            "author-1",
            10,
            "author-1",
        );

        expect(review?.captures?.map((entry) => entry.id)).toEqual([
            capId(2),
            capId(1),
            capId(3),
        ]);
        expect(review?.captureStatuses).toEqual([
            { id: capId(4), processingStatus: "processing" },
            { id: capId(5), processingStatus: "failed" },
        ]);
        expect(capturesService.hydrateCaptures).toHaveBeenCalledWith(
            expect.arrayContaining([publicCap, privateCap, followersCap]),
            "author-1",
        );
        expect(capturesService.findFollowedUserIds).not.toHaveBeenCalled();
    });

    test("public single review only exposes captures visible to the actual viewer", async () => {
        const publicCap = capture({
            id: capId(1),
            profileUserId: "author-1",
            visibility: CaptureVisibility.PUBLIC,
        });
        const privateCap = capture({
            id: capId(2),
            profileUserId: "author-1",
            visibility: CaptureVisibility.PRIVATE,
        });
        const followersCap = capture({
            id: capId(3),
            profileUserId: "author-1",
            visibility: CaptureVisibility.FOLLOWERS,
        });
        const content = contentWith([capId(1), capId(2), capId(3)], []);
        function buildService(isFollower: boolean) {
            const repository = {
                findOne: jest.fn(async () => ({
                    id: "review-1",
                    content,
                    rating: 4,
                    gameId: 10,
                    profileUserId: "author-1",
                })),
                manager: {
                    getRepository: jest.fn((entity: unknown) => {
                        if (entity === Capture) {
                            return {
                                find: jest.fn(async () => [
                                    publicCap,
                                    privateCap,
                                    followersCap,
                                ]),
                            };
                        }
                        if (
                            (entity as { name?: string })?.name ===
                            "ReviewCapture"
                        ) {
                            return {
                                find: jest.fn(async () => [
                                    {
                                        reviewId: "review-1",
                                        captureId: capId(1),
                                        position: 0,
                                    },
                                    {
                                        reviewId: "review-1",
                                        captureId: capId(2),
                                        position: 1,
                                    },
                                    {
                                        reviewId: "review-1",
                                        captureId: capId(3),
                                        position: 2,
                                    },
                                ]),
                            };
                        }
                        return { find: jest.fn(async () => []) };
                    }),
                },
            };
            const capturesService = {
                hydrateCaptures: jest.fn(async (entities: any[]) =>
                    entities.map((entity) => ({
                        id: entity.id,
                        visibility: entity.visibility,
                    })),
                ),
                findFollowedUserIds: jest.fn(
                    async () => new Set<string>(isFollower ? ["author-1"] : []),
                ),
            };
            const service = new ReviewsService(
                repository as any,
                {} as any,
                {} as any,
                {} as any,
                {} as any,
                { enqueue: jest.fn() } as any,
                undefined,
                undefined,
                undefined,
                undefined,
                capturesService as any,
            );
            return { service, capturesService };
        }

        const anonymous = buildService(false);
        const anonymousReview =
            await anonymous.service.findOneByUserIdAndGameId("author-1", 10);
        expect(anonymousReview?.captures?.map((entry) => entry.id)).toEqual([
            capId(1),
        ]);
        expect(anonymous.capturesService.hydrateCaptures).toHaveBeenCalledWith(
            [publicCap],
            undefined,
        );
        expect(
            anonymous.capturesService.findFollowedUserIds,
        ).not.toHaveBeenCalled();

        const nonFollower = buildService(false);
        const nonFollowerReview =
            await nonFollower.service.findOneByUserIdAndGameId(
                "author-1",
                10,
                "viewer-2",
            );
        expect(nonFollowerReview?.captures?.map((entry) => entry.id)).toEqual([
            capId(1),
        ]);
        expect(
            nonFollower.capturesService.findFollowedUserIds,
        ).toHaveBeenCalledWith("viewer-2", ["author-1"]);
        expect(
            nonFollower.capturesService.hydrateCaptures,
        ).toHaveBeenCalledWith([publicCap], "viewer-2");

        const follower = buildService(true);
        const followerReview = await follower.service.findOneByUserIdAndGameId(
            "author-1",
            10,
            "viewer-3",
        );
        expect(followerReview?.captures?.map((entry) => entry.id)).toEqual([
            capId(1),
            capId(3),
        ]);
        expect(follower.capturesService.hydrateCaptures).toHaveBeenCalledWith(
            [publicCap, followersCap],
            "viewer-3",
        );
        expect(
            follower.capturesService.findFollowedUserIds,
        ).toHaveBeenCalledWith("viewer-3", ["author-1"]);
    });

    test("does not query follows for public-only captures", async () => {
        const publicCap = capture({
            id: capId(1),
            profileUserId: "author-1",
            visibility: CaptureVisibility.PUBLIC,
        });
        const repository = {
            findOne: jest.fn(async () => ({
                id: "review-1",
                content: contentWith([capId(1)]),
                rating: 4,
                gameId: 10,
                profileUserId: "author-1",
            })),
            manager: {
                getRepository: jest.fn((entity: unknown) => {
                    if (entity === Capture) {
                        return { find: jest.fn(async () => [publicCap]) };
                    }
                    if (
                        (entity as { name?: string })?.name === "ReviewCapture"
                    ) {
                        return {
                            find: jest.fn(async () => [
                                {
                                    reviewId: "review-1",
                                    captureId: capId(1),
                                    position: 0,
                                },
                            ]),
                        };
                    }
                    return { find: jest.fn(async () => []) };
                }),
            },
        };
        const capturesService = {
            hydrateCaptures: jest.fn(async (entities: any[]) =>
                entities.map((entity) => ({ id: entity.id })),
            ),
            findFollowedUserIds: jest.fn(async () => new Set<string>()),
        };
        const service = new ReviewsService(
            repository as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { enqueue: jest.fn() } as any,
            undefined,
            undefined,
            undefined,
            undefined,
            capturesService as any,
        );

        const review = await service.findOneByUserIdAndGameId(
            "author-1",
            10,
            "viewer-2",
        );

        expect(review?.captures?.map((entry) => entry.id)).toEqual([capId(1)]);
        expect(capturesService.findFollowedUserIds).not.toHaveBeenCalled();
    });

    test("does not scan or query links for marker-free HTML on read", async () => {
        const repository = {
            findOne: jest.fn(async () => ({
                id: "review-1",
                content: "<div ".repeat(4000),
                rating: 4,
                gameId: 10,
                profileUserId: "author-1",
            })),
            manager: {
                getRepository: jest.fn(),
            },
        };
        const capturesService = {
            hydrateCaptures: jest.fn(async () => []),
        };
        const service = new ReviewsService(
            repository as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { enqueue: jest.fn() } as any,
            undefined,
            undefined,
            undefined,
            undefined,
            capturesService as any,
        );

        const review = await service.findOneByUserIdAndGameId(
            "author-1",
            10,
            "author-1",
        );

        expect(review?.captures).toBeUndefined();
        expect(capturesService.hydrateCaptures).not.toHaveBeenCalled();
        expect(repository.manager.getRepository).not.toHaveBeenCalled();
    });
});
