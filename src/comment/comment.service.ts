import {
    BadRequestException,
    HttpException,
    HttpStatus,
    Injectable,
    Logger,
    Optional,
} from "@nestjs/common";
import { FindCommentsCursorDto } from "./dto/find-comments-cursor.dto";
import { FindCommentsCursorResponseDto } from "./dto/find-comments-cursor-response.dto";
import { decodeCommentCursor, encodeCommentCursor } from "./comment-cursor";
import { ReviewComment } from "./entity/review-comment.entity";
import { DataSource, EntityManager, In, IsNull, Repository } from "typeorm";
import { CreateCommentDto } from "./dto/create-comment.dto";
import {
    CommentSourceToStatisticsSource,
    CommentSourceType,
} from "./comment.constants";
import {
    deactivateStatisticsSource,
    createStatisticsTarget,
} from "../statistics/statistics-target.repository";
import { FindAllCommentsDto } from "./dto/find-all-comments.dto";
import { buildBaseFindOptions } from "../utils/buildBaseFindOptions";
import type { TPaginationData } from "../utils/pagination/pagination-response.dto";
import { UpdateCommentDto } from "./dto/update-comment.dto";
import { DeleteCommentDto } from "./dto/delete-comment.dto";
import { BaseFindDto } from "../utils/base-find.dto";
import { UserComment } from "./entity/user-comment.entity";
import { ActivityComment } from "./entity/activity-comment.entity";
import { match } from "ts-pattern";
import { PostComment } from "./entity/post-comment.entity";
import type { AnyComment } from "./comment.types";
import { Review } from "../reviews/entities/review.entity";
import { Post } from "../posts/entity/post.entity";
import { appendNotificationIntent } from "../notifications/notifications-outbox.service";
import {
    lockNotificationRoot,
    NotificationsLifecycleService,
} from "../notifications/notifications-lifecycle.service";
import { AchievementsQueueService } from "../achievements/achievements-queue/achievements-queue.service";
import { LibraryAccessService } from "../libraries/library-access.service";
import {
    audienceSatisfiesLevel,
    isEntryVisible,
    LibraryAudience,
    LibraryVisibility,
} from "../libraries/library-visibility.constants";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { ContentTranslationSourceType } from "../translation/translation.registry";
import { hasVisibleText } from "../translation/translation.text";
import { sanitizeUserHtml } from "../utils/sanitize-user-html";

const COMMENT_TRANSLATION_SOURCE = {
    [CommentSourceType.REVIEW]: ContentTranslationSourceType.REVIEW_COMMENT,
    [CommentSourceType.ACTIVITY]: ContentTranslationSourceType.ACTIVITY_COMMENT,
    [CommentSourceType.POST]: ContentTranslationSourceType.POST_COMMENT,
} satisfies Record<CommentSourceType, ContentTranslationSourceType>;

interface ActivityVisibilityRow {
    profileUserId: string;
    postId: string | null;
    visiblePostId: string | null;
    collectionId: string | null;
    collectionIsPublic: number | boolean | null;
    collectionLibraryUserId: string | null;
    collectionEntryId: string | null;
    entryLibraryUserId: string | null;
    entryVisibility: LibraryVisibility | null;
    obtainedGameAchievementActivityId: number | null;
    achievementGameId: number | string | null;
}

interface BatchActivityCommentVisibilityRow extends ActivityVisibilityRow {
    commentId: string;
    collectionLibraryVisibility: LibraryVisibility | null;
    entryLibraryVisibility: LibraryVisibility | null;
    achievementLibraryVisibility: LibraryVisibility | null;
    achievementEntryVisibility: LibraryVisibility | null;
}

function needsFollowCheck(
    libraryVisibility: LibraryVisibility,
    entryVisibility: LibraryVisibility = LibraryVisibility.Public,
): boolean {
    return (
        libraryVisibility !== LibraryVisibility.Private &&
        entryVisibility !== LibraryVisibility.Private &&
        (libraryVisibility === LibraryVisibility.Followers ||
            entryVisibility === LibraryVisibility.Followers)
    );
}

const ACTIVITY_VISIBILITY_COLUMNS = `a.profileUserId,
                    a.postId,
                    p.id AS visiblePostId,
                    a.collectionId,
                    c.isPublic AS collectionIsPublic,
                    c.libraryUserId AS collectionLibraryUserId,
                    a.collectionEntryId,
                    ce.libraryUserId AS entryLibraryUserId,
                    ce.visibility AS entryVisibility,
                    a.obtainedGameAchievementActivityId,
                    eg.gameId AS achievementGameId`;

const ACTIVITY_VISIBILITY_JOINS = `LEFT JOIN post p ON p.id = a.postId AND p.deletedAt IS NULL
             LEFT JOIN collection c ON c.id = a.collectionId
             LEFT JOIN collection_entry ce ON ce.id = a.collectionEntryId
             LEFT JOIN obtained_game_achievement_activity ogaa ON ogaa.id = a.obtainedGameAchievementActivityId
             LEFT JOIN game_external_game eg ON eg.id = ogaa.externalGameId`;

@Injectable()
export class CommentService {
    private logger = new Logger(CommentService.name);

    constructor(
        private readonly dataSource: DataSource,
        private readonly libraryAccessService: LibraryAccessService,
        private readonly contentTranslationQueue: ContentTranslationQueueService,
        private readonly notificationsLifecycleService?: NotificationsLifecycleService,
        @Optional()
        private readonly achievementsQueueService?: AchievementsQueueService,
    ) {}

    private getTargetRepository(
        commentSourceType: CommentSourceType,
    ): Repository<AnyComment> {
        return match<CommentSourceType, Repository<any>>(commentSourceType)
            .with(CommentSourceType.REVIEW, () =>
                this.dataSource.getRepository(ReviewComment),
            )
            .with(CommentSourceType.ACTIVITY, () =>
                this.dataSource.getRepository(ActivityComment),
            )
            .with(CommentSourceType.POST, () =>
                this.dataSource.getRepository(PostComment),
            )
            .exhaustive();
    }

    private getTargetRelationIdProperty(commentSourceType: CommentSourceType) {
        return match(commentSourceType)
            .with(CommentSourceType.REVIEW, () => "reviewId")
            .with(CommentSourceType.ACTIVITY, () => "activityId")
            .with(CommentSourceType.POST, () => "postId")
            .exhaustive();
    }

    private async isSourceReadable(
        sourceType: CommentSourceType,
        sourceId: string,
        viewerId?: string,
    ): Promise<boolean> {
        if (sourceType === CommentSourceType.REVIEW) {
            return true;
        }
        if (sourceType === CommentSourceType.POST) {
            const rows: unknown[] = await this.dataSource.query(
                "SELECT 1 FROM post WHERE id = ? AND deletedAt IS NULL LIMIT 1",
                [sourceId],
            );
            return rows.length > 0;
        }

        const [activity]: ActivityVisibilityRow[] = await this.dataSource.query(
            `SELECT ${ACTIVITY_VISIBILITY_COLUMNS}
             FROM activity a
             ${ACTIVITY_VISIBILITY_JOINS}
             WHERE a.id = ?
             LIMIT 1`,
            [sourceId],
        );
        if (!activity) return false;
        if (activity.postId && !activity.visiblePostId) return false;

        let cachedOwnerId: string | undefined;
        let cachedAccess:
            | Awaited<ReturnType<LibraryAccessService["resolve"]>>
            | undefined;
        const resolveAccess = async (ownerId: string) => {
            if (cachedAccess && cachedOwnerId === ownerId) return cachedAccess;
            cachedOwnerId = ownerId;
            cachedAccess = await this.libraryAccessService.resolve(
                viewerId,
                ownerId,
            );
            return cachedAccess;
        };

        if (activity.collectionId) {
            if (!activity.collectionLibraryUserId) return false;
            if (viewerId !== activity.collectionLibraryUserId) {
                if (!Number(activity.collectionIsPublic)) return false;
                const access = await resolveAccess(
                    activity.collectionLibraryUserId,
                );
                if (!access.canViewLibrary) return false;
            }
        }
        if (activity.collectionEntryId) {
            if (!activity.entryLibraryUserId || !activity.entryVisibility) {
                return false;
            }
            const access = await resolveAccess(activity.entryLibraryUserId);
            if (!access.visibleEntryLevels.includes(activity.entryVisibility)) {
                return false;
            }
        }
        if (activity.obtainedGameAchievementActivityId != null) {
            const hidden =
                await this.libraryAccessService.hiddenGameIdsForViewer(
                    viewerId,
                    activity.profileUserId,
                );
            if (
                hidden === null ||
                activity.achievementGameId == null ||
                hidden.includes(Number(activity.achievementGameId))
            ) {
                return false;
            }
        }
        return true;
    }

    /**
     * Comment ids whose parent post or activity the viewer may read.
     * Batched for the translation read endpoint (up to 50 ids): one indexed join query,
     * plus at most one batched `user_follow` query when a signed-in viewer hits followers-only items.
     */
    async filterVisibleCommentIds(
        sourceType: CommentSourceType,
        viewerId: string | undefined,
        commentIds: string[],
    ): Promise<string[]> {
        if (commentIds.length === 0) return [];
        if (sourceType === CommentSourceType.REVIEW) return commentIds;

        if (sourceType === CommentSourceType.POST) {
            const rows: Array<{ id: string }> = await this.dataSource.query(
                `SELECT pc.id
                 FROM post_comment pc
                 INNER JOIN post p ON p.id = pc.postId AND p.deletedAt IS NULL
                 WHERE pc.id IN (?)`,
                [commentIds],
            );
            return rows.map((row) => row.id);
        }

        const rows: BatchActivityCommentVisibilityRow[] =
            await this.dataSource.query(
                `SELECT ac.id AS commentId,
                        ${ACTIVITY_VISIBILITY_COLUMNS},
                        cp.libraryVisibility AS collectionLibraryVisibility,
                        ep.libraryVisibility AS entryLibraryVisibility,
                        ap.libraryVisibility AS achievementLibraryVisibility,
                        ace.visibility AS achievementEntryVisibility
                 FROM activity_comment ac
                 INNER JOIN activity a ON a.id = ac.activityId
                 ${ACTIVITY_VISIBILITY_JOINS}
                 LEFT JOIN profile cp ON cp.userId = c.libraryUserId
                 LEFT JOIN profile ep ON ep.userId = ce.libraryUserId
                 LEFT JOIN profile ap ON ap.userId = a.profileUserId
                 LEFT JOIN collection_entry ace ON ace.libraryUserId = a.profileUserId AND ace.gameId = eg.gameId
                 WHERE ac.id IN (?)`,
                [commentIds],
            );

        const followedOwnerIds = await this.loadFollowedActivityOwners(
            viewerId,
            rows,
        );

        return rows
            .filter((row) =>
                this.isBatchActivityRowReadable(
                    row,
                    viewerId,
                    followedOwnerIds,
                ),
            )
            .map((row) => row.commentId);
    }

    private async loadFollowedActivityOwners(
        viewerId: string | undefined,
        rows: BatchActivityCommentVisibilityRow[],
    ): Promise<Set<string>> {
        if (!viewerId) return new Set();

        const ownersToCheck = new Set<string>();
        for (const row of rows) {
            if (row.postId && !row.visiblePostId) continue;

            if (
                row.collectionId &&
                row.collectionLibraryUserId &&
                row.collectionLibraryUserId !== viewerId &&
                Number(row.collectionIsPublic) &&
                needsFollowCheck(
                    row.collectionLibraryVisibility ?? LibraryVisibility.Public,
                )
            ) {
                ownersToCheck.add(row.collectionLibraryUserId);
            }
            if (
                row.collectionEntryId &&
                row.entryLibraryUserId &&
                row.entryLibraryUserId !== viewerId &&
                row.entryVisibility &&
                needsFollowCheck(
                    row.entryLibraryVisibility ?? LibraryVisibility.Public,
                    row.entryVisibility,
                )
            ) {
                ownersToCheck.add(row.entryLibraryUserId);
            }
            if (
                row.obtainedGameAchievementActivityId != null &&
                row.achievementGameId != null &&
                row.profileUserId !== viewerId &&
                needsFollowCheck(
                    row.achievementLibraryVisibility ??
                        LibraryVisibility.Public,
                    row.achievementEntryVisibility ?? LibraryVisibility.Public,
                )
            ) {
                ownersToCheck.add(row.profileUserId);
            }
        }
        if (ownersToCheck.size === 0) return new Set();

        const follows: Array<{ followedUserId: string }> =
            await this.dataSource.query(
                `SELECT followedUserId
                 FROM user_follow
                 WHERE followerUserId = ? AND followedUserId IN (?)`,
                [viewerId, [...ownersToCheck]],
            );
        return new Set(follows.map((follow) => follow.followedUserId));
    }

    private isBatchActivityRowReadable(
        row: BatchActivityCommentVisibilityRow,
        viewerId: string | undefined,
        followedOwnerIds: ReadonlySet<string>,
    ): boolean {
        if (row.postId && !row.visiblePostId) return false;

        const audienceFor = (ownerId: string) =>
            ownerId === viewerId
                ? LibraryAudience.Owner
                : followedOwnerIds.has(ownerId)
                  ? LibraryAudience.Follower
                  : LibraryAudience.Everyone;

        if (row.collectionId) {
            if (!row.collectionLibraryUserId) return false;
            if (viewerId !== row.collectionLibraryUserId) {
                if (!Number(row.collectionIsPublic)) return false;
                const libVis =
                    row.collectionLibraryVisibility ?? LibraryVisibility.Public;
                if (
                    !audienceSatisfiesLevel(
                        audienceFor(row.collectionLibraryUserId),
                        libVis,
                    )
                ) {
                    return false;
                }
            }
        }
        if (row.collectionEntryId) {
            if (!row.entryLibraryUserId || !row.entryVisibility) return false;
            const libVis =
                row.entryLibraryVisibility ?? LibraryVisibility.Public;
            if (
                !isEntryVisible(
                    audienceFor(row.entryLibraryUserId),
                    libVis,
                    row.entryVisibility,
                )
            ) {
                return false;
            }
        }
        if (row.obtainedGameAchievementActivityId != null) {
            if (row.achievementGameId == null) return false;
            const libVis =
                row.achievementLibraryVisibility ?? LibraryVisibility.Public;
            const entryVis =
                row.achievementEntryVisibility ?? LibraryVisibility.Public;
            if (
                !isEntryVisible(
                    audienceFor(row.profileUserId),
                    libVis,
                    entryVis,
                )
            ) {
                return false;
            }
        }
        return true;
    }

    async findAll(
        dto: FindAllCommentsDto,
        viewerId?: string,
    ): Promise<TPaginationData<AnyComment>> {
        const targetRepository = this.getTargetRepository(dto.sourceType);
        if (
            !(await this.isSourceReadable(
                dto.sourceType,
                dto.sourceId,
                viewerId,
            ))
        ) {
            return [[], 0];
        }

        const baseFindOptions = buildBaseFindOptions(dto);

        switch (dto.sourceType) {
            case CommentSourceType.REVIEW:
                return await targetRepository.findAndCount({
                    ...baseFindOptions,
                    where: {
                        reviewId: dto.sourceId,
                        // Only returns top-level comments, excluding comments of comments in the main list
                        childOfId: IsNull(),
                    },
                    relations: {
                        // Includes comments of comments in a list in each element
                        parentOf: true,
                    },
                });
            case CommentSourceType.ACTIVITY:
                return await targetRepository.findAndCount({
                    ...baseFindOptions,
                    where: {
                        activityId: dto.sourceId,
                        // Only returns top-level comments, excluding comments of comments in the main list
                        childOfId: IsNull(),
                    },
                    relations: {
                        // Includes comments of comments in a list in each element
                        parentOf: true,
                    },
                });
            case CommentSourceType.POST:
                return await targetRepository.findAndCount({
                    ...baseFindOptions,
                    where: {
                        postId: dto.sourceId,
                        // Only returns top-level comments, excluding comments of comments in the main list
                        childOfId: IsNull(),
                    },
                    relations: {
                        // Includes comments of comments in a list in each element
                        parentOf: true,
                    },
                });
            default:
                throw new HttpException(
                    "Invalid source type for comment",
                    HttpStatus.BAD_REQUEST,
                );
        }
    }

    private static formatCursorDate(date: Date | string): string {
        if (typeof date === "string") {
            if (date.includes("T") || date.endsWith("Z")) {
                return CommentService.formatCursorDate(new Date(date));
            }
            return date;
        }
        return `${date.toISOString().replace("T", " ").replace("Z", "")}000`;
    }

    async findAllCursor(
        dto: FindCommentsCursorDto,
        viewerId?: string,
    ): Promise<FindCommentsCursorResponseDto> {
        const startCursor = dto.cursor?.trim()
            ? decodeCommentCursor(dto.cursor)
            : null;

        if (
            !(await this.isSourceReadable(
                dto.sourceType,
                dto.sourceId,
                viewerId,
            ))
        ) {
            return {
                data: [],
                nextCursor: null,
                hasNextPage: false,
                totalItems: 0,
            };
        }

        const targetRepository = this.getTargetRepository(dto.sourceType);
        const relationIdProperty = this.getTargetRelationIdProperty(
            dto.sourceType,
        );
        const limit = dto.limit ?? 20;

        const query = targetRepository
            .createQueryBuilder("comment")
            .where(`comment.${relationIdProperty} = :sourceId`, {
                sourceId: dto.sourceId,
            })
            .andWhere("comment.childOfId IS NULL")
            .addSelect(
                "DATE_FORMAT(comment.createdAt, '%Y-%m-%d %H:%i:%s.%f')",
                "comment_cursor_created_at",
            );

        if (startCursor) {
            query.andWhere(
                "comment.createdAt >= :cursorCreatedAt AND (comment.createdAt > :cursorCreatedAt OR comment.id > :cursorId)",
                {
                    cursorCreatedAt: startCursor.createdAt,
                    cursorId: startCursor.id,
                },
            );
        }

        query
            .orderBy("comment.createdAt", "ASC")
            .addOrderBy("comment.id", "ASC")
            .limit(limit + 1);

        const [{ entities, raw }, totalItems] = await Promise.all([
            query.getRawAndEntities(),
            targetRepository.count({
                where: {
                    [relationIdProperty]: dto.sourceId,
                    childOfId: IsNull(),
                } as any,
            }),
        ]);

        const hasNextPage = entities.length > limit;
        const page = hasNextPage ? entities.slice(0, limit) : entities;
        if (page.length > 0) {
            // Load replies separately so a one-to-many join does not multiply rows under LIMIT.
            const children = await targetRepository.find({
                where: {
                    childOfId: In(page.map((comment) => comment.id)),
                } as any,
                order: {
                    createdAt: "ASC",
                    id: "ASC",
                } as any,
            });
            const childrenByParent = new Map<string, AnyComment[]>();
            for (const child of children) {
                if (!child.childOfId) continue;
                const list = childrenByParent.get(child.childOfId) ?? [];
                list.push(child);
                childrenByParent.set(child.childOfId, list);
            }
            for (const comment of page) {
                (comment as unknown as { parentOf?: AnyComment[] }).parentOf =
                    childrenByParent.get(comment.id) ?? [];
            }
        }
        let nextCursor: string | null = null;
        if (hasNextPage && page.length > 0) {
            const lastComment = page[page.length - 1];
            const lastRaw = raw.find(
                (row) => row.comment_id === lastComment.id,
            );
            const createdAt =
                lastRaw?.comment_cursor_created_at ?? lastComment.createdAt;
            nextCursor = encodeCommentCursor({
                createdAt: CommentService.formatCursorDate(createdAt),
                id: lastComment.id,
            });
        }

        return {
            data: page as unknown as FindCommentsCursorResponseDto["data"],
            nextCursor,
            hasNextPage,
            totalItems,
        };
    }

    /** Comments authored by a user across the three comment tables. */
    async countByUserId(userId: string): Promise<number> {
        const counts = await Promise.all(
            [ReviewComment, ActivityComment, PostComment].map((entity) =>
                this.dataSource
                    .getRepository(entity)
                    .countBy({ profileUserId: userId }),
            ),
        );
        return counts.reduce((total, count) => total + count, 0);
    }

    async findOneById(
        sourceType: CommentSourceType,
        commentId: string,
    ): Promise<AnyComment | null> {
        const targetRepository = this.getTargetRepository(sourceType);
        return targetRepository.findOneBy({
            id: commentId,
        });
    }

    async findOneByIdOrFail(
        sourceType: CommentSourceType,
        commentId: string,
        viewerId?: string,
    ): Promise<AnyComment> {
        const comment = await this.findOneById(sourceType, commentId);
        const rootId = comment
            ? (comment as unknown as Record<string, string | undefined>)[
                  this.getTargetRelationIdProperty(sourceType)
              ]
            : undefined;
        if (
            !comment ||
            !rootId ||
            !(await this.isSourceReadable(sourceType, rootId, viewerId))
        ) {
            throw new HttpException(
                "No comment found for given criteria",
                HttpStatus.NOT_FOUND,
            );
        }

        return comment;
    }

    async findAllChildrenById(
        sourceType: CommentSourceType,
        commentId: string,
        dto: BaseFindDto<UserComment>,
        viewerId?: string,
    ): Promise<AnyComment[]> {
        const targetRepository = this.getTargetRepository(sourceType);
        if (sourceType !== CommentSourceType.REVIEW) {
            const parent = await targetRepository.findOneBy({ id: commentId });
            const rootId = parent
                ? (parent as unknown as Record<string, string | undefined>)[
                      this.getTargetRelationIdProperty(sourceType)
                  ]
                : undefined;
            if (
                !rootId ||
                !(await this.isSourceReadable(sourceType, rootId, viewerId))
            ) {
                return [];
            }
        }

        const baseFindOptions = buildBaseFindOptions(dto);

        return await targetRepository.find({
            ...baseFindOptions,
            where: {
                childOfId: commentId,
            },
        });
    }

    private sanitizeContent(rawContent: string): string {
        const content = sanitizeUserHtml(rawContent);
        if (!hasVisibleText(content)) {
            throw new BadRequestException("Comment must include visible text.");
        }
        return content;
    }

    async create(userId: string, dto: CreateCommentDto) {
        const { sourceType, sourceId, childOf, replyToId } = dto;
        const content = this.sanitizeContent(dto.content);

        const targetEntity = match<CommentSourceType, any>(sourceType)
            .with(CommentSourceType.REVIEW, () => ReviewComment)
            .with(CommentSourceType.ACTIVITY, () => ActivityComment)
            .with(CommentSourceType.POST, () => PostComment)
            .exhaustive();

        const targetRelationProperty =
            this.getTargetRelationIdProperty(sourceType);

        const rootType = match<
            CommentSourceType,
            "review" | "post" | "activity"
        >(sourceType)
            .with(CommentSourceType.REVIEW, () => "review")
            .with(CommentSourceType.ACTIVITY, () => "activity")
            .with(CommentSourceType.POST, () => "post")
            .exhaustive();

        const insertedEntry = await this.dataSource.transaction(
            async (manager) => {
                let rootOwnerId: string | null = null;
                if (sourceType === CommentSourceType.REVIEW) {
                    const review = await manager
                        .getRepository(Review)
                        .findOneBy({ id: sourceId });
                    if (!review) {
                        throw new HttpException(
                            "Target review not found",
                            HttpStatus.NOT_FOUND,
                        );
                    }
                    rootOwnerId = review.profileUserId;
                } else if (sourceType === CommentSourceType.POST) {
                    const post = await manager
                        .getRepository(Post)
                        .findOneBy({ id: sourceId });
                    if (!post) {
                        throw new HttpException(
                            "Target post not found",
                            HttpStatus.NOT_FOUND,
                        );
                    }
                    rootOwnerId = post.profileUserId;
                } else if (sourceType === CommentSourceType.ACTIVITY) {
                    const activity = await lockNotificationRoot(
                        manager,
                        "activity",
                        sourceId,
                        {
                            viewerId: userId,
                            libraryAccess: this.libraryAccessService,
                        },
                    );
                    if (!activity) {
                        throw new HttpException(
                            "Target activity not found",
                            HttpStatus.NOT_FOUND,
                        );
                    }
                    rootOwnerId = activity.profileUserId;
                }

                let parentComment: AnyComment | null = null;
                if (childOf) {
                    parentComment =
                        (await manager
                            .getRepository<AnyComment>(targetEntity)
                            .findOneBy({ id: childOf } as any)) || null;
                    if (!parentComment) {
                        throw new HttpException(
                            "Parent comment not found",
                            HttpStatus.NOT_FOUND,
                        );
                    }
                    if (parentComment.childOfId != null) {
                        throw new HttpException(
                            "Deep-nested comments are not allowed. Comments must be a children of a single comment.",
                            HttpStatus.BAD_REQUEST,
                        );
                    }
                    const parentRootId = (parentComment as any)[
                        targetRelationProperty
                    ];
                    if (parentRootId !== sourceId) {
                        throw new HttpException(
                            "Parent comment belongs to a different root",
                            HttpStatus.BAD_REQUEST,
                        );
                    }
                }

                let repliedComment = parentComment;
                if (replyToId && replyToId !== childOf) {
                    repliedComment = childOf
                        ? await manager
                              .getRepository<AnyComment>(targetEntity)
                              .findOneBy({
                                  id: replyToId,
                                  childOfId: childOf,
                              } as any)
                        : null;
                    if (!repliedComment) {
                        throw new HttpException(
                            "Replied comment is not part of this thread",
                            HttpStatus.BAD_REQUEST,
                        );
                    }
                }

                const commentRepo =
                    manager.getRepository<AnyComment>(targetEntity);
                const newComment = commentRepo.create({
                    profileUserId: userId,
                    content,
                    childOfId: childOf || null,
                    statisticsTargetId: await createStatisticsTarget(
                        manager,
                        CommentSourceToStatisticsSource[sourceType],
                    ),
                    [targetRelationProperty]: sourceId,
                } as any);
                const savedComment = (await commentRepo.save(
                    newComment as any,
                )) as AnyComment;

                if (childOf && parentComment) {
                    // The person answered and the thread's author, once each.
                    const answered = new Map<string, AnyComment>();
                    for (const comment of [repliedComment, parentComment]) {
                        if (
                            comment?.profileUserId &&
                            comment.profileUserId !== userId &&
                            !answered.has(comment.profileUserId)
                        ) {
                            answered.set(comment.profileUserId, comment);
                        }
                    }
                    for (const [recipientUserId, comment] of answered) {
                        await appendNotificationIntent(manager, {
                            eventType: "comment.replied",
                            eventVersion: 1,
                            occurredAt: new Date(),
                            recipientUserId,
                            actorUserId: userId,
                            payload: {
                                commentId: savedComment.id,
                                parentCommentId: parentComment.id,
                                ...(comment.id !== parentComment.id && {
                                    repliedCommentId: comment.id,
                                }),
                                rootType,
                                rootId: sourceId,
                            },
                        });
                    }
                } else if (rootOwnerId && rootOwnerId !== userId) {
                    await appendNotificationIntent(manager, {
                        eventType: "comment.created",
                        eventVersion: 1,
                        occurredAt: new Date(),
                        recipientUserId: rootOwnerId,
                        actorUserId: userId,
                        payload: {
                            commentId: savedComment.id,
                            rootType,
                            rootId: sourceId,
                        },
                    });
                }

                return savedComment;
            },
        );

        void this.contentTranslationQueue.enqueue(
            COMMENT_TRANSLATION_SOURCE[sourceType],
            insertedEntry.id,
        );

        this.achievementsQueueService?.addTrackingJob({
            userId,
            metric: "comments_written",
        });

        return insertedEntry;
    }

    async update(userId: string, commentId: string, dto: UpdateCommentDto) {
        const content = this.sanitizeContent(dto.content);
        const targetRepository = this.getTargetRepository(dto.sourceType);

        const result = await targetRepository.update(
            {
                profileUserId: userId,
                id: commentId,
            },
            {
                content,
            },
        );
        if (result.affected)
            void this.contentTranslationQueue.enqueue(
                COMMENT_TRANSLATION_SOURCE[dto.sourceType],
                commentId,
            );
    }

    async delete(
        userId: string,
        commentId: string,
        dto: DeleteCommentDto,
        manager?: EntityManager,
    ) {
        const targetRepository = this.getTargetRepository(dto.sourceType);
        const exec = async (manager: EntityManager) => {
            const repository = manager.getRepository(targetRepository.target);
            const comment = await repository.findOne({
                where: { profileUserId: userId, id: commentId } as any,
                lock: { mode: "pessimistic_write" },
            });
            if (!comment) return;
            await deactivateStatisticsSource(
                manager,
                CommentSourceToStatisticsSource[dto.sourceType],
                commentId,
            );
            const result = await repository.delete({
                profileUserId: userId,
                id: commentId,
            } as any);
            if (result.affected) {
                await this.notificationsLifecycleService?.invalidateComment(
                    commentId,
                    manager,
                );
            }
        };
        if (manager) await exec(manager);
        else await this.dataSource.transaction(exec);
    }
}
