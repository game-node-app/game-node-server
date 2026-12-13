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
    ) {}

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
