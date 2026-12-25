import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Activity } from "./entities/activity.entity";
import { In, Not, Repository, SelectQueryBuilder, TypeORMError } from "typeorm";
import {
    ActivityCreate,
    ActivityType,
} from "../activities-queue/activities-queue.constants";
import { StatisticsSourceType } from "../../statistics/statistics.constants";
import {
    createStatisticsTarget,
    ensureStatisticsTarget,
    findLikeSummaries,
} from "../../statistics/statistics-target.repository";
import { FindLatestActivitiesDto } from "./dto/find-latest-activities.dto";
import { buildBaseFindOptions } from "../../utils/buildBaseFindOptions";
import { GameFilterService } from "../../game/game-filter/game-filter.service";
import { AuthService } from "../../auth/auth.service";
import { ReviewsService } from "../../reviews/reviews.service";
import { CollectionsEntriesService } from "../../collections/collections-entries/collections-entries.service";
import { UnrecoverableError } from "bullmq";
import { PostsService } from "../../posts/posts.service";
import { GameAchievementActivityService } from "../../game/game-achievement/game-achievement-activity.service";
import { GameRepositoryService } from "../../game/game-repository/game-repository.service";
import { Game } from "../../game/game-repository/entities/game.entity";
import { ObtainedGameAchievementActivity } from "../../game/game-achievement/entity/obtained-game-achievement-activity.entity";
import {
    ActivityResponseDto,
    ActivityStatisticsSummaryDto,
} from "./dto/activity-response.dto";
import type { TPaginationData } from "../../utils/pagination/pagination-response.dto";
import { LibraryAccessService } from "../../libraries/library-access.service";
import {
    entryVisibilitySql,
    hiddenNonPublicEntrySql,
    hiddenNonPublicLibrarySql,
    LibraryVisibility,
    NON_PUBLIC_VISIBILITY_LEVELS,
    obtainedGameAchievementActivityVisibilitySql,
} from "../../libraries/library-visibility.constants";
import { Profile } from "../../profile/entities/profile.entity";
import { CollectionEntry } from "../../collections/collections-entries/entities/collection-entry.entity";
import type { FeedCursorPosition } from "../../feed/feed-cursor.util";
import type { Post } from "../../posts/entity/post.entity";
import type {
    FindManyOptions,
    FindOneOptions,
    FindOptionsRelations,
} from "typeorm";

const ACTIVITY_HYDRATION_RELATIONS: FindOptionsRelations<Activity> = {
    profile: {
        avatar: true,
    },
    collectionEntry: true,
    collection: true,
    review: true,
    userFollow: true,
    post: true,
    obtainedAchievement: {
        definition: true,
    },
};

/** Grouping columns only: enough to build a feed page before loading anything. */
export interface ActivityScanRow {
    id: string;
    type: ActivityType;
    profileUserId: string;
    /** MySQL DATETIME(6) string, in UTC. */
    createdAtCursor: string;
    gameId: number | null;
    /** Achievements obtained by an OBTAINED_GAME_ACHIEVEMENT activity. */
    obtained: number;
}

export interface ActivityScanOptions {
    cursor: FeedCursorPosition | null;
    limit: number;
    /** Limits the scan to these people (following). */
    profileUserIds?: string[];
    viewerUserId?: string;
}

@Injectable()
export class ActivitiesRepositoryService {
    private readonly logger = new Logger(ActivitiesRepositoryService.name);

    constructor(
        @InjectRepository(Activity)
        private activitiesRepository: Repository<Activity>,
        private readonly reviewsService: ReviewsService,
        private readonly collectionEntriesService: CollectionsEntriesService,
        private readonly gameFilterService: GameFilterService,
        private readonly authService: AuthService,
        private readonly postsService: PostsService,
        private readonly obtainedGameAchievementActivityService: GameAchievementActivityService,
        private readonly gameRepositoryService: GameRepositoryService,
        private readonly libraryAccessService: LibraryAccessService,
    ) {}

    /**
     * Check if the activity can be created.
     * - user is not suspended/banned
     * - game is not excluded
     * - game is not nsfw <br >
     * <i>Duplicates are checked by unique constraints directly in DB.</i>
     * @param dto
     * @private
     */
    private async validateCreate(dto: ActivityCreate) {
        const lockout = (
            await this.authService.getLockoutStates([dto.profileUserId])
        ).get(dto.profileUserId);

        if (lockout?.isSuspended || lockout?.isBanned) {
            throw new UnrecoverableError("User is suspended or banned.");
        }

        let targetGameId: number | undefined = undefined;
        switch (dto.type) {
            case ActivityType.COLLECTION_ENTRY: {
                const collectionEntry =
                    await this.collectionEntriesService.findOneByIdOrFail(
                        dto.sourceId as string,
                    );
                targetGameId = collectionEntry.gameId;
                break;
            }
            case ActivityType.REVIEW: {
                const review = await this.reviewsService.findOneByIdOrFail(
                    dto.sourceId as string,
                );
                targetGameId = review.gameId;
                break;
            }
            case ActivityType.POST:
                const post = await this.postsService.findOneByIdOrFail(
                    dto.sourceId as string,
                );
                targetGameId = post.gameId;
                break;
            case ActivityType.OBTAINED_GAME_ACHIEVEMENT:
                const obtainedAchievement =
                    await this.obtainedGameAchievementActivityService.findOneByIdOrFail(
                        dto.sourceId as number,
                    );
                targetGameId = obtainedAchievement.externalGame?.gameId;
                break;
        }

        if (targetGameId == undefined) {
            return;
        }

        const isGameMature =
            await this.gameFilterService.isMature(targetGameId);
        if (isGameMature) {
            throw new UnrecoverableError(
                `Target game ${targetGameId} is excluded from front-facing content`,
            );
        }
    }

    private findExistingAchievementActivity(dto: ActivityCreate) {
        if (
            dto.type !== ActivityType.OBTAINED_GAME_ACHIEVEMENT ||
            typeof dto.sourceId !== "number"
        )
            return Promise.resolve(null);
        return this.activitiesRepository.findOneBy({
            profileUserId: dto.profileUserId,
            type: dto.type,
            obtainedGameAchievementActivityId: dto.sourceId,
        });
    }

    async create(dto: ActivityCreate) {
        const existingActivity =
            await this.findExistingAchievementActivity(dto);
        if (existingActivity) {
            await this.activitiesRepository.manager.transaction((manager) =>
                ensureStatisticsTarget(
                    manager,
                    StatisticsSourceType.ACTIVITY,
                    existingActivity.id,
                ).then(() => undefined),
            );
            return existingActivity;
        }

        await this.validateCreate(dto);

        const { type, sourceId, complementarySourceId, profileUserId } = dto;

        const activity = this.activitiesRepository.create({
            type,
            profileUserId,
        });

        switch (dto.type) {
            case ActivityType.COLLECTION_ENTRY:
                if (
                    typeof sourceId !== "string" ||
                    typeof complementarySourceId !== "string"
                ) {
                    throw new UnrecoverableError(
                        "CollectionEntry activities should have a string sourceId",
                    );
                }
                activity.collectionEntryId = sourceId;
                activity.collectionId = complementarySourceId;
                break;
            case ActivityType.REVIEW:
                if (typeof sourceId !== "string") {
                    throw new UnrecoverableError(
                        "Review activities should have a string sourceId",
                    );
                }
                activity.reviewId = sourceId;
                break;
            case ActivityType.FOLLOW:
                if (typeof sourceId !== "number") {
                    throw new UnrecoverableError(
                        "Follow activities should have a number sourceId",
                    );
                }
                activity.userFollowId = sourceId;
                break;
            case ActivityType.POST:
                if (typeof sourceId !== "string") {
                    throw new UnrecoverableError(
                        "Post activities should have a string sourceId",
                    );
                }
                activity.postId = sourceId;
                break;
            case ActivityType.OBTAINED_GAME_ACHIEVEMENT:
                if (typeof sourceId !== "number") {
                    throw new UnrecoverableError(
                        "Obtained Game Achievement activities should have a number sourceId",
                    );
                }
                activity.obtainedGameAchievementActivityId = sourceId;
                break;
            case ActivityType.ACHIEVEMENT_UNLOCKED:
                if (typeof sourceId !== "number") {
                    throw new UnrecoverableError(
                        "Achievement unlocked activities should have a number sourceId",
                    );
                }
                activity.obtainedAchievementId = sourceId;
                break;
            default:
                throw new UnrecoverableError(
                    `Invalid activity type: ${JSON.stringify(dto)}`,
                );
        }

        let persistedActivity: Activity;
        try {
            persistedActivity =
                await this.activitiesRepository.manager.transaction(
                    async (manager) => {
                        activity.statisticsTargetId =
                            await createStatisticsTarget(
                                manager,
                                StatisticsSourceType.ACTIVITY,
                            );
                        const saved = await manager
                            .getRepository(Activity)
                            .save(activity);
                        return saved;
                    },
                );
        } catch (err: unknown) {
            if (err instanceof TypeORMError) {
                if (err.message.includes("Duplicate entry")) {
                    const existingActivity =
                        await this.findExistingAchievementActivity(dto);
                    if (existingActivity) {
                        await this.activitiesRepository.manager.transaction(
                            (manager) =>
                                ensureStatisticsTarget(
                                    manager,
                                    StatisticsSourceType.ACTIVITY,
                                    existingActivity.id,
                                ).then(() => undefined),
                        );
                        return existingActivity;
                    }
                    throw new UnrecoverableError(
                        "Entry already has an associated activity.",
                    );
                }
            }
            throw err;
        }
        return persistedActivity;
    }

    private applyViewerVisibility(
        activityQuery: SelectQueryBuilder<Activity>,
        viewerUserId?: string,
        where?: FindManyOptions<Activity>["where"],
    ) {
        const viewerId = viewerUserId ?? null;
        if (this.includesActivityType(where, ActivityType.COLLECTION_ENTRY)) {
            // Entry visibility is checked for every viewer; the owner short-circuit is inside the SQL.
            activityQuery
                .leftJoin("activity.collectionEntry", "entry")
                .andWhere(
                    `(activity.type <> :collectionEntryActivityType
                    OR ${entryVisibilitySql("entry", "viewerId")})`,
                    {
                        collectionEntryActivityType:
                            ActivityType.COLLECTION_ENTRY,
                        viewerId,
                    },
                );
        }
        if (
            this.includesActivityType(
                where,
                ActivityType.OBTAINED_GAME_ACHIEVEMENT,
            )
        ) {
            activityQuery.andWhere(
                `(activity.type <> :obtainedGameAchievementActivityType
                    OR ${obtainedGameAchievementActivityVisibilitySql("activity", "viewerId")})`,
                {
                    obtainedGameAchievementActivityType:
                        ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                    viewerId,
                },
            );
        }
    }

    private getTargetGameId(activity: Activity): number | null {
        const rawGameId =
            activity.collectionEntry?.gameId ??
            activity.review?.gameId ??
            activity.post?.gameId ??
            activity.obtainedGameAchievementActivity?.externalGame?.gameId;
        if (rawGameId == null) {
            return null;
        }
        return Number(rawGameId);
    }

    private async hydrate(
        activities: Activity[],
        viewerUserId?: string,
    ): Promise<ActivityResponseDto[]> {
        if (activities.length === 0) {
            return [];
        }

        // TypeORM 0.3 RelationIdLoader drops 64+ char aliases when every row matches (single-row / filtered pages).
        const ogActivityIds = Array.from(
            new Set(
                activities
                    .map(
                        (activity) =>
                            activity.obtainedGameAchievementActivityId,
                    )
                    .filter((id): id is number => id != null),
            ),
        );
        if (ogActivityIds.length > 0) {
            const ogActivities = await this.activitiesRepository.manager
                .getRepository(ObtainedGameAchievementActivity)
                .find({
                    where: { id: In(ogActivityIds) },
                    relations: { externalGame: true },
                });
            const ogById = new Map<number, ObtainedGameAchievementActivity>(
                ogActivities.map((item) => [Number(item.id), item]),
            );
            for (const activity of activities) {
                activity.obtainedGameAchievementActivity =
                    activity.obtainedGameAchievementActivityId != null
                        ? (ogById.get(
                              Number(
                                  activity.obtainedGameAchievementActivityId,
                              ),
                          ) ?? null)
                        : null;
            }
        } else {
            for (const activity of activities) {
                activity.obtainedGameAchievementActivity = null;
            }
        }

        const gameIds = Array.from(
            new Set(
                activities
                    .map((activity) => this.getTargetGameId(activity))
                    .filter(
                        (gameId): gameId is number =>
                            gameId != null && Number.isSafeInteger(gameId),
                    ),
            ),
        );
        const targetIds = Array.from(
            new Set(
                activities
                    .map((activity) => activity.statisticsTargetId)
                    .filter((id): id is number => id != null),
            ),
        );
        const collectionOwners = Array.from(
            new Set(
                activities
                    .map((activity) => activity.collection?.libraryUserId)
                    .filter((ownerId): ownerId is string => ownerId != null),
            ),
        );

        // The post relation comes without its captures; an image-only post would be empty.
        const posts = activities
            .map((activity) => activity.post)
            .filter((post): post is Post => post != null);
        const hydrateCaptures =
            posts.length > 0
                ? this.postsService.hydratePostCaptures(posts, viewerUserId)
                : undefined;

        const [games, likeSummaries, ownerAccessEntries] = await Promise.all([
            gameIds.length > 0
                ? this.gameRepositoryService
                      .findAllByIds({
                          gameIds,
                          relations: { cover: true },
                      })
                      .catch((error) => {
                          if (
                              error instanceof HttpException &&
                              error.getStatus() === HttpStatus.NOT_FOUND
                          ) {
                              return [] as Game[];
                          }
                          throw error;
                      })
                : Promise.resolve([] as Game[]),
            targetIds.length > 0
                ? findLikeSummaries(
                      this.activitiesRepository.manager,
                      targetIds,
                      viewerUserId,
                  )
                : Promise.resolve(
                      new Map<string, ActivityStatisticsSummaryDto>(),
                  ),
            Promise.all(
                collectionOwners.map(
                    async (ownerId): Promise<[string, boolean]> => [
                        ownerId,
                        (
                            await this.libraryAccessService.resolve(
                                viewerUserId,
                                ownerId,
                            )
                        ).canViewLibrary,
                    ],
                ),
            ),
            hydrateCaptures,
        ]);
        const gamesById = new Map<number, Game>(
            games.map((game) => [Number(game.id), game]),
        );
        const canViewLibraryByOwner = new Map<string, boolean>(
            ownerAccessEntries,
        );

        return activities.map((activity) => {
            if (
                activity.collection &&
                activity.collection.libraryUserId !== viewerUserId &&
                (!activity.collection.isPublic ||
                    !canViewLibraryByOwner.get(
                        activity.collection.libraryUserId,
                    ))
            ) {
                activity.collection = null;
            }
            if (activity.obtainedGameAchievementActivity) {
                delete (
                    activity.obtainedGameAchievementActivity as Partial<ObtainedGameAchievementActivity>
                ).pendingDelivery;
            }

            const gameId = this.getTargetGameId(activity);
            const game =
                gameId != null ? (gamesById.get(gameId) ?? null) : null;
            const statistics: ActivityStatisticsSummaryDto =
                activity.statisticsTargetId != null
                    ? (likeSummaries.get(
                          String(activity.statisticsTargetId),
                      ) ?? {
                          likesCount: 0,
                          isLiked: false,
                      })
                    : { likesCount: 0, isLiked: false };

            return Object.assign(activity, { game, statistics });
        });
    }

    private includesActivityType(
        where: FindManyOptions<Activity>["where"],
        targetType: ActivityType,
    ): boolean {
        if (!where || Array.isArray(where)) return true;
        return typeof where.type !== "string" || where.type === targetType;
    }

    private async findHiddenLibraryOwnerIds(
        viewerId: string | null,
    ): Promise<string[] | null> {
        // Resolve hidden owners via IDX_profile_library_visibility first so the common zero-hidden
        // case skips joining collection_entry/obtained_game_achievement_activity/activity altogether.
        const hiddenOwnerRows = await this.activitiesRepository.manager
            .createQueryBuilder(Profile, "lv_profile")
            .select("lv_profile.userId", "userId")
            .where("lv_profile.libraryVisibility IN (:...nonPublicLevels)", {
                nonPublicLevels: NON_PUBLIC_VISIBILITY_LEVELS,
            })
            .andWhere(hiddenNonPublicLibrarySql("lv_profile", "viewerId"), {
                viewerId,
            })
            .limit(501)
            .getRawMany<{ userId: string }>();

        if (hiddenOwnerRows.length > 500) {
            return null;
        }
        return hiddenOwnerRows.map((row) => row.userId);
    }

    private async countHiddenByLibrary(
        where: FindManyOptions<Activity>["where"],
        viewerId: string | null,
        hiddenOwnerIds: string[] | null,
    ): Promise<number> {
        if (hiddenOwnerIds !== null && hiddenOwnerIds.length === 0) {
            return 0;
        }

        const query = this.activitiesRepository
            .createQueryBuilder("activity")
            .innerJoin("activity.collectionEntry", "entry")
            .setFindOptions({ where })
            .select("COUNT(*)", "cnt")
            .andWhere("activity.type = :collectionEntryActivityType", {
                collectionEntryActivityType: ActivityType.COLLECTION_ENTRY,
            })
            .andWhere("entry.visibility = :publicVisibility", {
                publicVisibility: LibraryVisibility.Public,
            });

        if (hiddenOwnerIds !== null) {
            query.andWhere("entry.libraryUserId IN (:...hiddenOwnerIds)", {
                hiddenOwnerIds,
            });
        } else {
            query
                .innerJoin(
                    Profile,
                    "lv_profile",
                    "lv_profile.userId = entry.libraryUserId",
                )
                .andWhere(
                    "lv_profile.libraryVisibility IN (:...nonPublicLevels)",
                    {
                        nonPublicLevels: NON_PUBLIC_VISIBILITY_LEVELS,
                    },
                )
                .andWhere(hiddenNonPublicLibrarySql("lv_profile", "viewerId"), {
                    viewerId,
                });
        }

        const row = await query.getRawOne<{ cnt: string }>();
        return Number(row?.cnt ?? 0);
    }

    /**
     * Counts visible activities as `total - hidden` so MySQL uses an index-only count on
     * `activity` and only joins the non-public entry and library subsets instead of scanning
     * every collection-entry or achievement activity with per-row correlated visibility checks.
     */
    private async countVisible(
        where: FindManyOptions<Activity>["where"],
        viewerUserId?: string,
    ): Promise<number> {
        const viewerId = viewerUserId ?? null;
        const includesCollectionEntry = this.includesActivityType(
            where,
            ActivityType.COLLECTION_ENTRY,
        );
        const includesAchievement = this.includesActivityType(
            where,
            ActivityType.OBTAINED_GAME_ACHIEVEMENT,
        );
        const totalQuery = this.activitiesRepository
            .createQueryBuilder("activity")
            .setFindOptions({ where })
            .select("COUNT(*)", "cnt");
        const hiddenByEntryQuery = includesCollectionEntry
            ? this.activitiesRepository
                  .createQueryBuilder("activity")
                  .innerJoin("activity.collectionEntry", "entry")
                  .setFindOptions({ where })
                  .select("COUNT(*)", "cnt")
                  .andWhere("activity.type = :collectionEntryActivityType", {
                      collectionEntryActivityType:
                          ActivityType.COLLECTION_ENTRY,
                  })
                  .andWhere("entry.visibility IN (:...nonPublicLevels)", {
                      nonPublicLevels: NON_PUBLIC_VISIBILITY_LEVELS,
                  })
                  .andWhere(hiddenNonPublicEntrySql("entry", "viewerId"), {
                      viewerId,
                  })
            : null;

        const [totalRow, hiddenEntryRow, hiddenByLibraryAndAchievements] =
            await Promise.all([
                totalQuery.getRawOne<{ cnt: string }>(),
                hiddenByEntryQuery?.getRawOne<{ cnt: string }>() ?? null,
                (async () => {
                    const hiddenOwnerIds =
                        await this.findHiddenLibraryOwnerIds(viewerId);
                    const [hiddenByLibrary, hiddenAchievement] =
                        await Promise.all([
                            includesCollectionEntry
                                ? this.countHiddenByLibrary(
                                      where,
                                      viewerId,
                                      hiddenOwnerIds,
                                  )
                                : 0,
                            includesAchievement
                                ? this.countHiddenAchievements(
                                      where,
                                      viewerId,
                                      hiddenOwnerIds,
                                  )
                                : 0,
                        ]);
                    return hiddenByLibrary + hiddenAchievement;
                })(),
            ]);

        const total = Number(totalRow?.cnt ?? 0);
        const hidden =
            Number(hiddenEntryRow?.cnt ?? 0) + hiddenByLibraryAndAchievements;
        return Math.max(0, total - hidden);
    }

    /**
     * Partitions hidden achievement activities into two disjoint sets: (1) all achievement
     * activities owned by libraries hidden from the viewer, and (2) achievement activities
     * whose game has a hidden non-public `collection_entry` under a non-hidden library.
     */
    private async countHiddenAchievements(
        where: FindManyOptions<Activity>["where"],
        viewerId: string | null,
        hiddenOwnerIds: string[] | null,
    ): Promise<number> {
        const hiddenByLibraryPromise =
            hiddenOwnerIds !== null && hiddenOwnerIds.length === 0
                ? Promise.resolve(0)
                : (() => {
                      const query = this.activitiesRepository
                          .createQueryBuilder("activity")
                          .innerJoin(
                              "activity.obtainedGameAchievementActivity",
                              "oga",
                          )
                          .setFindOptions({ where })
                          .select("COUNT(*)", "cnt")
                          .andWhere(
                              "activity.type = :obtainedGameAchievementActivityType",
                              {
                                  obtainedGameAchievementActivityType:
                                      ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                              },
                          );

                      if (hiddenOwnerIds !== null) {
                          query.andWhere(
                              "oga.profileUserId IN (:...hiddenOwnerIds)",
                              { hiddenOwnerIds },
                          );
                      } else {
                          query
                              .innerJoin(
                                  Profile,
                                  "lv_profile",
                                  "lv_profile.userId = oga.profileUserId",
                              )
                              .andWhere(
                                  "lv_profile.libraryVisibility IN (:...nonPublicLevels)",
                                  {
                                      nonPublicLevels:
                                          NON_PUBLIC_VISIBILITY_LEVELS,
                                  },
                              )
                              .andWhere(
                                  hiddenNonPublicLibrarySql(
                                      "lv_profile",
                                      "viewerId",
                                  ),
                                  { viewerId },
                              );
                      }

                      return query
                          .getRawOne<{ cnt: string }>()
                          .then((row) => Number(row?.cnt ?? 0));
                  })();

        // Drives from IDX_collection_entry_visibility (non-public entries) instead of scanning every
        // achievement activity; each activity maps to at most one (oga, eg, entry) tuple.
        const entryQuery = this.activitiesRepository
            .createQueryBuilder("activity")
            .innerJoin("activity.obtainedGameAchievementActivity", "oga")
            .innerJoin("oga.externalGame", "eg")
            .innerJoin(
                CollectionEntry,
                "entry",
                "entry.libraryUserId = oga.profileUserId AND entry.gameId = eg.gameId",
            )
            .setFindOptions({ where })
            .select("COUNT(*)", "cnt")
            .andWhere("activity.type = :obtainedGameAchievementActivityType", {
                obtainedGameAchievementActivityType:
                    ActivityType.OBTAINED_GAME_ACHIEVEMENT,
            })
            .andWhere("entry.visibility IN (:...nonPublicLevels)", {
                nonPublicLevels: NON_PUBLIC_VISIBILITY_LEVELS,
            })
            .andWhere(hiddenNonPublicEntrySql("entry", "viewerId"), {
                viewerId,
            });

        if (hiddenOwnerIds === null) {
            entryQuery
                .innerJoin(
                    Profile,
                    "ach_profile",
                    "ach_profile.userId = entry.libraryUserId",
                )
                .andWhere(
                    `(ach_profile.libraryVisibility = :publicVisibility OR NOT (${hiddenNonPublicLibrarySql("ach_profile", "viewerId")}))`,
                    {
                        publicVisibility: LibraryVisibility.Public,
                        viewerId,
                    },
                );
        } else if (hiddenOwnerIds.length > 0) {
            entryQuery.andWhere(
                "entry.libraryUserId NOT IN (:...hiddenOwnerIds)",
                { hiddenOwnerIds },
            );
        }

        const [hiddenByLibrary, hiddenByEntryRow] = await Promise.all([
            hiddenByLibraryPromise,
            entryQuery.getRawOne<{ cnt: string }>(),
        ]);

        return hiddenByLibrary + Number(hiddenByEntryRow?.cnt ?? 0);
    }

    async findLatestBy(
        by: FindManyOptions<Activity>,
        viewerUserId?: string,
    ): Promise<TPaginationData<ActivityResponseDto>> {
        const { skip, take, ...options } = by;
        // offset/limit, not skip/take: the visibility join is many-to-one, so TypeORM's DISTINCT
        // page wrapper (which materializes and sorts every visible activity) is not needed.
        const activityQuery = this.activitiesRepository
            .createQueryBuilder("activity")
            .setFindOptions({
                ...options,
                relations: ACTIVITY_HYDRATION_RELATIONS,
                relationLoadStrategy: "query",
                order: {
                    createdAt: "DESC",
                },
            })
            .offset(skip)
            .limit(take);
        const needsVisibility =
            this.includesActivityType(
                options.where,
                ActivityType.COLLECTION_ENTRY,
            ) ||
            this.includesActivityType(
                options.where,
                ActivityType.OBTAINED_GAME_ACHIEVEMENT,
            );
        if (needsVisibility) {
            this.applyViewerVisibility(
                activityQuery,
                viewerUserId,
                options.where,
            );
        }
        const [activities, count] = needsVisibility
            ? await Promise.all([
                  activityQuery.getMany(),
                  this.countVisible(options.where, viewerUserId),
              ])
            : await activityQuery.getManyAndCount();
        const hydrated = await this.hydrate(activities, viewerUserId);
        return [hydrated, count];
    }

    /** Light keyset scan of what the viewer may see, newest first. */
    async scanVisible({
        cursor,
        limit,
        profileUserIds,
        viewerUserId,
    }: ActivityScanOptions): Promise<ActivityScanRow[]> {
        if (profileUserIds?.length === 0) return [];
        const query = this.activitiesRepository.createQueryBuilder("activity");
        this.applyViewerVisibility(query, viewerUserId);
        query
            .leftJoin("activity.review", "review")
            .leftJoin("activity.post", "post")
            .leftJoin("activity.obtainedGameAchievementActivity", "oga")
            .leftJoin("oga.externalGame", "externalGame")
            .select("activity.id", "id")
            .addSelect("activity.type", "type")
            .addSelect("activity.profileUserId", "profileUserId")
            .addSelect(
                "DATE_FORMAT(activity.createdAt, '%Y-%m-%d %H:%i:%s.%f')",
                "createdAtCursor",
            )
            .addSelect(
                "COALESCE(entry.gameId, review.gameId, post.gameId, externalGame.gameId)",
                "gameId",
            )
            .addSelect("oga.totalObtained", "obtained")
            // Deleting a post is a soft delete, so its activity row stays.
            .andWhere(
                "(activity.type <> :postActivityType OR (post.id IS NOT NULL AND post.deletedAt IS NULL))",
                { postActivityType: ActivityType.POST },
            )
            .orderBy("activity.createdAt", "DESC")
            .addOrderBy("activity.id", "DESC")
            .limit(limit);
        if (profileUserIds) {
            query.andWhere("activity.profileUserId IN (:...profileUserIds)", {
                profileUserIds,
            });
        }
        if (cursor) {
            // MySQL cannot seek an index with a row constructor; the explicit `createdAt <=` can.
            query.andWhere(
                "activity.createdAt <= :cursorCreatedAt AND (activity.createdAt < :cursorCreatedAt OR activity.id < :cursorId)",
                { cursorCreatedAt: cursor.createdAt, cursorId: cursor.id },
            );
        }
        const rows = await query.getRawMany<ActivityScanRow>();
        return rows.map((row) => ({
            ...row,
            gameId: row.gameId == null ? null : Number(row.gameId),
            obtained: Number(row.obtained ?? 0),
        }));
    }

    /** Loads scanned activities, leaving out what the viewer lost access to since the scan. */
    async findScanned(
        ids: string[],
        viewerUserId?: string,
    ): Promise<Map<string, ActivityResponseDto>> {
        if (ids.length === 0) return new Map();
        const activities = await this.activitiesRepository.find({
            where: { id: In(ids) },
            relations: ACTIVITY_HYDRATION_RELATIONS,
            relationLoadStrategy: "query",
        });
        const hydrated = await this.hydrate(activities, viewerUserId);
        // Checked after the load, so nothing hidden in between is returned.
        const visibleQuery = this.activitiesRepository
            .createQueryBuilder("activity")
            .select("activity.id", "id")
            .where("activity.id IN (:...ids)", { ids });
        this.applyViewerVisibility(visibleQuery, viewerUserId);
        const visibleRows = await visibleQuery.getRawMany<{ id: string }>();
        const visibleIds = new Set(visibleRows.map((row) => row.id));
        return new Map(
            hydrated
                .filter((activity) => visibleIds.has(activity.id))
                .map((activity) => [activity.id, activity]),
        );
    }

    async findAllBy(by: FindManyOptions<Activity>) {
        return await this.activitiesRepository.findAndCount(by);
    }

    async findOneBy(by: FindOneOptions<Activity>) {
        return await this.activitiesRepository.findOne(by);
    }

    async findOneByOrFail(
        by: FindOneOptions<Activity>,
        viewerUserId?: string,
    ): Promise<ActivityResponseDto> {
        const activityQuery = this.activitiesRepository
            .createQueryBuilder("activity")
            .setFindOptions({
                ...by,
                relations: ACTIVITY_HYDRATION_RELATIONS,
                relationLoadStrategy: "query",
            });
        this.applyViewerVisibility(activityQuery, viewerUserId);
        const activity = await activityQuery.getOne();
        if (!activity) {
            throw new HttpException("No activity found.", HttpStatus.NOT_FOUND);
        }
        const [hydrated] = await this.hydrate([activity], viewerUserId);
        return hydrated;
    }

    async findLatestExcludingTypes(
        dto: FindLatestActivitiesDto,
        excludedTypes: ActivityType[],
        viewerUserId?: string,
    ) {
        const baseFindOptions = buildBaseFindOptions(dto);
        const profileFilter =
            dto.userId !== undefined ? { profileUserId: dto.userId } : {};
        if (dto.type !== undefined) {
            if (excludedTypes.includes(dto.type)) {
                const empty: TPaginationData<ActivityResponseDto> = [[], 0];
                return empty;
            }
            return await this.findLatestBy(
                {
                    ...baseFindOptions,
                    where: {
                        ...profileFilter,
                        type: dto.type,
                    },
                },
                viewerUserId,
            );
        }
        return await this.findLatestBy(
            {
                ...baseFindOptions,
                where: {
                    ...profileFilter,
                    ...(excludedTypes.length > 0 && {
                        type: Not(In(excludedTypes)),
                    }),
                },
            },
            viewerUserId,
        );
    }

    async findLatest(dto: FindLatestActivitiesDto, viewerUserId?: string) {
        const baseFindOptions = buildBaseFindOptions(dto);
        return await this.findLatestBy(
            {
                ...baseFindOptions,
                where: {
                    ...(dto.userId !== undefined && {
                        profileUserId: dto.userId,
                    }),
                    ...(dto.type !== undefined && { type: dto.type }),
                },
            },
            viewerUserId,
        );
    }
}
