export enum ReportSourceType {
    REVIEW = "review",
    PROFILE = "profile",
    POST = "post",
    REVIEW_COMMENT = "review_comment",
    ACTIVITY_COMMENT = "activity_comment",
    POST_COMMENT = "post_comment",
    CAPTURE = "capture",
    CAPTURE_COMMENT = "capture_comment",
}

export enum ReportCategory {
    /**
     * Any type of spam
     */
    Spam = "spam",
    /**
     * Personal attacks, including but not limited to racism, sexism, etc.
     */
    Personal = "personal",
    /**
     * Sexual content. Separate from `sensitive`, which is violent or shocking content.
     */
    Nudity = "nudity",
    Spoiler = "spoiler",
    /**
     * Violent or shocking content. Separate from `nudity`, which is sexual content.
     */
    Sensitive = "sensitive",
    Other = "other",
}

/**
 * What staff decided to do with the reported content. `hide` may be added later.
 */
export enum ReportContentAction {
    KEEP = "keep",
    REMOVE = "remove",
}

/**
 * Profile parts staff can clear. A profile itself is never removed, so `remove` must name them.
 */
export enum ReportProfileField {
    BIO = "bio",
    AVATAR = "avatar",
    BANNER = "banner",
    /**
     * Replaced with a generated username, because it is mandatory.
     */
    USERNAME = "username",
}

/** Limit of `safeReason` in the moderation notification. */
export const REPORT_AUTHOR_MESSAGE_MAX_LENGTH = 240;

/**
 * What staff decided to do with the author of the reported content.
 */
export enum ReportUserAction {
    NONE = "none",
    /**
     * Alert user
     */
    ALERT = "alert",
    /**
     * Suspend user for 14 days
     */
    SUSPEND = "suspend",
    /**
     * Ban user permanently
     */
    BAN = "ban",
}

/**
 * What staff see of the reported content as it was when the report was filed.
 * Clients build links from `sourceType`, `targetId`, `rootId` and `gameId`.
 */
export interface ReportTargetSnapshot {
    /**
     * Content as written, for reviews, posts, comments and a capture's caption.
     */
    text?: string | null;
    /**
     * Profile's username; profiles have no content text.
     */
    username?: string | null;
    /**
     * Stored file keys, never copies, so a removed image disappears with the content.
     */
    images?: string[];
    gameId?: number | null;
    /**
     * The review, activity, post or capture a comment belongs to.
     */
    rootId?: string | null;
}
