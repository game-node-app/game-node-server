import {
    BadRequestException,
    HttpException,
    HttpStatus,
    Logger,
    Optional,
} from "@nestjs/common";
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
import { CollectionEntryStatus } from "../collections/collections-entries/collections-entries.constants";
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
    FindGameReviewsFeedDto,
    GameReviewsFeedSort,
} from "./dto/find-game-reviews-feed.dto";
import {
    FindProfileReviewsFeedDto,
    ProfileReviewsFeedSort,
} from "./dto/find-profile-reviews-feed.dto";
import {
    GameReviewsFeedResponseDto,
    ProfileReviewsFeedResponseDto,
    ProfileReviewsSummaryDto,
    ReviewFeedAuthorContextDto,
    ReviewFeedFocusDto,
    ReviewFeedFocusOtherReviewDto,
    ReviewFeedGameCoverDto,
    ReviewFeedGameDto,
    ReviewFeedItemDto,
    ReviewFeedPaginatedResponseDto,
    ReviewFeedStatisticsDto,
    ReviewFeedSummaryBucketDto,
    ReviewFeedSummaryCoverDto,
    ReviewFeedSummaryDto,
    ReviewFeedViewerDto,
    ReviewFeedViewerEntryDto,
} from "./dto/review-feed-response.dto";
import {
    decodeReviewFeedCursor,
    decodeReviewRatingCursor,
    encodeReviewFeedCursor,
    encodeReviewRatingCursor,
} from "./review-feed-cursor";
import { getReviewFeedFocusArtUrl } from "./review-feed-hydration";
import { StatisticsRankingService } from "../statistics/statistics-ranking.service";
import {
    StatisticsRankingMode,
    StatisticsRankingsRequestDto,
} from "../statistics/dto/statistics-api.dto";
import type { FindOptionsRelations } from "typeorm";
import type { SelectQueryBuilder } from "typeorm";
import { ReviewCapture } from "./entities/review-capture.entity";
import { Capture } from "../captures/entities/capture.entity";
import {
    CaptureProcessingStatus,
    CaptureVisibility,
} from "../captures/captures.constants";
import { CapturesService } from "../captures/captures.service";
import type {
    CaptureResponseDto,
    ReviewCaptureStatusDto,
} from "../captures/dto/capture.dto";
import {
    hasReviewCaptureMarkers,
    mapOrderedReviewCaptures,
    validateReviewCaptureBlocks,
} from "./review-captures.util";
import { isCaptureVisibleToViewer } from "../captures/captures-hydration.util";
import { sanitizeReviewHtml } from "./review-html";
import { countedPlaytimeSql } from "../playtime/counted-playtime";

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
        @Optional()
        private readonly statisticsRankingService?: StatisticsRankingService,
        @Optional()
        private readonly capturesService?: CapturesService,
    ) {}

    /** Buckets shown by the rating ruler, in display order. Rating 0 is excluded. */
    private static readonly REVIEW_FEED_RATING_BUCKETS = [
        0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5,
    ] as const;

    /** Mirrors the client's `hasReviewContent` check. */
    private static readonly REVIEW_FEED_WITH_CONTENT_SQL = `(
        review.content IS NOT NULL AND (
            review.content REGEXP '<(img|iframe|video)([[:space:]]|>|/)'
            OR review.content REGEXP 'data-review-captures[[:space:]]*='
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

    private async findRawByUserIdAndGameId(
        userId: string,
        gameId: number,
    ): Promise<Review | null> {
        return await this.reviewsRepository.findOne({
            where: {
                gameId,
                profileUserId: userId,
            },
            select: {
                id: true,
                content: true,
                rating: true,
            },
        });
    }

    /**
     * Loads ordered capture links from `review_capture`. The write path stores
     * links transactionally with content, so reads never parse stored HTML.
     */
    private async loadReviewCaptureIdsByReview(
        reviews: readonly Pick<Review, "id" | "content">[],
        manager: EntityManager = this.reviewsRepository.manager,
    ): Promise<Map<string, string[]>> {
        const idsByReview = new Map<string, string[]>();
        const candidateIds: string[] = [];
        for (const review of reviews) {
            if (!review.content?.includes("data-review-captures")) continue;
            idsByReview.set(review.id, []);
            candidateIds.push(review.id);
        }
        if (candidateIds.length === 0 || !manager) return idsByReview;
        const linkRepository = manager.getRepository?.(ReviewCapture);
        if (!linkRepository?.find) return idsByReview;
        const links = await linkRepository.find({
            select: { reviewId: true, captureId: true, position: true },
            where: { reviewId: In(candidateIds) },
            order: { position: "ASC" },
        });
        for (const link of links) {
            const ids = idsByReview.get(link.reviewId);
            if (ids) ids.push(link.captureId);
        }
        return idsByReview;
    }

    /**
     * Attaches ready captures linked to reviews plus the state of linked
     * captures still processing (or failed), filtered by what `viewerUserId`
     * may see (owners also get private/followers captures). Hydrated once for
     * the whole batch so list reads stay constant in queries.
     */
    private async hydrateReviewCaptures(
        reviews: Review[],
        viewerUserId?: string,
    ): Promise<void> {
        if (reviews.length === 0) return;
        const idsByReview = await this.loadReviewCaptureIdsByReview(reviews);
        if (idsByReview.size === 0) return;
        if (!this.capturesService) {
            for (const review of reviews) {
                if (idsByReview.has(review.id)) {
                    review.captures = [];
                    review.captureStatuses = [];
                }
            }
            return;
        }
        const referencedIds = new Map<string, string>();
        for (const ids of idsByReview.values()) {
            for (const captureId of ids) {
                const key = captureId.toLowerCase();
                if (!referencedIds.has(key)) {
                    referencedIds.set(key, captureId);
                }
            }
        }
        const captureRepository =
            this.reviewsRepository.manager?.getRepository?.(Capture);
        const captures: Capture[] =
            captureRepository && referencedIds.size > 0
                ? await captureRepository.find({
                      where: { id: In([...referencedIds.values()]) },
                  })
                : [];
        const captureById = new Map<string, Capture>();
        for (const capture of captures) {
            captureById.set(capture.id.toLowerCase(), capture);
        }

        // Only fetch follows in one batch when a visible followers-only capture exists.
        const followerAuthorIds = new Set<string>();
        for (const review of reviews) {
            const ids = idsByReview.get(review.id);
            if (!ids || ids.length === 0) continue;
            const isOwner = Boolean(
                viewerUserId && viewerUserId === review.profileUserId,
            );
            if (isOwner) continue;
            for (const captureId of ids) {
                const capture = captureById.get(captureId.toLowerCase());
                if (!capture) continue;
                if (capture.profileUserId !== review.profileUserId) continue;
                if (capture.visibility === CaptureVisibility.FOLLOWERS) {
                    followerAuthorIds.add(review.profileUserId);
                }
            }
        }
        const followedUserIds =
            viewerUserId && followerAuthorIds.size > 0
                ? await this.capturesService.findFollowedUserIds(viewerUserId, [
                      ...followerAuthorIds,
                  ])
                : new Set<string>();

        const eligibleByReview = new Map<string, Capture[]>();
        const eligibleById = new Map<string, Capture>();
        const statusesByReview = new Map<string, ReviewCaptureStatusDto[]>();
        for (const review of reviews) {
            const ids = idsByReview.get(review.id);
            if (!ids) continue;
            const isOwner = Boolean(
                viewerUserId && viewerUserId === review.profileUserId,
            );
            const isFollower =
                !isOwner && followedUserIds.has(review.profileUserId);
            const allowedById = new Map<string, Capture>();
            const statuses: ReviewCaptureStatusDto[] = [];
            for (const captureId of ids) {
                const capture = captureById.get(captureId.toLowerCase());
                if (!capture) continue;
                if (capture.profileUserId !== review.profileUserId) continue;
                if (
                    !isOwner &&
                    !isCaptureVisibleToViewer(capture, viewerUserId, isFollower)
                ) {
                    continue;
                }
                if (
                    capture.processingStatus === CaptureProcessingStatus.READY
                ) {
                    allowedById.set(capture.id.toLowerCase(), capture);
                    eligibleById.set(capture.id.toLowerCase(), capture);
                } else if (
                    capture.processingStatus ===
                        CaptureProcessingStatus.PROCESSING ||
                    capture.processingStatus === CaptureProcessingStatus.FAILED
                ) {
                    statuses.push({
                        id: capture.id,
                        processingStatus:
                            capture.processingStatus ===
                            CaptureProcessingStatus.PROCESSING
                                ? "processing"
                                : "failed",
                    });
                }
            }
            eligibleByReview.set(
                review.id,
                mapOrderedReviewCaptures(ids, allowedById),
            );
            statusesByReview.set(review.id, statuses);
        }
        if (eligibleById.size === 0) {
            for (const review of reviews) {
                if (idsByReview.has(review.id)) {
                    review.captures = [];
                    review.captureStatuses =
                        statusesByReview.get(review.id) ?? [];
                }
            }
            return;
        }
        const hydrated = await this.capturesService.hydrateCaptures(
            [...eligibleById.values()],
            viewerUserId,
        );
        const hydratedById = new Map(
            hydrated.map((capture) => [capture.id.toLowerCase(), capture]),
        );
        for (const review of reviews) {
            if (!idsByReview.has(review.id)) continue;
            const eligible = eligibleByReview.get(review.id) ?? [];
            review.captures = eligible
                .map((capture) => hydratedById.get(capture.id.toLowerCase()))
                .filter((capture): capture is CaptureResponseDto =>
                    Boolean(capture),
                );
            review.captureStatuses = statusesByReview.get(review.id) ?? [];
        }
    }

    /**
     * Single review read. `viewerUserId` is the authenticated caller (if any):
     * the author gets the editor shape (all ready own captures, owner metadata),
     * everyone else only sees captures visible to their relationship (public
     * always, followers when following, private never) hydrated as that viewer.
     */
    async findOneByUserIdAndGameId(
        userId: string,
        gameId: number,
        viewerUserId?: string,
    ) {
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
        if (!review) return review;
        await this.hydrateReviewCaptures([review], viewerUserId);
        return review;
    }

    /** Public single review read with viewer-filtered captures. */
    async findOneByIdForViewer(id: string, viewerUserId?: string) {
        const review = await this.findOneById(id);
        if (!review) {
            throw new HttpException("", HttpStatus.NOT_FOUND);
        }
        await this.hydrateReviewCaptures([review], viewerUserId);
        return review;
    }

    async findAllByUserId(
        userId: string,
        dto?: FindReviewDto,
        viewerUserId?: string,
    ) {
        const findOptions = buildBaseFindOptions(dto);
        const result = await this.reviewsRepository.findAndCount({
            ...findOptions,
            where: {
                profile: {
                    userId,
                },
            },
            relations: this.relations,
        });
        await this.hydrateReviewCaptures(result[0], viewerUserId);
        return result;
    }

    async countCreatedAfter(userId: string, sinceDate: Date): Promise<number> {
        return await this.reviewsRepository.count({
            where: {
                profileUserId: userId,
                createdAt: MoreThan(sinceDate),
            },
        });
    }

    async findAllByGameId(
        gameId: number,
        dto?: FindReviewDto,
        viewerUserId?: string,
    ) {
        const findOptions = buildBaseFindOptions(dto);
        const result = await this.reviewsRepository.findAndCount({
            ...findOptions,
            where: {
                game: {
                    id: gameId,
                },
            },
            relations: this.relations,
        });
        await this.hydrateReviewCaptures(result[0], viewerUserId);
        return result;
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

    async findAllByIdIn(ids: string[], viewerUserId?: string) {
        const reviews = await this.reviewsRepository.find({
            where: {
                id: In(ids),
            },
            relations: this.relations,
        });
        await this.hydrateReviewCaptures(reviews, viewerUserId);
        return reviews;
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
        const middleIndex = Math.floor(sortedScores.length / 2);
        if (sortedScores.length % 2 === 1) {
            return sortedScores[middleIndex];
        }

        return (sortedScores[middleIndex - 1] + sortedScores[middleIndex]) / 2;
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
        const captureIds = validateReviewCaptureBlocks(createReviewDto.content);
        const content = sanitizeReviewHtml(createReviewDto.content);
        const sanitizedCaptureIds = validateReviewCaptureBlocks(content);
        const markersPreserved =
            captureIds.length === sanitizedCaptureIds.length &&
            captureIds.every(
                (captureId, index) =>
                    captureId.toLowerCase() ===
                    sanitizedCaptureIds[index].toLowerCase(),
            );
        if (!markersPreserved) {
            throw new BadRequestException(
                "Review capture markers could not be safely preserved.",
            );
        }
        const collectionEntry =
            await this.collectionsEntriesService.findOneByUserIdAndGameIdOrFail(
                userId,
                createReviewDto.gameId,
            );

        const possibleExistingReview = await this.findRawByUserIdAndGameId(
            userId,
            createReviewDto.gameId,
        );

        if (possibleExistingReview) {
            const previousHadMarkers = hasReviewCaptureMarkers(
                possibleExistingReview.content,
            );
            if (captureIds.length > 0 || previousHadMarkers) {
                await this.reviewsRepository.manager.transaction(
                    async (manager) => {
                        const linkedCaptures =
                            await this.resolveReviewCapturesForSave(
                                manager,
                                userId,
                                captureIds,
                            );
                        // Only user-editable columns; a loaded relation would break .update().
                        await manager
                            .getRepository(Review)
                            .update(possibleExistingReview.id, {
                                content,
                                rating: createReviewDto.rating,
                            });
                        await this.applyReviewCaptureLinks(
                            manager,
                            possibleExistingReview.id,
                            linkedCaptures,
                        );
                    },
                );
            } else {
                // Only user-editable columns; a loaded relation would break .update().
                await this.reviewsRepository.update(possibleExistingReview.id, {
                    content,
                    rating: createReviewDto.rating,
                });
            }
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
            content,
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
                const linkedCaptures =
                    captureIds.length > 0
                        ? await this.resolveReviewCapturesForSave(
                              manager,
                              userId,
                              captureIds,
                          )
                        : [];
                reviewEntity.statisticsTargetId = await createStatisticsTarget(
                    manager,
                    StatisticsSourceType.REVIEW,
                );
                const review = await manager
                    .getRepository(Review)
                    .save(reviewEntity);
                if (captureIds.length > 0) {
                    await this.applyReviewCaptureLinks(
                        manager,
                        review.id,
                        linkedCaptures,
                    );
                }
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

    private async resolveReviewCapturesForSave(
        manager: EntityManager,
        userId: string,
        captureIds: string[],
    ): Promise<Capture[]> {
        if (captureIds.length === 0) return [];
        // Locked so that deleting a post cannot make one private between this read and the link.
        const captures = await manager.getRepository(Capture).find({
            where: { id: In(captureIds) },
            order: { id: "ASC" },
            lock: { mode: "pessimistic_write" },
        });
        const eligibleById = new Map<string, Capture>();
        for (const capture of captures) {
            if (capture.profileUserId !== userId) {
                throw new BadRequestException(
                    "Review captures must belong to the review author.",
                );
            }
            if (
                capture.processingStatus !== CaptureProcessingStatus.READY &&
                capture.processingStatus !== CaptureProcessingStatus.PROCESSING
            ) {
                continue;
            }
            eligibleById.set(capture.id.toLowerCase(), capture);
        }
        return mapOrderedReviewCaptures(captureIds, eligibleById);
    }

    private async applyReviewCaptureLinks(
        manager: EntityManager,
        reviewId: string,
        linkedCaptures: Capture[],
    ): Promise<void> {
        const reviewCaptureRepository = manager.getRepository(ReviewCapture);
        await reviewCaptureRepository.delete({ reviewId });
        if (linkedCaptures.length > 0) {
            const rows = linkedCaptures.map((capture, position) =>
                reviewCaptureRepository.create({
                    reviewId,
                    captureId: capture.id,
                    position,
                }),
            );
            await reviewCaptureRepository.save(rows);
        }
        const toPromote = linkedCaptures.filter(
            (capture) => capture.visibility !== CaptureVisibility.PUBLIC,
        );
        if (toPromote.length > 0) {
            await manager
                .getRepository(Capture)
                .update(
                    { id: In(toPromote.map((capture) => capture.id)) },
                    { visibility: CaptureVisibility.PUBLIC },
                );
        }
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

    private async resolveFeedAuthorContexts(
        reviews: Review[],
        viewerUserId?: string,
    ): Promise<
        Map<
            string,
            {
                entry: CollectionEntry;
                playtimeSeconds: number | null;
                platform: string | null;
            }
        >
    > {
        const visibleEntries = new Map<
            string,
            {
                entry: CollectionEntry;
                playtimeSeconds: number | null;
                platform: string | null;
            }
        >();

        if (!this.libraryAccessService || reviews.length === 0) {
            return visibleEntries;
        }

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
        const libraryAccessService = this.libraryAccessService;
        const [accessByOwner, entries] = await Promise.all([
            // Entry-level visibility on public libraries needs the real follower
            // audience, which only `resolve` checks.
            Promise.all(
                ownerIds.map(
                    async (ownerId) =>
                        [
                            ownerId,
                            await libraryAccessService.resolve(
                                viewerUserId,
                                ownerId,
                            ),
                        ] as const,
                ),
            ).then((pairs) => new Map(pairs)),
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
                    visibleReviews.map((item) => Number(item.review.gameId)),
                ),
            ];
            const playtimeRows = await this.reviewsRepository.manager
                .getRepository(UserPlaytime)
                .createQueryBuilder("pt")
                .innerJoin("pt.platform", "platform")
                .select("pt.profileUserId", "profileUserId")
                .addSelect("pt.gameId", "gameId")
                .addSelect("SUM(pt.totalPlaytimeSeconds)", "playtimeSeconds")
                .addSelect("platform.abbreviation", "platformAbbreviation")
                .addSelect("platform.name", "platformName")
                .where("pt.profileUserId IN (:...ownerIds)", {
                    ownerIds: visibleOwnerIds,
                })
                .andWhere("pt.gameId IN (:...gameIds)", {
                    gameIds: visibleGameIds,
                })
                .andWhere(countedPlaytimeSql("pt"))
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

        return visibleEntries;
    }

    private async loadFeedStatistics(
        reviewIds: string[],
        targetIds: number[],
        viewerUserId?: string,
    ): Promise<{
        commentsByReviewId: Map<string, number>;
        totalsByTargetId: Map<
            number,
            { viewsCount: number; likesCount: number }
        >;
        statesByTargetId: Map<number, { isLiked: boolean; isViewed: boolean }>;
    }> {
        const manager = this.reviewsRepository.manager;
        const [commentRows, totalRows, stateRows] = await Promise.all([
            manager.query<
                Array<{ reviewId: string; commentsCount: string | number }>
            >(
                "SELECT reviewId, COUNT(*) AS commentsCount FROM review_comment WHERE reviewId IN (?) GROUP BY reviewId",
                [reviewIds],
            ),
            targetIds.length
                ? manager.query<
                      Array<{
                          targetId: string | number;
                          viewsCount: string | number | null;
                          likesCount: string | number | null;
                      }>
                  >(
                      `SELECT targetId,
                        MAX(CASE WHEN metricCode = 'views' THEN metricValue ELSE 0 END) AS viewsCount,
                        MAX(CASE WHEN metricCode = 'likes_current' THEN metricValue ELSE 0 END) AS likesCount
                      FROM metric_total WHERE targetId IN (?) GROUP BY targetId`,
                      [targetIds],
                  )
                : Promise.resolve([]),
            viewerUserId && targetIds.length
                ? manager.query<
                      Array<{
                          targetId: string | number;
                          likedAt: Date | string | null;
                          lastViewedAt: Date | string | null;
                      }>
                  >(
                      `SELECT targetId, likedAt, lastViewedAt
                      FROM engagement_state
                      WHERE profileUserId = ? AND targetId IN (?)`,
                      [viewerUserId, targetIds],
                  )
                : Promise.resolve([]),
        ]);

        const commentsByReviewId = new Map<string, number>();
        for (const row of commentRows) {
            commentsByReviewId.set(
                String(row.reviewId).toLowerCase(),
                Number(row.commentsCount) || 0,
            );
        }
        const totalsByTargetId = new Map<
            number,
            { viewsCount: number; likesCount: number }
        >();
        for (const row of totalRows) {
            totalsByTargetId.set(Number(row.targetId), {
                viewsCount: Number(row.viewsCount) || 0,
                likesCount: Number(row.likesCount) || 0,
            });
        }
        const statesByTargetId = new Map<
            number,
            { isLiked: boolean; isViewed: boolean }
        >();
        for (const row of stateRows) {
            statesByTargetId.set(Number(row.targetId), {
                isLiked: Boolean(row.likedAt),
                isViewed: Boolean(row.lastViewedAt),
            });
        }
        return { commentsByReviewId, totalsByTargetId, statesByTargetId };
    }

    private async hydrateFeedReviewCaptures(
        reviews: Review[],
        viewerUserId: string | undefined,
        manager: EntityManager,
    ): Promise<
        Map<
            string,
            {
                captures: CaptureResponseDto[];
                captureStatuses: ReviewCaptureStatusDto[];
            }
        >
    > {
        const capturesByReview = new Map<
            string,
            {
                captures: CaptureResponseDto[];
                captureStatuses: ReviewCaptureStatusDto[];
            }
        >();
        if (!this.capturesService || reviews.length === 0) {
            return capturesByReview;
        }
        const captureIdsByReview = await this.loadReviewCaptureIdsByReview(
            reviews,
            manager,
        );
        if (captureIdsByReview.size === 0) return capturesByReview;
        const referencedCaptureIds = new Map<string, string>();
        for (const ids of captureIdsByReview.values()) {
            for (const captureId of ids) {
                const key = captureId.toLowerCase();
                if (!referencedCaptureIds.has(key)) {
                    referencedCaptureIds.set(key, captureId);
                }
            }
        }
        if (referencedCaptureIds.size === 0) return capturesByReview;
        const captureRepository = manager.getRepository(Capture);
        const captures = await captureRepository.find({
            where: { id: In([...referencedCaptureIds.values()]) },
        });
        const captureById = new Map<string, Capture>();
        for (const capture of captures) {
            captureById.set(capture.id.toLowerCase(), capture);
        }
        const eligibleByReview = new Map<string, Capture[]>();
        const eligibleById = new Map<string, Capture>();
        const statusesByReview = new Map<string, ReviewCaptureStatusDto[]>();
        for (const review of reviews) {
            const ids = captureIdsByReview.get(review.id);
            if (!ids) continue;
            const allowedById = new Map<string, Capture>();
            const statuses: ReviewCaptureStatusDto[] = [];
            for (const captureId of ids) {
                const capture = captureById.get(captureId.toLowerCase());
                if (!capture) continue;
                if (capture.profileUserId !== review.profileUserId) continue;
                if (capture.visibility !== CaptureVisibility.PUBLIC) continue;
                if (
                    capture.processingStatus === CaptureProcessingStatus.READY
                ) {
                    allowedById.set(capture.id.toLowerCase(), capture);
                    eligibleById.set(capture.id.toLowerCase(), capture);
                } else if (
                    capture.processingStatus ===
                        CaptureProcessingStatus.PROCESSING ||
                    capture.processingStatus === CaptureProcessingStatus.FAILED
                ) {
                    statuses.push({
                        id: capture.id,
                        processingStatus:
                            capture.processingStatus ===
                            CaptureProcessingStatus.PROCESSING
                                ? "processing"
                                : "failed",
                    });
                }
            }
            eligibleByReview.set(
                review.id,
                mapOrderedReviewCaptures(ids, allowedById),
            );
            statusesByReview.set(review.id, statuses);
        }
        const hydratedById = new Map<string, CaptureResponseDto>();
        if (eligibleById.size > 0) {
            const hydrated = await this.capturesService.hydrateCaptures(
                [...eligibleById.values()],
                viewerUserId,
            );
            for (const capture of hydrated) {
                hydratedById.set(capture.id.toLowerCase(), capture);
            }
        }
        for (const review of reviews) {
            if (!captureIdsByReview.has(review.id)) continue;
            const eligible = eligibleByReview.get(review.id) ?? [];
            capturesByReview.set(review.id, {
                captures: eligible
                    .map((capture) =>
                        hydratedById.get(capture.id.toLowerCase()),
                    )
                    .filter((capture): capture is CaptureResponseDto =>
                        Boolean(capture),
                    ),
                captureStatuses: statusesByReview.get(review.id) ?? [],
            });
        }
        return capturesByReview;
    }

    private async hydrateFeedItems(
        reviews: Review[],
        viewerUserId?: string,
    ): Promise<ReviewFeedItemDto[]> {
        if (reviews.length === 0) return [];
        const baseItems = reviews.map((review) => ({
            review,
            game: this.mapFeedGame(
                review.game,
                review.game?.cover ?? null,
            ) as ReviewFeedGameDto,
        }));
        const manager = this.reviewsRepository.manager;
        const gameIds = [
            ...new Set(reviews.map((review) => Number(review.gameId))),
        ];
        const reviewIds = reviews.map((review) => review.id);
        const authorIds = [
            ...new Set(reviews.map((review) => review.profileUserId)),
        ];
        const targetIds = [
            ...new Set(
                reviews
                    .map((review) =>
                        review.statisticsTargetId != null
                            ? Number(review.statisticsTargetId)
                            : null,
                    )
                    .filter((id): id is number => id != null),
            ),
        ];
        const hasViewer = Boolean(viewerUserId);

        const [
            authorContexts,
            statistics,
            gameRows,
            imageRows,
            genreRows,
            developerRows,
            gamePlatformRows,
            ratingRows,
            ttbRows,
            otherReviewRows,
            viewerEntryRows,
            viewerEntryPlatformRows,
            viewerEntryCollectionRows,
            ownReviewRows,
            capturesByReview,
        ] = await Promise.all([
            this.resolveFeedAuthorContexts(reviews, viewerUserId),
            this.loadFeedStatistics(reviewIds, targetIds, viewerUserId),
            manager.query<
                Array<{
                    id: string | number;
                    firstReleaseDate: Date | string | null;
                }>
            >("SELECT id, firstReleaseDate FROM game WHERE id IN (?)", [
                gameIds,
            ]),
            manager.query<
                Array<{
                    kind: string;
                    gameId: string | number;
                    url: string | null;
                    width: number | null;
                    height: number | null;
                }>
            >(
                `SELECT 'artwork' AS kind, gameId, url, width, height FROM game_artwork WHERE gameId IN (?)
                 UNION ALL
                 SELECT 'screenshot' AS kind, gameId, url, width, height FROM game_screenshot WHERE gameId IN (?)`,
                [gameIds, gameIds],
            ),
            manager.query<
                Array<{ gameId: string | number; name: string | null }>
            >(
                `SELECT gg.gameId AS gameId, g.name AS name
                 FROM game_genres_game_genre gg
                 INNER JOIN game_genre g ON g.id = gg.gameGenreId
                 WHERE gg.gameId IN (?)
                 ORDER BY gg.gameId ASC, g.id ASC`,
                [gameIds],
            ),
            manager.query<
                Array<{ gameId: string | number; name: string | null }>
            >(
                `SELECT gic.gameId AS gameId, c.name AS name
                 FROM game_involved_companies_game_involved_company gic
                 INNER JOIN game_involved_company ic ON ic.id = gic.gameInvolvedCompanyId
                 INNER JOIN game_company c ON c.id = ic.companyId
                 WHERE gic.gameId IN (?) AND ic.developer = 1
                 ORDER BY gic.gameId ASC, ic.id ASC`,
                [gameIds],
            ),
            manager.query<
                Array<{
                    gameId: string | number;
                    gamePlatformId: string | number;
                }>
            >(
                `SELECT gameId, gamePlatformId
                 FROM game_platform_games_game
                 WHERE gameId IN (?)
                 ORDER BY gameId ASC, gamePlatformId ASC`,
                [gameIds],
            ),
            manager.query<
                Array<{ gameId: string | number; rating: string | number }>
            >("SELECT gameId, rating FROM review WHERE gameId IN (?)", [
                gameIds,
            ]),
            manager.query<
                Array<{
                    gameId: string | number;
                    hastilySeconds: string | number | null;
                }>
            >(
                `SELECT gameId, hastilySeconds
                 FROM game_time_to_beat
                 WHERE gameId IN (?) AND hastilySeconds IS NOT NULL AND hastilySeconds > 0`,
                [gameIds],
            ),
            manager.query<
                Array<{
                    id: string;
                    profileUserId: string;
                    gameId: string | number;
                    rating: string | number;
                    createdAt: Date | string;
                    hasContent: string | number;
                    gameName: string;
                    gameSlug: string;
                    coverId: string | number | null;
                    coverImageId: string | null;
                    coverUrl: string | null;
                    coverWidth: string | number | null;
                    coverHeight: string | number | null;
                    coverAlphaChannel: string | number | null;
                    coverAnimated: string | number | null;
                }>
            >(
                `SELECT id, profileUserId, gameId, rating, createdAt, hasContent,
                        gameName, gameSlug, coverId, coverImageId, coverUrl,
                        coverWidth, coverHeight, coverAlphaChannel, coverAnimated
                 FROM (
                     SELECT r.id, r.profileUserId, r.gameId, r.rating, r.createdAt,
                            CASE WHEN ${ReviewsService.REVIEW_FEED_WITH_CONTENT_SQL.replaceAll(
                                "review.",
                                "r.",
                            )} THEN 1 ELSE 0 END AS hasContent,
                            g.name AS gameName, g.slug AS gameSlug,
                            cover.id AS coverId, cover.imageId AS coverImageId,
                            cover.url AS coverUrl, cover.width AS coverWidth,
                            cover.height AS coverHeight,
                            cover.alphaChannel AS coverAlphaChannel,
                            cover.animated AS coverAnimated,
                            ROW_NUMBER() OVER (
                                PARTITION BY r.profileUserId
                                ORDER BY r.createdAt DESC, r.id DESC
                            ) AS rn
                     FROM review r
                     INNER JOIN game g ON g.id = r.gameId
                     LEFT JOIN game_cover cover ON cover.gameId = g.id
                     WHERE r.profileUserId IN (?)
                 ) ranked
                 WHERE rn <= 4
                 ORDER BY profileUserId ASC, rn ASC`,
                [authorIds],
            ),
            hasViewer
                ? manager.query<
                      Array<{
                          id: string;
                          gameId: string | number;
                          status: string;
                          visibility: string | null;
                          plannedAt: Date | string | null;
                          finishedAt: Date | string | null;
                      }>
                  >(
                      `SELECT id, gameId, status, visibility, plannedAt, finishedAt
                       FROM collection_entry
                       WHERE libraryUserId = ? AND gameId IN (?)`,
                      [viewerUserId, gameIds],
                  )
                : Promise.resolve([]),
            hasViewer
                ? manager.query<
                      Array<{
                          gameId: string | number;
                          platformId: string | number;
                      }>
                  >(
                      `SELECT e.gameId AS gameId, gp.gamePlatformId AS platformId
                       FROM collection_entry e
                       INNER JOIN collection_entry_owned_platforms_game_platform gp
                           ON gp.collectionEntryId = e.id
                       WHERE e.libraryUserId = ? AND e.gameId IN (?)`,
                      [viewerUserId, gameIds],
                  )
                : Promise.resolve([]),
            hasViewer
                ? manager.query<
                      Array<{
                          gameId: string | number;
                          collectionId: string;
                      }>
                  >(
                      `SELECT e.gameId AS gameId, m.collectionId AS collectionId
                       FROM collection_entry e
                       INNER JOIN collection_entry_collections_collection m
                           ON m.collectionEntryId = e.id
                       WHERE e.libraryUserId = ? AND e.gameId IN (?)`,
                      [viewerUserId, gameIds],
                  )
                : Promise.resolve([]),
            hasViewer
                ? manager.query<Array<{ gameId: string | number }>>(
                      "SELECT gameId FROM review WHERE profileUserId = ? AND gameId IN (?)",
                      [viewerUserId, gameIds],
                  )
                : Promise.resolve([]),
            this.hydrateFeedReviewCaptures(reviews, viewerUserId, manager),
        ]);

        const gameMetaById = new Map<number, ReviewFeedFocusDto["game"]>();
        for (const gameId of gameIds) {
            gameMetaById.set(gameId, {
                id: gameId,
                artUrl: null,
                year: null,
                developer: null,
                genre: null,
                platformIds: [],
            });
        }
        for (const row of gameRows) {
            const meta = gameMetaById.get(Number(row.id));
            if (!meta || !row.firstReleaseDate) continue;
            const date = new Date(row.firstReleaseDate);
            if (!Number.isNaN(date.getTime())) {
                meta.year = date.getUTCFullYear();
            }
        }
        const imagesByGame = new Map<
            number,
            {
                artworks: Array<{
                    url?: string | null;
                    width?: number | null;
                    height?: number | null;
                }>;
                screenshots: Array<{
                    url?: string | null;
                    width?: number | null;
                    height?: number | null;
                }>;
            }
        >();
        for (const row of imageRows) {
            const gameId = Number(row.gameId);
            const images = imagesByGame.get(gameId) ?? {
                artworks: [],
                screenshots: [],
            };
            const image = {
                url: row.url,
                width: row.width == null ? null : Number(row.width),
                height: row.height == null ? null : Number(row.height),
            };
            if (row.kind === "artwork") images.artworks.push(image);
            else images.screenshots.push(image);
            imagesByGame.set(gameId, images);
        }
        for (const [gameId, images] of imagesByGame) {
            const meta = gameMetaById.get(gameId);
            if (meta) {
                meta.artUrl = getReviewFeedFocusArtUrl(
                    images.artworks,
                    images.screenshots,
                );
            }
        }
        for (const row of genreRows) {
            const meta = gameMetaById.get(Number(row.gameId));
            if (meta && meta.genre == null && row.name) meta.genre = row.name;
        }
        for (const row of developerRows) {
            const meta = gameMetaById.get(Number(row.gameId));
            if (meta && meta.developer == null && row.name) {
                meta.developer = row.name;
            }
        }
        for (const row of gamePlatformRows) {
            const meta = gameMetaById.get(Number(row.gameId));
            const platformId = Number(row.gamePlatformId);
            if (meta && Number.isFinite(platformId)) {
                meta.platformIds.push(platformId);
            }
        }

        const ratingsByGame = new Map<number, number[]>();
        for (const row of ratingRows) {
            const gameId = Number(row.gameId);
            const rating = Number(row.rating);
            if (!Number.isFinite(rating)) continue;
            const ratings = ratingsByGame.get(gameId) ?? [];
            ratings.push(rating);
            ratingsByGame.set(gameId, ratings);
        }
        const scoreByGame = new Map<
            number,
            { median: number; count: number }
        >();
        for (const [gameId, ratings] of ratingsByGame) {
            scoreByGame.set(gameId, {
                median: this.getScoresMedian(ratings),
                count: ratings.length,
            });
        }
        const ttbByGame = new Map<number, number>();
        for (const row of ttbRows) {
            const main = Number(row.hastilySeconds);
            if (Number.isFinite(main) && main > 0) {
                ttbByGame.set(Number(row.gameId), main);
            }
        }

        const otherReviewsByAuthor = new Map<
            string,
            ReviewFeedFocusOtherReviewDto[]
        >();
        for (const row of otherReviewRows) {
            const authorId = String(row.profileUserId);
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
            ) as ReviewFeedGameDto;
            if (!game) continue;
            const list = otherReviewsByAuthor.get(authorId) ?? [];
            list.push({
                id: String(row.id),
                rating: Number(row.rating),
                createdAt:
                    row.createdAt instanceof Date
                        ? row.createdAt
                        : new Date(String(row.createdAt)),
                hasContent: Boolean(Number(row.hasContent)),
                game,
            });
            otherReviewsByAuthor.set(authorId, list);
        }

        const viewerEntryByGame = new Map<number, ReviewFeedViewerEntryDto>();
        for (const row of viewerEntryRows) {
            viewerEntryByGame.set(Number(row.gameId), {
                status: row.status as CollectionEntryStatus,
                visibility: String(row.visibility ?? "public"),
                plannedAt:
                    row.plannedAt != null ? new Date(row.plannedAt) : null,
                finishedAt:
                    row.finishedAt != null ? new Date(row.finishedAt) : null,
                collectionIds: [],
                platformIds: [],
            });
        }
        for (const row of viewerEntryPlatformRows) {
            const entry = viewerEntryByGame.get(Number(row.gameId));
            const platformId = Number(row.platformId);
            if (entry && Number.isFinite(platformId)) {
                entry.platformIds.push(platformId);
            }
        }
        for (const row of viewerEntryCollectionRows) {
            const entry = viewerEntryByGame.get(Number(row.gameId));
            if (entry && row.collectionId) {
                entry.collectionIds.push(String(row.collectionId));
            }
        }
        const ownReviewGameIds = new Set<number>();
        for (const row of ownReviewRows) {
            ownReviewGameIds.add(Number(row.gameId));
        }

        return baseItems.map(({ review, game }) => {
            const gameId = Number(review.gameId);
            const context = authorContexts.get(
                `${review.profileUserId}:${gameId}`,
            );
            const authorContext: ReviewFeedAuthorContextDto | null = context
                ? {
                      status: context.entry.status,
                      platform: context.platform,
                      playtimeSeconds: context.playtimeSeconds,
                  }
                : null;
            const targetId =
                review.statisticsTargetId != null
                    ? Number(review.statisticsTargetId)
                    : null;
            const total =
                targetId != null
                    ? statistics.totalsByTargetId.get(targetId)
                    : undefined;
            const state =
                targetId != null
                    ? statistics.statesByTargetId.get(targetId)
                    : undefined;
            const statisticsDto: ReviewFeedStatisticsDto = {
                viewsCount: total?.viewsCount ?? 0,
                likesCount: total?.likesCount ?? 0,
                commentsCount:
                    statistics.commentsByReviewId.get(
                        review.id.toLowerCase(),
                    ) ?? 0,
                isLiked: state?.isLiked ?? false,
                isViewed: state?.isViewed ?? false,
            };
            const score = scoreByGame.get(gameId);
            const focus: ReviewFeedFocusDto = {
                game: gameMetaById.get(gameId) ?? {
                    id: gameId,
                    artUrl: null,
                    year: null,
                    developer: null,
                    genre: null,
                    platformIds: [],
                },
                scoreMedian: score?.median ?? null,
                scoreCount: score?.count ?? 0,
                timeToBeatSeconds: ttbByGame.get(gameId) ?? null,
                otherReviews: (
                    otherReviewsByAuthor.get(review.profileUserId) ?? []
                )
                    .filter((other) => other.id !== review.id)
                    .slice(0, 3),
                viewerEntry: viewerEntryByGame.get(gameId) ?? null,
                viewerHasReview: ownReviewGameIds.has(gameId),
            };
            return {
                id: review.id,
                content: review.content,
                rating: review.rating,
                gameId,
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
                statistics: statisticsDto,
                focus,
                captures: capturesByReview.get(review.id)?.captures ?? [],
                captureStatuses:
                    capturesByReview.get(review.id)?.captureStatuses ?? [],
            };
        });
    }

    private async loadFeedViewer(
        viewerUserId?: string,
    ): Promise<ReviewFeedViewerDto | null> {
        if (!viewerUserId) return null;
        const platformRows = await this.reviewsRepository.manager.query<
            Array<{ platformId: string | number }>
        >(
            "SELECT platformId FROM preferred_platform WHERE libraryUserId = ? AND enabled = 1 ORDER BY id ASC",
            [viewerUserId],
        );
        return {
            preferredPlatformIds: platformRows
                .map((row) => Number(row.platformId))
                .filter((id) => Number.isFinite(id)),
        };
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

    private buildHydratedFeedQuery(): SelectQueryBuilder<Review> {
        return this.reviewsRepository
            .createQueryBuilder("review")
            .leftJoinAndSelect("review.profile", "profile")
            .leftJoinAndSelect("profile.avatar", "avatar")
            .leftJoinAndSelect("review.game", "game")
            .leftJoinAndSelect("game.cover", "cover")
            .addSelect(
                "DATE_FORMAT(review.createdAt, '%Y-%m-%d %H:%i:%s.%f')",
                "review_feed_created_at",
            );
    }

    private applyGameFeedFilters(
        query: SelectQueryBuilder<Review>,
        dto: FindGameReviewsFeedDto,
        viewerUserId?: string,
    ) {
        if (viewerUserId) {
            query.andWhere("review.profileUserId <> :feedViewerId", {
                feedViewerId: viewerUserId,
            });
        }
        if (dto.rating != null) {
            // Mirrors the score distribution's Math.ceil(rating) bucket:
            // rating 4 matches (3, 4], i.e. 3.5 and 4.0.
            query.andWhere(
                "review.rating > :gameRatingLow AND review.rating <= :gameRatingHigh",
                {
                    gameRatingLow: dto.rating - 1,
                    gameRatingHigh: dto.rating,
                },
            );
        }
        if (dto.withContent === true) {
            query.andWhere(ReviewsService.REVIEW_FEED_WITH_CONTENT_SQL);
        }
    }

    private async loadOwnReviewForGame(
        gameId: number,
        viewerUserId?: string,
    ): Promise<ReviewFeedItemDto | null> {
        if (!viewerUserId) return null;
        const ownReview = await this.reviewsRepository.findOne({
            where: { gameId, profileUserId: viewerUserId },
            relations: {
                profile: { avatar: true },
                game: { cover: true },
            },
        });
        if (!ownReview) return null;
        const [item] = await this.hydrateFeedItems([ownReview], viewerUserId);
        return item ?? null;
    }

    private async findGameTrendingFeed(
        gameId: number,
        dto: FindGameReviewsFeedDto,
        limit: number,
        viewerUserId?: string,
    ): Promise<GameReviewsFeedResponseDto> {
        const rankingLimit = Math.min(100, Math.max(limit, 50));
        let rankedIds: string[] = [];
        if (this.statisticsRankingService) {
            const ranking = await this.statisticsRankingService.findRankings(
                viewerUserId,
                {
                    sourceType: StatisticsSourceType.REVIEW,
                    mode: StatisticsRankingMode.POPULAR,
                    period: "all",
                    gameId,
                    excludeOwn: Boolean(viewerUserId),
                    offset: 0,
                    limit: rankingLimit,
                },
            );
            rankedIds = ranking.items
                .map((item: { sourceId: string | number }) =>
                    String(item.sourceId),
                )
                .filter((id: string) => id.length > 0);
        }

        let entities: Review[] = [];
        if (rankedIds.length > 0) {
            const query = this.buildHydratedFeedQuery().where(
                "review.gameId = :gameId",
                { gameId },
            );
            query.andWhere("review.id IN (:...rankedIds)", { rankedIds });
            this.applyGameFeedFilters(query, dto, viewerUserId);
            entities = await query.getMany();
            const order = new Map(
                rankedIds.map((id, index) => [id, index] as const),
            );
            entities.sort(
                (a, b) =>
                    (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
                    (order.get(b.id) ?? Number.MAX_SAFE_INTEGER),
            );
        }

        const hasFilters = dto.rating != null || dto.withContent === true;
        if (entities.length === 0 || (hasFilters && entities.length < limit)) {
            // Freshly seeded games may lack ranking targets, and filtered
            // trending may exhaust the ranked window before reaching `limit`.
            const remaining = limit - entities.length;
            if (remaining > 0) {
                const query = this.buildHydratedFeedQuery().where(
                    "review.gameId = :gameId",
                    { gameId },
                );
                if (entities.length > 0) {
                    query.andWhere("review.id NOT IN (:...excludeRankedIds)", {
                        excludeRankedIds: entities.map((review) => review.id),
                    });
                }
                this.applyGameFeedFilters(query, dto, viewerUserId);
                query
                    .orderBy("review.createdAt", "DESC")
                    .addOrderBy("review.id", "DESC")
                    .limit(remaining);
                const fallbackEntities = await query.getMany();
                entities = [...entities, ...fallbackEntities];
            }
        }

        const pageReviews = entities.slice(0, limit);
        const [items, score, ownReview] = await Promise.all([
            this.hydrateFeedItems(pageReviews, viewerUserId),
            this.getScore(gameId),
            this.loadOwnReviewForGame(gameId, viewerUserId),
        ]);

        return {
            data: items,
            nextCursor: null,
            hasNextPage: false,
            score,
            ownReview,
        };
    }

    async findGameFeed(
        gameId: number,
        dto: FindGameReviewsFeedDto,
        viewerUserId?: string,
    ): Promise<GameReviewsFeedResponseDto> {
        const sort = dto.sort ?? GameReviewsFeedSort.TRENDING;
        const limit = dto.limit ?? 20;
        if (sort === GameReviewsFeedSort.TRENDING) {
            return this.findGameTrendingFeed(gameId, dto, limit, viewerUserId);
        }

        const rawCursor = dto.cursor?.trim();
        const includeFirstPage = !rawCursor;
        const ratingCursor =
            sort === GameReviewsFeedSort.RATING && rawCursor
                ? decodeReviewRatingCursor(rawCursor)
                : null;
        const recencyCursor =
            sort === GameReviewsFeedSort.RECENT && rawCursor
                ? decodeReviewFeedCursor(rawCursor)
                : null;

        const query = this.buildHydratedFeedQuery().where(
            "review.gameId = :gameId",
            { gameId },
        );
        this.applyGameFeedFilters(query, dto, viewerUserId);

        if (sort === GameReviewsFeedSort.RATING) {
            if (ratingCursor) {
                query.andWhere(
                    `(ROUND(review.rating, 4) < ROUND(:cursorRating, 4)
                      OR (ROUND(review.rating, 4) = ROUND(:cursorRating, 4)
                          AND (review.createdAt < :cursorCreatedAt
                              OR (review.createdAt = :cursorCreatedAt AND review.id < :cursorId))))`,
                    {
                        cursorRating: ratingCursor.rating,
                        cursorCreatedAt: ratingCursor.createdAt,
                        cursorId: ratingCursor.id,
                    },
                );
            }
            query
                .addSelect("ROUND(review.rating, 4)", "review_feed_sort_rating")
                .orderBy("review_feed_sort_rating", "DESC")
                .addOrderBy("review.createdAt", "DESC")
                .addOrderBy("review.id", "DESC");
        } else {
            if (recencyCursor) {
                query.andWhere(
                    "review.createdAt <= :cursorCreatedAt AND (review.createdAt < :cursorCreatedAt OR review.id < :cursorId)",
                    {
                        cursorCreatedAt: recencyCursor.createdAt,
                        cursorId: recencyCursor.id,
                    },
                );
            }
            query
                .orderBy("review.createdAt", "DESC")
                .addOrderBy("review.id", "DESC");
        }

        query.limit(limit + 1);

        const { entities, raw } = await query.getRawAndEntities();
        const hasNextPage = entities.length > limit;
        const pageReviews = hasNextPage ? entities.slice(0, limit) : entities;
        const [items, score, ownReview] = await Promise.all([
            this.hydrateFeedItems(pageReviews, viewerUserId),
            includeFirstPage ? this.getScore(gameId) : Promise.resolve(null),
            includeFirstPage
                ? this.loadOwnReviewForGame(gameId, viewerUserId)
                : Promise.resolve(null),
        ]);

        let nextCursor: string | null = null;
        if (hasNextPage && pageReviews.length > 0) {
            const lastReview = pageReviews[pageReviews.length - 1];
            const lastRaw = raw.find((row) => row.review_id === lastReview.id);
            const createdAt = ReviewsService.formatFeedCursorDate(
                lastRaw?.review_feed_created_at ?? lastReview.createdAt,
            );
            nextCursor =
                sort === GameReviewsFeedSort.RATING
                    ? encodeReviewRatingCursor({
                          rating:
                              Math.round(Number(lastReview.rating) * 10000) /
                              10000,
                          createdAt,
                          id: lastReview.id,
                      })
                    : encodeReviewFeedCursor({ createdAt, id: lastReview.id });
        }

        return {
            data: items,
            nextCursor,
            hasNextPage,
            score,
            ownReview,
        };
    }

    async findProfileFeed(
        userId: string,
        dto: FindProfileReviewsFeedDto,
        viewerUserId?: string,
    ): Promise<ProfileReviewsFeedResponseDto> {
        const sort = dto.sort ?? ProfileReviewsFeedSort.RECENT;
        const limit = dto.limit ?? 20;
        const rawCursor = dto.cursor?.trim();
        const includeFirstPage = !rawCursor;
        const ratingCursor =
            sort === ProfileReviewsFeedSort.RATING && rawCursor
                ? decodeReviewRatingCursor(rawCursor)
                : null;
        const recencyCursor =
            sort === ProfileReviewsFeedSort.RECENT && rawCursor
                ? decodeReviewFeedCursor(rawCursor)
                : null;

        const query = this.buildHydratedFeedQuery().where(
            "review.profileUserId = :profileUserId",
            { profileUserId: userId },
        );
        if (dto.rating != null) {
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

        if (sort === ProfileReviewsFeedSort.RATING) {
            if (ratingCursor) {
                query.andWhere(
                    `(ROUND(review.rating, 4) < ROUND(:cursorRating, 4)
                      OR (ROUND(review.rating, 4) = ROUND(:cursorRating, 4)
                          AND (review.createdAt < :cursorCreatedAt
                              OR (review.createdAt = :cursorCreatedAt AND review.id < :cursorId))))`,
                    {
                        cursorRating: ratingCursor.rating,
                        cursorCreatedAt: ratingCursor.createdAt,
                        cursorId: ratingCursor.id,
                    },
                );
            }
            query
                .addSelect("ROUND(review.rating, 4)", "review_feed_sort_rating")
                .orderBy("review_feed_sort_rating", "DESC")
                .addOrderBy("review.createdAt", "DESC")
                .addOrderBy("review.id", "DESC");
        } else {
            if (recencyCursor) {
                query.andWhere(
                    "review.createdAt <= :cursorCreatedAt AND (review.createdAt < :cursorCreatedAt OR review.id < :cursorId)",
                    {
                        cursorCreatedAt: recencyCursor.createdAt,
                        cursorId: recencyCursor.id,
                    },
                );
            }
            query
                .orderBy("review.createdAt", "DESC")
                .addOrderBy("review.id", "DESC");
        }

        query.limit(limit + 1);

        const { entities, raw } = await query.getRawAndEntities();
        const hasNextPage = entities.length > limit;
        const pageReviews = hasNextPage ? entities.slice(0, limit) : entities;
        const [items, summary, viewer] = await Promise.all([
            this.hydrateFeedItems(pageReviews, viewerUserId),
            includeFirstPage
                ? this.getProfileReviewsSummary(userId)
                : Promise.resolve(null),
            includeFirstPage
                ? this.loadFeedViewer(viewerUserId)
                : Promise.resolve(null),
        ]);

        let nextCursor: string | null = null;
        if (hasNextPage && pageReviews.length > 0) {
            const lastReview = pageReviews[pageReviews.length - 1];
            const lastRaw = raw.find((row) => row.review_id === lastReview.id);
            const createdAt = ReviewsService.formatFeedCursorDate(
                lastRaw?.review_feed_created_at ?? lastReview.createdAt,
            );
            nextCursor =
                sort === ProfileReviewsFeedSort.RATING
                    ? encodeReviewRatingCursor({
                          rating:
                              Math.round(Number(lastReview.rating) * 10000) /
                              10000,
                          createdAt,
                          id: lastReview.id,
                      })
                    : encodeReviewFeedCursor({ createdAt, id: lastReview.id });
        }

        return {
            data: items,
            nextCursor,
            hasNextPage,
            summary,
            viewer,
        };
    }

    async getProfileReviewsSummary(
        userId: string,
    ): Promise<ProfileReviewsSummaryDto> {
        const bucketExpression = "ROUND(r.rating * 2) / 2";
        const manager = this.reviewsRepository.manager;
        const [reviews, coverRows] = await Promise.all([
            this.reviewsRepository.find({
                where: { profileUserId: userId },
                select: { rating: true },
            }),
            manager.query(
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
                     WHERE r.profileUserId = ? AND r.rating > 0
                       AND ${bucketExpression} BETWEEN 0.5 AND 5
                 ) ranked
                 INNER JOIN game ON game.id = ranked.gameId
                 INNER JOIN profile author ON author.userId = ranked.profileUserId
                 LEFT JOIN game_cover cover ON cover.gameId = game.id
                 WHERE ranked.bucketRank <= 9
                 ORDER BY ranked.bucket ASC, ranked.bucketRank ASC`,
                [userId],
            ),
        ]);

        const ratings = reviews
            .map((review) => Number(review.rating))
            .filter((rating) => Number.isFinite(rating) && rating > 0);
        const countByBucket = new Map<number, number>();
        for (const rating of ratings) {
            const bucket = Math.round(rating * 2) / 2;
            countByBucket.set(bucket, (countByBucket.get(bucket) ?? 0) + 1);
        }

        const coversByBucket = new Map<number, ReviewFeedSummaryCoverDto[]>();
        for (const row of coverRows as Array<Record<string, any>>) {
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

        return {
            total: reviews.length,
            median: ratings.length > 0 ? this.getScoresMedian(ratings) : null,
            buckets: ReviewsService.REVIEW_FEED_RATING_BUCKETS.map(
                (rating): ReviewFeedSummaryBucketDto => ({
                    rating,
                    count: countByBucket.get(rating) ?? 0,
                    covers: coversByBucket.get(rating) ?? [],
                }),
            ),
        };
    }

    private async findTrendingReviews(
        dto: FindReviewFeedDto,
        limit: number,
        viewerUserId?: string,
    ): Promise<ReviewFeedPaginatedResponseDto> {
        const rankingLimit = Math.min(100, Math.max(limit, 50));
        let rankedIds: string[] = [];
        if (this.statisticsRankingService) {
            const request: StatisticsRankingsRequestDto = {
                sourceType: StatisticsSourceType.REVIEW,
                mode: StatisticsRankingMode.POPULAR,
                period: "week",
                offset: 0,
                limit: rankingLimit,
            };
            const ranking = await this.statisticsRankingService.findRankings(
                undefined,
                request,
            );
            rankedIds = ranking.items
                .map((item: { sourceId: string | number }) =>
                    String(item.sourceId),
                )
                .filter((id: string) => id.length > 0);
        }

        let entities: Review[] = [];
        if (rankedIds.length > 0) {
            const query = this.reviewsRepository
                .createQueryBuilder("review")
                .leftJoinAndSelect("review.profile", "profile")
                .leftJoinAndSelect("profile.avatar", "avatar")
                .leftJoinAndSelect("review.game", "game")
                .leftJoinAndSelect("game.cover", "cover")
                .where("review.id IN (:...rankedIds)", { rankedIds });
            if (dto.rating != null) {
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
            entities = await query.getMany();
            const order = new Map(
                rankedIds.map((id, index) => [id, index] as const),
            );
            entities.sort(
                (a, b) =>
                    (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
                    (order.get(b.id) ?? Number.MAX_SAFE_INTEGER),
            );
            entities = entities.slice(0, limit);
        }

        const [items, summary, viewer] = await Promise.all([
            this.hydrateFeedItems(entities, viewerUserId),
            this.getFeedSummary(),
            this.loadFeedViewer(viewerUserId),
        ]);
        return {
            data: items,
            nextCursor: null,
            hasNextPage: false,
            summary,
            viewer,
        };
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
        if (criteria === ReviewFeedCriteria.TRENDING) {
            return this.findTrendingReviews(dto, limit, viewerUserId);
        }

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
        const includeSummary = !startCursor && !(dto.offset && dto.offset > 0);
        const [items, summary, viewer] = await Promise.all([
            this.hydrateFeedItems(pageReviews, viewerUserId),
            includeSummary ? this.getFeedSummary() : Promise.resolve(null),
            this.loadFeedViewer(viewerUserId),
        ]);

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
            summary,
            viewer,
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

        // Ratings that round down to bucket 0 still count toward the total.
        let total = 0;
        for (const count of countByBucket.values()) {
            total += count;
        }
        const buckets = ReviewsService.REVIEW_FEED_RATING_BUCKETS.map(
            (rating): ReviewFeedSummaryBucketDto => ({
                rating,
                count: countByBucket.get(rating) ?? 0,
                covers: coversByBucket.get(rating) ?? [],
            }),
        );
        return { total, buckets };
    }

    @Cacheable(ReviewsService.name, minutes(1))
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
