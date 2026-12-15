import { HttpException, HttpStatus, Logger, Optional } from "@nestjs/common";
import { minutes } from "@nestjs/throttler";
import { CreateReviewDto } from "./dto/create-review.dto";
import { InjectRepository } from "@nestjs/typeorm";
import { Review } from "./entities/review.entity";
import { ReviewHistory } from "./entities/review-history.entity";
import { EntityManager, In, MoreThan, Repository } from "typeorm";
import { Cacheable } from "../utils/cacheable";
import { ActivitiesQueueService } from "../activities/activities-queue/activities-queue.service";
import { ActivityType } from "../activities/activities-queue/activities-queue.constants";
import { FindReviewDto } from "./dto/find-review.dto";
import { buildBaseFindOptions } from "../utils/buildBaseFindOptions";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
import { AchievementsQueueService } from "../achievements/achievements-queue/achievements-queue.service";
import { StatisticsSourceType } from "../statistics/statistics.constants";
import {
    ReviewScoreDistribution,
    ReviewScoreResponseDto,
} from "./dto/review-score-response.dto";
import {
    deactivateStatisticsContent,
    createStatisticsTarget,
} from "../statistics/statistics-target.repository";
import { LevelService } from "../level/level.service";
import { LevelIncreaseActivities } from "../level/level.constants";
import { NotificationsLifecycleService } from "../notifications/notifications-lifecycle.service";
import { GuildQueueService } from "../guild/guild-queue/guild-queue.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { ContentTranslationSourceType } from "../translation/translation.registry";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { GameCover } from "../game/game-repository/entities/game-cover.entity";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { LibraryAccessService } from "../libraries/library-access.service";
import { isEntryVisible } from "../libraries/library-visibility.constants";
import { Profile } from "../profile/entities/profile.entity";
import {
    FindReviewFeedDto,
    ReviewFeedCriteria,
} from "./dto/find-review-feed.dto";
import {
    ReviewFeedAuthorContextDto,
    ReviewFeedGameCoverDto,
    ReviewFeedGameDto,
    ReviewFeedItemDto,
    ReviewFeedPaginatedResponseDto,
    ReviewFeedSummaryBucketDto,
    ReviewFeedSummaryCoverDto,
    ReviewFeedSummaryDto,
} from "./dto/review-feed-response.dto";
import {
    decodeReviewFeedCursor,
    encodeReviewFeedCursor,
} from "./review-feed-cursor";
import type { FindOptionsRelations } from "typeorm";

export class ReviewsService {
    private readonly logger = new Logger(ReviewsService.name);
    /** Author summary embedded on every read; additive to the review contract. */
    private relations: FindOptionsRelations<Review> = {
        profile: { avatar: true },
    };

    constructor(
        @InjectRepository(Review)
        private readonly reviewsRepository: Repository<Review>,
        private readonly activitiesQueue: ActivitiesQueueService,
        private readonly collectionsEntriesService: CollectionsEntriesService,
        private readonly achievementsQueueService: AchievementsQueueService,
        private readonly levelService: LevelService,
        private readonly contentTranslationQueue: ContentTranslationQueueService,
        @Optional()
        private readonly notificationsLifecycleService?: NotificationsLifecycleService,
        @Optional()
        private readonly guildQueueService?: GuildQueueService,
        @Optional()
        private readonly libraryAccessService?: LibraryAccessService,
    ) {}

    /** Buckets shown by the rating ruler, in display order. Rating 0 is excluded. */
    private static readonly REVIEW_FEED_RATING_BUCKETS = [
        0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5,
    ] as const;

    /** Mirrors the client's `hasReviewContent` check. */
    private static readonly REVIEW_FEED_WITH_CONTENT_SQL = `(
        review.content IS NOT NULL AND (
            review.content REGEXP '<(img|iframe|video)([[:space:]]|>|/)'
            OR TRIM(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(review.content, '<[^>]*>', ''), '&nbsp;|&#160;', ' '), '[[:space:]]+', ' ')) <> ''
        )
    )`;

    async findOneById(id: string) {
        return await this.reviewsRepository.findOne({
            where: {
                id,
            },
            relations: this.relations,
        });
    }

    async findOneByIdOrFail(id: string) {
        const review = await this.findOneById(id);
        if (!review) {
            throw new HttpException("", HttpStatus.NOT_FOUND);
        }
        return review;
    }

    async findOneByUserIdAndGameId(userId: string, gameId: number) {
        const review = await this.reviewsRepository.findOne({
            where: {
                game: {
                    id: gameId,
                },
                profile: {
                    userId,
                },
            },
            relations: this.relations,
        });
        return review;
    }

    async findAllByUserId(userId: string, dto?: FindReviewDto) {
        const findOptions = buildBaseFindOptions(dto);
        return await this.reviewsRepository.findAndCount({
            ...findOptions,
            where: {
                profile: {
                    userId,
                },
            },
            relations: this.relations,
        });
    }

    async countCreatedAfter(userId: string, sinceDate: Date): Promise<number> {
        return await this.reviewsRepository.count({
            where: {
                profileUserId: userId,
                createdAt: MoreThan(sinceDate),
            },
        });
    }

    async findAllByGameId(gameId: number, dto?: FindReviewDto) {
        const findOptions = buildBaseFindOptions(dto);
        return await this.reviewsRepository.findAndCount({
            ...findOptions,
            where: {
                game: {
                    id: gameId,
                },
            },
            relations: this.relations,
        });
    }

    async findAllByUserIdAndGameIds(userId: string, gameIds: number[]) {
        return await this.reviewsRepository.findAndCount({
            where: {
                gameId: In(gameIds),
                profileUserId: userId,
            },
            relations: this.relations,
        });
    }

    async findAllByIdIn(ids: string[]) {
        return await this.reviewsRepository.find({
            where: {
                id: In(ids),
            },
            relations: this.relations,
        });
    }

    private getReviewsScoreDistribution(
        reviews: Review[],
    ): ReviewScoreDistribution {
        const distribution: ReviewScoreDistribution = {
            "1": 0,
            "2": 0,
            "3": 0,
            "4": 0,
            "5": 0,
            total: reviews.length,
        };
        for (const num of [1, 2, 3, 4, 5] as const) {
            const items = reviews.filter((review) => {
                const trucRating = Math.ceil(review.rating);
                return trucRating === num;
            });
            distribution[`${num}`] = items.length;
        }

        return distribution;
    }

    private getScoresMedian(scores: number[]) {
        if (scores.length === 0) {
            return 0;
        } else if (scores.length === 1) {
            return scores[0];
        }
        const sortedScores = scores.toSorted((a, b) => a - b);
        const middleIndex = Math.ceil(sortedScores.length / 2);
        if (sortedScores.length % 2) {
            return (
                (sortedScores[middleIndex - 1] + sortedScores[middleIndex]) / 2
            );
        }

        return sortedScores[middleIndex];
    }

    @Cacheable(ReviewsService.name, minutes(2))
    async getScore(gameId: number): Promise<ReviewScoreResponseDto> {
        // Only the rating is needed; loading every review's HTML content made this a multi-megabyte read.
        const reviews = await this.reviewsRepository.find({
            where: { gameId },
            select: { rating: true },
        });
        const scores = reviews.map((review) => {
            return review.rating;
        });
        const median = this.getScoresMedian(scores);
        const distribution = this.getReviewsScoreDistribution(reviews);
        return {
            median,
            distribution,
        };
    }

    async createOrUpdate(userId: string, createReviewDto: CreateReviewDto) {
        const collectionEntry =
            await this.collectionsEntriesService.findOneByUserIdAndGameIdOrFail(
                userId,
                createReviewDto.gameId,
            );

        const possibleExistingReview = await this.findOneByUserIdAndGameId(
            userId,
            createReviewDto.gameId,
        );

        if (possibleExistingReview) {
            // Only user-editable columns; a loaded relation would break .update().
            await this.reviewsRepository.update(possibleExistingReview.id, {
                content: createReviewDto.content,
                rating: createReviewDto.rating,
            });
            void this.contentTranslationQueue.enqueue(
                ContentTranslationSourceType.REVIEW,
                possibleExistingReview.id,
            );
            // An edit can cross the minimum length a Guild review contract requires.
            this.guildQueueService?.enqueueEvaluation(userId, "review");
            return;
        }

        // Explicit fields: the DTO keeps unknown body keys (e.g. another review's id) that save() would honor.
        const reviewEntity = this.reviewsRepository.create({
            content: createReviewDto.content,
            rating: createReviewDto.rating,
            gameId: createReviewDto.gameId,
            game: {
                id: createReviewDto.gameId,
            },
            profile: {
                userId,
            },
            collectionEntry: collectionEntry,
        });

        const insertedEntry = await this.reviewsRepository.manager.transaction(
            async (manager) => {
                reviewEntity.statisticsTargetId = await createStatisticsTarget(
                    manager,
                    StatisticsSourceType.REVIEW,
                );
                const review = await manager
                    .getRepository(Review)
                    .save(reviewEntity);
                const history = await manager
                    .createQueryBuilder()
                    .insert()
                    .into(ReviewHistory)
                    .values({
                        profileUserId: userId,
                        gameId: createReviewDto.gameId,
                    })
                    .orIgnore()
                    .updateEntity(false)
                    .execute();
                // Only the first review of a game earns XP, even after a delete.
                if (history.raw.affectedRows > 0) {
                    await this.levelService.registerLevelExpIncreaseActivity(
                        userId,
                        LevelIncreaseActivities.REVIEW_CREATED,
                        manager,
                    );
                }
                return review;
            },
        );

        void this.contentTranslationQueue.enqueue(
            ContentTranslationSourceType.REVIEW,
            insertedEntry.id,
        );

        this.guildQueueService?.enqueueEvaluation(userId, "review");

        this.activitiesQueue.register({
            type: ActivityType.REVIEW,
            sourceId: insertedEntry.id,
            profileUserId: userId,
        });

        this.achievementsQueueService.addTrackingJob({
            userId,
            metric: "reviews_written",
        });
    }

    private mapFeedGame(
        game: Pick<Game, "id" | "name" | "slug"> | null | undefined,
        cover?: GameCover | null,
    ): ReviewFeedGameDto | null {
        if (!game) return null;
        const coverDto: ReviewFeedGameCoverDto | null = cover
            ? {
                  id: Number(cover.id),
                  imageId: cover.imageId ?? null,
                  url: cover.url ?? null,
                  width: cover.width ?? null,
                  height: cover.height ?? null,
                  alphaChannel: cover.alphaChannel ?? null,
                  animated: cover.animated ?? null,
              }
            : null;
        return {
            id: Number(game.id),
            name: game.name,
            slug: game.slug,
            cover: coverDto,
        };
    }

    private async hydrateFeedItems(
        reviews: Review[],
        viewerUserId?: string,
    ): Promise<ReviewFeedItemDto[]> {
        const baseItems = reviews.map((review) => ({
            review,
            game: this.mapFeedGame(
                review.game,
                review.game?.cover ?? null,
            ) as ReviewFeedGameDto,
        }));

        const visibleEntries = new Map<
            string,
            {
                entry: CollectionEntry;
                playtimeSeconds: number | null;
                platform: string | null;
            }
        >();

        if (this.libraryAccessService && reviews.length > 0) {
            const profiles = new Map<
                string,
                Pick<Profile, "userId" | "libraryVisibility">
            >();
            for (const review of reviews) {
                if (review.profile) {
                    profiles.set(review.profile.userId, review.profile);
                }
            }
            const ownerIds = [...profiles.keys()];
            const gameIds = [
                ...new Set(reviews.map((review) => Number(review.gameId))),
            ];
            const [accessByOwner, entries] = await Promise.all([
                this.libraryAccessService.resolveMany(viewerUserId, [
                    ...profiles.values(),
                ]),
                ownerIds.length > 0 && gameIds.length > 0
                    ? this.reviewsRepository.manager
                          .getRepository(CollectionEntry)
                          .find({
                              where: {
                                  libraryUserId: In(ownerIds),
                                  gameId: In(gameIds),
                              },
                              relations: { ownedPlatforms: true },
                          })
                    : Promise.resolve([]),
            ]);
            const entriesByKey = new Map(
                entries.map((entry) => [
                    `${entry.libraryUserId}:${Number(entry.gameId)}`,
                    entry,
                ]),
            );
            const visibleReviews: Array<{
                review: Review;
                entry: CollectionEntry;
            }> = [];
            for (const review of reviews) {
                const access = accessByOwner.get(review.profileUserId);
                const entry = entriesByKey.get(
                    `${review.profileUserId}:${Number(review.gameId)}`,
                );
                if (
                    access &&
                    entry &&
                    isEntryVisible(
                        access.audience,
                        access.libraryVisibility,
                        entry.visibility,
                    )
                ) {
                    visibleReviews.push({ review, entry });
                }
            }

            if (visibleReviews.length > 0) {
                const visibleOwnerIds = [
                    ...new Set(
                        visibleReviews.map((item) => item.review.profileUserId),
                    ),
                ];
                const visibleGameIds = [
                    ...new Set(
                        visibleReviews.map((item) =>
                            Number(item.review.gameId),
                        ),
                    ),
                ];
                const playtimeRows = await this.reviewsRepository.manager
                    .getRepository(UserPlaytime)
                    .createQueryBuilder("pt")
                    .innerJoin("pt.platform", "platform")
                    .select("pt.profileUserId", "profileUserId")
                    .addSelect("pt.gameId", "gameId")
                    .addSelect(
                        "SUM(pt.totalPlaytimeSeconds)",
                        "playtimeSeconds",
                    )
                    .addSelect("platform.abbreviation", "platformAbbreviation")
                    .addSelect("platform.name", "platformName")
                    .where("pt.profileUserId IN (:...ownerIds)", {
                        ownerIds: visibleOwnerIds,
                    })
                    .andWhere("pt.gameId IN (:...gameIds)", {
                        gameIds: visibleGameIds,
                    })
                    .groupBy("pt.profileUserId")
                    .addGroupBy("pt.gameId")
                    .addGroupBy("pt.platformId")
                    .addGroupBy("platform.abbreviation")
                    .addGroupBy("platform.name")
                    .getRawMany<{
                        profileUserId: string;
                        gameId: string | number;
                        playtimeSeconds: string | number;
                        platformAbbreviation: string | null;
                        platformName: string | null;
                    }>();

                const playtimeByKey = new Map<
                    string,
                    {
                        playtimeSeconds: number;
                        platform: string | null;
                        platformSeconds: number;
                    }
                >();
                for (const row of playtimeRows) {
                    const seconds = Number(row.playtimeSeconds);
                    if (!Number.isFinite(seconds) || seconds <= 0) continue;
                    const key = `${row.profileUserId}:${Number(row.gameId)}`;
                    const current = playtimeByKey.get(key);
                    const platform =
                        row.platformAbbreviation || row.platformName || null;
                    if (!current) {
                        playtimeByKey.set(key, {
                            playtimeSeconds: seconds,
                            platform,
                            platformSeconds: seconds,
                        });
                    } else {
                        current.playtimeSeconds += seconds;
                        if (seconds > current.platformSeconds) {
                            current.platformSeconds = seconds;
                            current.platform = platform;
                        }
                    }
                }

                for (const { review, entry } of visibleReviews) {
                    const key = `${review.profileUserId}:${Number(review.gameId)}`;
                    const playtime = playtimeByKey.get(key);
                    const ownedPlatform = entry.ownedPlatforms?.[0];
                    const platform =
                        playtime?.platform ??
                        ownedPlatform?.abbreviation ??
                        ownedPlatform?.name ??
                        null;
                    visibleEntries.set(key, {
                        entry,
                        playtimeSeconds: playtime?.playtimeSeconds ?? null,
                        platform,
                    });
                }
            }
        }

        return baseItems.map(({ review, game }) => {
            const context = visibleEntries.get(
                `${review.profileUserId}:${Number(review.gameId)}`,
            );
            const authorContext: ReviewFeedAuthorContextDto | null = context
                ? {
                      status: context.entry.status,
                      platform: context.platform,
                      playtimeSeconds: context.playtimeSeconds,
                  }
                : null;
            return {
                id: review.id,
                content: review.content,
                rating: review.rating,
                gameId: Number(review.gameId),
                profileUserId: review.profileUserId,
                profile: review.profile,
                game,
                authorContext,
                createdAt: review.createdAt,
                updatedAt: review.updatedAt,
                statisticsTargetId:
                    review.statisticsTargetId != null
                        ? Number(review.statisticsTargetId)
                        : null,
            };
        });
    }

    private static formatFeedCursorDate(date: Date | string): string {
        if (typeof date === "string") {
            if (date.includes("T") || date.endsWith("Z")) {
                return ReviewsService.formatFeedCursorDate(new Date(date));
            }
            return date;
        }
        return `${date.toISOString().replace("T", " ").replace("Z", "")}000`;
    }

    async findFeed(
        dto: FindReviewFeedDto,
        viewerUserId?: string,
    ): Promise<ReviewFeedPaginatedResponseDto> {
        const criteria = dto.criteria ?? ReviewFeedCriteria.ALL;
        if (criteria === ReviewFeedCriteria.FOLLOWING && !viewerUserId) {
            throw new HttpException(
                "User must be logged-in to see following reviews.",
                HttpStatus.BAD_REQUEST,
            );
        }

        const limit = dto.limit ?? 30;
        const startCursor = dto.cursor?.trim()
            ? decodeReviewFeedCursor(dto.cursor)
            : null;
        const query = this.reviewsRepository
            .createQueryBuilder("review")
            .leftJoinAndSelect("review.profile", "profile")
            .leftJoinAndSelect("profile.avatar", "avatar")
            .leftJoinAndSelect("review.game", "game")
            .leftJoinAndSelect("game.cover", "cover")
            .addSelect(
                "DATE_FORMAT(review.createdAt, '%Y-%m-%d %H:%i:%s.%f')",
                "review_feed_created_at",
            );

        if (criteria === ReviewFeedCriteria.FOLLOWING) {
            query.andWhere(
                `EXISTS (
                    SELECT 1 FROM user_follow review_feed_follow
                    WHERE review_feed_follow.followerUserId = :feedViewerId
                    AND review_feed_follow.followedUserId = review.profileUserId
                )`,
                { feedViewerId: viewerUserId },
            );
        }
        if (dto.rating != null) {
            // `ROUND(rating * 2) / 2 = rating` is the same as [rating-0.25, rating+0.25);
            // the range lets MySQL use the rating/createdAt index.
            query.andWhere(
                "review.rating >= :feedRatingLow AND review.rating < :feedRatingHigh",
                {
                    feedRatingLow: dto.rating - 0.25,
                    feedRatingHigh: dto.rating + 0.25,
                },
            );
        }
        if (dto.withContent === true) {
            query.andWhere(ReviewsService.REVIEW_FEED_WITH_CONTENT_SQL);
        }

        if (startCursor) {
            query.andWhere(
                "review.createdAt <= :cursorCreatedAt AND (review.createdAt < :cursorCreatedAt OR review.id < :cursorId)",
                {
                    cursorCreatedAt: startCursor.createdAt,
                    cursorId: startCursor.id,
                },
            );
        } else if (dto.offset && dto.offset > 0) {
            query.offset(dto.offset);
        }

        query
            .orderBy("review.createdAt", "DESC")
            .addOrderBy("review.id", "DESC")
            .limit(limit + 1);

        const { entities, raw } = await query.getRawAndEntities();
        const hasNextPage = entities.length > limit;
        const pageReviews = hasNextPage ? entities.slice(0, limit) : entities;
        const items = await this.hydrateFeedItems(pageReviews, viewerUserId);

        let nextCursor: string | null = null;
        if (hasNextPage && pageReviews.length > 0) {
            const lastReview = pageReviews[pageReviews.length - 1];
            const lastRaw = raw.find((row) => row.review_id === lastReview.id);
            const createdAt =
                lastRaw?.review_feed_created_at ?? lastReview.createdAt;
            nextCursor = encodeReviewFeedCursor({
                createdAt: ReviewsService.formatFeedCursorDate(createdAt),
                id: lastReview.id,
            });
        }

        return {
            data: items,
            nextCursor,
            hasNextPage,
        };
    }

    private async readFeedSummaryWindow(days: 7 | 30): Promise<{
        total: number;
        buckets: ReviewFeedSummaryBucketDto[];
    }> {
        const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
        const bucketSql = "ROUND(review.rating * 2) / 2";
        const manager = this.reviewsRepository.manager;

        const countRows = await manager
            .createQueryBuilder(Review, "review")
            .select(bucketSql, "bucket")
            .addSelect("COUNT(*)", "count")
            .where("review.createdAt >= :since", { since })
            .andWhere("review.rating > 0")
            .andWhere(`${bucketSql} BETWEEN 0.5 AND 5`)
            .groupBy(bucketSql)
            .getRawMany<{ bucket: string | number; count: string | number }>();

        const countByBucket = new Map<number, number>();
        for (const row of countRows) {
            const bucket = Math.round(Number(row.bucket) * 2) / 2;
            const count = Number(row.count);
            if (
                Number.isFinite(bucket) &&
                Number.isFinite(count) &&
                count > 0
            ) {
                countByBucket.set(bucket, count);
            }
        }

        const bucketExpression = "ROUND(r.rating * 2) / 2";
        const coverRows = await manager.query(
            `SELECT ranked.bucket AS bucket, ranked.reviewId AS reviewId,
                    ranked.profileUserId AS profileUserId,
                    author.username AS authorUsername,
                    ranked.gameId AS gameId,
                    game.name AS gameName, game.slug AS gameSlug,
                    cover.id AS coverId, cover.imageId AS coverImageId,
                    cover.url AS coverUrl, cover.width AS coverWidth,
                    cover.height AS coverHeight,
                    cover.alphaChannel AS coverAlphaChannel,
                    cover.animated AS coverAnimated
             FROM (
                 SELECT r.id AS reviewId, r.gameId, r.profileUserId,
                        ${bucketExpression} AS bucket,
                        ROW_NUMBER() OVER (
                            PARTITION BY ${bucketExpression}
                            ORDER BY r.createdAt DESC, r.id DESC
                        ) AS bucketRank
                 FROM review r
                 WHERE r.createdAt >= ? AND r.rating > 0
                   AND ${bucketExpression} BETWEEN 0.5 AND 5
             ) ranked
             INNER JOIN game ON game.id = ranked.gameId
             INNER JOIN profile author ON author.userId = ranked.profileUserId
             LEFT JOIN game_cover cover ON cover.gameId = game.id
             WHERE ranked.bucketRank <= 9
             ORDER BY ranked.bucket ASC, ranked.bucketRank ASC`,
            [since],
        );

        const coversByBucket = new Map<number, ReviewFeedSummaryCoverDto[]>();
        for (const row of coverRows) {
            const bucket = Math.round(Number(row.bucket) * 2) / 2;
            const list = coversByBucket.get(bucket) ?? [];
            const game = this.mapFeedGame(
                {
                    id: Number(row.gameId),
                    name: row.gameName,
                    slug: row.gameSlug,
                },
                row.coverId != null
                    ? ({
                          id: Number(row.coverId),
                          imageId: row.coverImageId ?? null,
                          url: row.coverUrl ?? null,
                          width:
                              row.coverWidth != null
                                  ? Number(row.coverWidth)
                                  : null,
                          height:
                              row.coverHeight != null
                                  ? Number(row.coverHeight)
                                  : null,
                          alphaChannel:
                              row.coverAlphaChannel != null
                                  ? Boolean(row.coverAlphaChannel)
                                  : null,
                          animated:
                              row.coverAnimated != null
                                  ? Boolean(row.coverAnimated)
                                  : null,
                      } as GameCover)
                    : null,
            );
            if (game) {
                list.push({
                    reviewId: String(row.reviewId),
                    profileUserId: String(row.profileUserId),
                    username: String(row.authorUsername ?? ""),
                    game,
                });
            }
            coversByBucket.set(bucket, list);
        }

        let total = 0;
        const buckets = ReviewsService.REVIEW_FEED_RATING_BUCKETS.map(
            (rating): ReviewFeedSummaryBucketDto => {
                const count = countByBucket.get(rating) ?? 0;
                total += count;
                return {
                    rating,
                    count,
                    covers: coversByBucket.get(rating) ?? [],
                };
            },
        );
        return { total, buckets };
    }

    async getFeedSummary(): Promise<ReviewFeedSummaryDto> {
        const week = await this.readFeedSummaryWindow(7);
        if (week.total >= 5) {
            return { rangeDays: 7, ...week };
        }
        const month = await this.readFeedSummaryWindow(30);
        return { rangeDays: 30, ...month };
    }

    async delete(userId: string, reviewId: string, manager?: EntityManager) {
        const exec = async (manager: EntityManager) => {
            const repository = manager.getRepository(Review);
            const review = await repository.findOne({
                where: { id: reviewId, profileUserId: userId },
                lock: { mode: "pessimistic_write" },
            });
            if (!review)
                throw new HttpException(
                    "No review found.",
                    HttpStatus.NOT_FOUND,
                );
            await this.notificationsLifecycleService?.invalidateContent(
                "review",
                reviewId,
                manager,
            );
            await deactivateStatisticsContent(manager, "review", reviewId);
            await repository.delete({ id: reviewId, profileUserId: userId });
        };
        if (manager) await exec(manager);
        else await this.reviewsRepository.manager.transaction(exec);
    }
}
