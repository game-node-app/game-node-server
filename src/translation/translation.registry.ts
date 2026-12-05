import { EntityTarget } from "typeorm";
import { ActivityComment } from "../comment/entity/activity-comment.entity";
import { PostComment } from "../comment/entity/post-comment.entity";
import { ReviewComment } from "../comment/entity/review-comment.entity";
import { Collection } from "../collections/entities/collection.entity";
import { Post } from "../posts/entity/post.entity";
import { Profile } from "../profile/entities/profile.entity";
import { Review } from "../reviews/entities/review.entity";

/**
 * The single extension point for translatable content. To add a content type:
 * 1. Add its entry to TRANSLATION_SOURCES below.
 * 2. Add its nullable FK column, cascading relation and (fk, targetLocale)
 *    unique to ContentTranslation, and in a migration add that column, FK and
 *    unique index and replace the exactly-one-FK CHECK.
 * 3. Call ContentTranslationQueueService.enqueue(sourceType, id) after the write
 *    path commits.
 */
export enum ContentTranslationSourceType {
    REVIEW = "review",
    POST = "post",
    REVIEW_COMMENT = "review_comment",
    ACTIVITY_COMMENT = "activity_comment",
    POST_COMMENT = "post_comment",
    PROFILE_BIO = "profile_bio",
    COLLECTION_DESCRIPTION = "collection_description",
}

export const SUPPORTED_LOCALES = ["en", "pt-BR"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export interface TranslationSource {
    entity: EntityTarget<object>;
    textColumn: string;
    fkColumn: string;
    idColumn: string;
}

export const TRANSLATION_SOURCES = {
    [ContentTranslationSourceType.REVIEW]: {
        entity: Review,
        textColumn: "content",
        fkColumn: "reviewId",
        idColumn: "id",
    },
    [ContentTranslationSourceType.POST]: {
        entity: Post,
        textColumn: "content",
        fkColumn: "postId",
        idColumn: "id",
    },
    [ContentTranslationSourceType.REVIEW_COMMENT]: {
        entity: ReviewComment,
        textColumn: "content",
        fkColumn: "reviewCommentId",
        idColumn: "id",
    },
    [ContentTranslationSourceType.ACTIVITY_COMMENT]: {
        entity: ActivityComment,
        textColumn: "content",
        fkColumn: "activityCommentId",
        idColumn: "id",
    },
    [ContentTranslationSourceType.POST_COMMENT]: {
        entity: PostComment,
        textColumn: "content",
        fkColumn: "postCommentId",
        idColumn: "id",
    },
    [ContentTranslationSourceType.PROFILE_BIO]: {
        entity: Profile,
        textColumn: "bio",
        fkColumn: "profileUserId",
        idColumn: "userId",
    },
    [ContentTranslationSourceType.COLLECTION_DESCRIPTION]: {
        entity: Collection,
        textColumn: "description",
        fkColumn: "collectionId",
        idColumn: "id",
    },
} satisfies Record<ContentTranslationSourceType, TranslationSource>;
