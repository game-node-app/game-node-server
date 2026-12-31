import { HttpException, HttpStatus } from "@nestjs/common";
import type { DataSource, EntityManager } from "typeorm";
import { CapturesService } from "../captures/captures.service";
import { CommentSourceType } from "../comment/comment.constants";
import { CommentService } from "../comment/comment.service";
import { PostsService } from "../posts/posts.service";
import { ProfileService } from "../profile/profile.service";
import { ReviewsService } from "../reviews/reviews.service";
import {
    ReportContentAction,
    ReportSourceType,
    ReportUserAction,
} from "./report.constants";
import type { HandleReportRequestDto } from "./dto/handle-report-request.dto";
import type {
    ReportProfileField,
    ReportTargetSnapshot,
} from "./report.constants";

export interface ReportTarget {
    /** Author of the reported content; the report stores it as `targetProfileUserId`. */
    authorId: string;
    snapshot: ReportTargetSnapshot;
}

/** Storage or showcase cleanup that cannot join the transaction; runs after commit. */
export type ReportTargetCleanup = () => Promise<void>;

export interface ReportTargetHandler {
    /** Without a viewer only existence is checked, so staff still find private content. */
    find(id: string, viewerId?: string): Promise<ReportTarget | null>;
    /** `profileFields` is only set for profiles, which are cleared in parts instead of removed. */
    remove(
        manager: EntityManager,
        authorId: string,
        id: string,
        profileFields?: ReportProfileField[],
    ): Promise<ReportTargetCleanup | undefined>;
}

/** Refuses contradictory decisions; shared by the handler and the MCP preview. */
export function assertReportDecision(
    sourceType: ReportSourceType,
    dto: HandleReportRequestDto,
) {
    const removesContent = dto.contentAction === ReportContentAction.REMOVE;
    const clearsProfile =
        removesContent && sourceType === ReportSourceType.PROFILE;
    if (clearsProfile && !dto.profileFields?.length) {
        throw new HttpException(
            "A profile cannot be removed. Choose which profile fields to clear.",
            HttpStatus.BAD_REQUEST,
        );
    }
    if (!clearsProfile && dto.profileFields) {
        throw new HttpException(
            "Profile fields can only be cleared by removing content from a reported profile.",
            HttpStatus.BAD_REQUEST,
        );
    }
    if (
        dto.authorMessage &&
        !removesContent &&
        dto.userAction === ReportUserAction.NONE
    ) {
        throw new HttpException(
            "A dismissed report does not notify the author, so it cannot carry a message.",
            HttpStatus.BAD_REQUEST,
        );
    }
}

export interface ReportTargetServices {
    dataSource: DataSource;
    reviewsService: ReviewsService;
    postsService: PostsService;
    commentService: CommentService;
    capturesService: CapturesService;
    profileService: ProfileService;
}

/** `bigint` columns come back as strings from MySQL; snapshots need real numbers. */
const toNumber = (value: string | number | null | undefined) =>
    value == null ? null : Number(value);

const isNotFound = (error: unknown) =>
    error instanceof HttpException &&
    error.getStatus() === HttpStatus.NOT_FOUND;

const COMMENT_ROOT_COLUMN = {
    [CommentSourceType.REVIEW]: "reviewId",
    [CommentSourceType.ACTIVITY]: "activityId",
    [CommentSourceType.POST]: "postId",
} as const;

export function buildReportTargetHandlers({
    dataSource,
    reviewsService,
    postsService,
    commentService,
    capturesService,
    profileService,
}: ReportTargetServices): Record<ReportSourceType, ReportTargetHandler> {
    const findRootGameId = async (
        sourceType: CommentSourceType,
        rootId: string,
    ): Promise<number | null> => {
        if (sourceType === CommentSourceType.REVIEW) {
            const review = await reviewsService.findOneById(rootId);
            return review ? toNumber(review.gameId) : null;
        }
        if (sourceType === CommentSourceType.POST) {
            const post = await postsService.findOneById(rootId);
            return post ? toNumber(post.gameId) : null;
        }
        // Activity has no gameId of its own; it comes from whatever the activity points at.
        const [activity] = await dataSource.query(
            `SELECT COALESCE(r.gameId, p.gameId, ce.gameId, eg.gameId) AS gameId
             FROM activity a
             LEFT JOIN review r ON r.id = a.reviewId
             LEFT JOIN post p ON p.id = a.postId AND p.deletedAt IS NULL
             LEFT JOIN collection_entry ce ON ce.id = a.collectionEntryId
             LEFT JOIN obtained_game_achievement_activity ogaa
                 ON ogaa.id = a.obtainedGameAchievementActivityId
             LEFT JOIN game_external_game eg ON eg.id = ogaa.externalGameId
             WHERE a.id = ?
             LIMIT 1`,
            [rootId],
        );
        return toNumber(activity?.gameId);
    };

    const findComment = async (
        sourceType: CommentSourceType,
        id: string,
        viewerId?: string,
    ) => {
        if (!viewerId) return commentService.findOneById(sourceType, id);
        try {
            return await commentService.findOneByIdOrFail(
                sourceType,
                id,
                viewerId,
            );
        } catch (error) {
            if (isNotFound(error)) return null;
            throw error;
        }
    };

    const commentHandler = (
        sourceType: CommentSourceType,
    ): ReportTargetHandler => ({
        find: async (id, viewerId) => {
            const comment = await findComment(sourceType, id, viewerId);
            if (!comment) return null;
            const rootId = (
                comment as unknown as Record<string, string | undefined>
            )[COMMENT_ROOT_COLUMN[sourceType]];
            return {
                authorId: comment.profileUserId,
                snapshot: {
                    text: comment.content,
                    rootId: rootId ?? null,
                    gameId: rootId
                        ? await findRootGameId(sourceType, rootId)
                        : null,
                },
            };
        },
        remove: async (manager, authorId, id) => {
            await commentService.delete(authorId, id, { sourceType }, manager);
            return undefined;
        },
    });

    return {
        [ReportSourceType.REVIEW]: {
            find: async (id) => {
                const review = await reviewsService.findOneById(id);
                if (!review) return null;
                return {
                    authorId: review.profileUserId,
                    snapshot: {
                        text: review.content,
                        gameId: toNumber(review.gameId),
                    },
                };
            },
            remove: async (manager, authorId, id) => {
                try {
                    await reviewsService.delete(authorId, id, manager);
                } catch (error) {
                    // Reports can outlive their content; an absent target is already removed.
                    if (!isNotFound(error)) throw error;
                }
                return undefined;
            },
        },
        [ReportSourceType.PROFILE]: {
            find: async (id) => {
                const profile = await profileService.findOneById(id);
                if (!profile) return null;
                const images = [profile.avatar, profile.banner]
                    .filter((image) => image != null)
                    .map((image) => `${image.filename}.${image.extension}`);
                return {
                    authorId: profile.userId,
                    snapshot: {
                        text: profile.bio,
                        username: profile.username,
                        images,
                    },
                };
            },
            remove: (manager, _authorId, id, profileFields = []) =>
                profileService.clearFields(manager, id, profileFields),
        },
        [ReportSourceType.POST]: {
            find: async (id) => {
                const post = await postsService.findOneById(id);
                if (!post) return null;
                return {
                    authorId: post.profileUserId,
                    snapshot: {
                        text: post.content,
                        gameId: toNumber(post.gameId),
                    },
                };
            },
            remove: async (manager, authorId, id) => {
                await postsService.delete(authorId, id, manager);
                return undefined;
            },
        },
        [ReportSourceType.REVIEW_COMMENT]: commentHandler(
            CommentSourceType.REVIEW,
        ),
        [ReportSourceType.ACTIVITY_COMMENT]: commentHandler(
            CommentSourceType.ACTIVITY,
        ),
        [ReportSourceType.POST_COMMENT]: commentHandler(CommentSourceType.POST),
        [ReportSourceType.CAPTURE]: {
            find: async (id, viewerId) => {
                const capture = await capturesService.findCaptureForReport(
                    id,
                    viewerId,
                );
                if (!capture) return null;
                return {
                    authorId: capture.profileUserId,
                    snapshot: {
                        text: capture.caption,
                        images: capture.storageKey ? [capture.storageKey] : [],
                        gameId: toNumber(capture.gameId),
                    },
                };
            },
            remove: async (manager, authorId, id) => {
                try {
                    return await capturesService.removeCaptureRow(
                        manager,
                        authorId,
                        id,
                    );
                } catch (error) {
                    if (!isNotFound(error)) throw error;
                }
            },
        },
        [ReportSourceType.CAPTURE_COMMENT]: {
            find: async (id, viewerId) => {
                const found = await capturesService.findCaptureCommentForReport(
                    id,
                    viewerId,
                );
                if (!found) return null;
                return {
                    authorId: found.comment.profileUserId,
                    snapshot: {
                        text: found.comment.content,
                        rootId: found.capture.id,
                        gameId: toNumber(found.capture.gameId),
                    },
                };
            },
            remove: async (manager, _authorId, id) => {
                try {
                    await capturesService.removeCommentOnManager(manager, id);
                } catch (error) {
                    if (!isNotFound(error)) throw error;
                }
                return undefined;
            },
        },
    };
}
