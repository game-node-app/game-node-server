/** Narrative moments a capture can be tagged with (a capture may hold several). */
export enum CaptureMoment {
    LANDSCAPE = "landscape",
    BOSS = "boss",
    PHOTO_MODE = "photo_mode",
    BUILD = "build",
    ACHIEVEMENT = "achievement",
    FUNNY = "funny",
    ENDGAME = "endgame",
}

/** Who may see a capture, mirroring the library visibility vocabulary. */
export enum CaptureVisibility {
    PUBLIC = "public",
    FOLLOWERS = "followers",
    PRIVATE = "private",
}

/** Upload row lifecycle: only `ready` rows are served or interactable. */
export enum CaptureProcessingStatus {
    PROCESSING = "processing",
    READY = "ready",
    FAILED = "failed",
}

export type CaptureProcessingError = "invalid_image" | "processing_failed";

/** Where the image came from, kept for provenance and future importers. */
export enum CaptureSource {
    UPLOAD = "upload",
    STEAM_PUBLIC = "steam_public",
    CONSOLE = "console",
    MOBILE = "mobile",
}

/** Showcase composition presets. */
export enum ShowcaseLayout {
    MOSAIC = "mosaic",
    PANORAMA = "panorama",
    FILM = "film",
    GRID = "grid",
    COLLAGE = "collage",
    ULTRAWIDE = "ultrawide",
}

/** Aspect ratio applied to a capture's crop inside a showcase slot. */
export enum CaptureCropAspect {
    STANDARD_16_9 = "16:9",
    ULTRAWIDE_21_9 = "21:9",
    ORIGINAL = "original",
}

export enum CaptureSort {
    NEWEST = "newest",
    OLDEST = "oldest",
    MOST_LIKED = "most_liked",
}

/** Ordering of a game's community gallery; `trending` is the game page default. */
export enum GameCaptureSort {
    TRENDING = "trending",
    NEWEST = "newest",
    MOST_LIKED = "most_liked",
}

export enum CaptureBulkAction {
    ADD_TO_ALBUM = "add_to_album",
    PIN_TO_SHOWCASE = "pin_to_showcase",
    MARK_SPOILER = "mark_spoiler",
    SET_VISIBILITY = "set_visibility",
    DELETE = "delete",
}

/** How the import preview attached a filename to a game. */
export type CaptureDetectionMethod =
    | "steam_filename"
    | "title_match"
    | "unrecognized";

export const CAPTURE_DETECTION_METHODS: readonly CaptureDetectionMethod[] = [
    "steam_filename",
    "title_match",
    "unrecognized",
];

/** Formats accepted on upload; everything is transcoded to WebP before storage. */
export const CAPTURE_ALLOWED_MIME_TYPES = [
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/avif",
] as const;

export const CAPTURE_MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;
/** Concurrent processing rows a user may have before uploads are throttled. */
export const CAPTURE_MAX_PROCESSING_PER_USER = 30;
/** A processing row older than this with no live job is re-enqueued. */
export const CAPTURE_PROCESSING_REQUEUE_MS = 15 * 60 * 1000;
/** A row stuck in `processing` longer than this is failed. */
export const CAPTURE_PROCESSING_FAIL_MS = 2 * 60 * 60 * 1000;
/** Failed rows are hidden from the client after this long and then deleted. */
export const CAPTURE_FAILED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const CAPTURE_FREE_QUOTA_BYTES = 1 * 1024 * 1024 * 1024;
export const CAPTURE_SUPPORTER_QUOTA_BYTES = 50 * 1024 * 1024 * 1024;
/** Captures a free account may upload in any rolling 24 hours (supporters are not capped). */
export const CAPTURE_FREE_DAILY_UPLOAD_LIMIT = 300;
export const CAPTURE_DAILY_UPLOAD_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Steam `IPublishedFileService` page size for the public-screenshot import preview. */
export const CAPTURE_STEAM_IMPORT_PAGE_SIZE = 50;

/** Most captures the journal playlog shows for one game. */
export const CAPTURE_JOURNAL_MAX_ITEMS = 100;

export const CAPTURE_MAX_CAPTION_LENGTH = 280;
export const CAPTURE_MAX_ORIGINAL_FILENAME_LENGTH = 255;
export const CAPTURE_MAX_SHOWCASE_SLOTS = 7;
export const CAPTURE_FREE_ALBUM_LIMIT = 3;
/** Spoiler votes needed before the community flag is shown. */
export const CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD = 3;

/** Maximum captures shown in one feed group card; larger bursts split from the group head. */
export const CAPTURE_FEED_MAX_GROUP_SIZE = 50;
/** Most captures one feed page scans and hydrates; bursts end the page early, with `hasNextPage` true. */
export const CAPTURE_FEED_MAX_PAGE_CAPTURES = 10 * CAPTURE_FEED_MAX_GROUP_SIZE;
