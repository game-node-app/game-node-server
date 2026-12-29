import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { plainToInstance, Transform, Type } from "class-transformer";
import {
    IsArray,
    IsBoolean,
    IsEnum,
    IsIn,
    IsInt,
    IsISO8601,
    IsNumber,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
    Matches,
    Max,
    MaxLength,
    Min,
    ValidateNested,
} from "class-validator";
import {
    CAPTURE_DETECTION_METHODS,
    CAPTURE_MAX_CAPTION_LENGTH,
    CAPTURE_MAX_SHOWCASE_SLOTS,
    CaptureBulkAction,
    CaptureCropAspect,
    CaptureMoment,
    CaptureSort,
    CaptureSource,
    CaptureVisibility,
    GameCaptureSort,
    ShowcaseLayout,
} from "../captures.constants";
import {
    MAX_OFFSET,
    MAX_PAGE_LIMIT,
    MAX_REQUEST_LIST_SIZE,
    MaxListSize,
} from "../../utils/request-bounds";
import { ReportCategory } from "../../report/report.constants";
import { ToBoolean } from "../../utils/toBoolean";
import type { CaptureDetectionMethod } from "../captures.constants";

const MAX_CAPTURE_SEARCH_LENGTH = 256;
const MAX_CAPTURE_COMMENT_LENGTH = 2000;
const MAX_HEX_COLOR_LENGTH = 7;

const blankToUndefined = (value: unknown) =>
    typeof value === "string" && value.trim() === "" ? undefined : value;

/** Accepts a number, a numeric string, or an empty multipart field. */
function OptionalNumber() {
    return Transform(({ value }) => {
        const scalar = blankToUndefined(value);
        return scalar === undefined ? undefined : Number(scalar);
    });
}

/** Multipart fields arrive as JSON strings; JSON bodies already carry the object/array. */
function parseJsonField(value: unknown): unknown {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    try {
        return JSON.parse(trimmed);
    } catch {
        return trimmed;
    }
}

/** `moments` accepts a JSON array, repeated fields, or a comma-separated string. */
function parseStringList(value: unknown): unknown {
    const parsed = parseJsonField(value);
    if (typeof parsed !== "string") return parsed;
    return parsed
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
}

/** Multipart crop fields are JSON strings; instantiate so nested validation runs. */
function parseCropField(value: unknown): unknown {
    const parsed = parseJsonField(value);
    if (
        parsed === null ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
    ) {
        return parsed;
    }
    return plainToInstance(CaptureCropDto, parsed);
}

export class CaptureCropDto {
    @ApiProperty({ example: 120 })
    @IsNumber()
    @Min(0)
    x: number;

    @ApiProperty({ example: 64 })
    @IsNumber()
    @Min(0)
    y: number;

    @ApiProperty({ example: 1920 })
    @IsNumber()
    @Min(1)
    width: number;

    @ApiProperty({ example: 1080 })
    @IsNumber()
    @Min(1)
    height: number;

    @ApiProperty({ example: 1.25 })
    @IsNumber()
    @Min(1)
    zoom: number;

    @ApiProperty({ enum: CaptureCropAspect })
    @IsEnum(CaptureCropAspect)
    aspect: CaptureCropAspect;
}

export class CaptureGameSummaryDto {
    @ApiProperty({ example: 1029 })
    id: number;

    @ApiProperty({ example: "Hollow Knight" })
    name: string;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        example:
            "https://images.igdb.com/igdb/image/upload/t_cover_big/co1.jpg",
    })
    coverUrl: string | null;
}

export class CaptureAuthorSummaryDto {
    @ApiProperty()
    userId: string;

    @ApiProperty({ example: "rook" })
    username: string;

    @ApiPropertyOptional({ type: String, nullable: true })
    avatarUrl: string | null;

    @ApiProperty()
    isSupporter: boolean;
}

export class ReviewCaptureUsageDto {
    @ApiProperty()
    reviewId: string;

    @ApiProperty({ example: 1029 })
    gameId: number;

    @ApiProperty({ example: "Hollow Knight" })
    gameName: string;
}

export class PostCaptureUsageDto {
    @ApiProperty()
    postId: string;

    @ApiProperty({ example: 1029 })
    gameId: number;

    @ApiProperty({ example: "Hollow Knight" })
    gameName: string;
}

/** State of a capture linked to a review that has no renderable image yet. */
export class ReviewCaptureStatusDto {
    @ApiProperty()
    id: string;

    @ApiProperty({ enum: ["processing", "failed"] })
    processingStatus: "processing" | "failed";
}

export class CaptureResponseDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    profileUserId: string;

    @ApiPropertyOptional({ type: Number, nullable: true })
    gameId: number | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    platformId: number | null;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 64 })
    platformLabel: string | null;

    @ApiProperty({ description: "Object key of the stored image" })
    storageKey: string;

    @ApiProperty({ description: "Renderable image URL (the storage key)" })
    imageUrl: string;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        description:
            "Storage key of the link-preview JPEG (at most 1200px and 300 KB)",
    })
    previewImageUrl: string | null;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 255 })
    originalFilename: string | null;

    @ApiProperty({ example: "WebP", maxLength: 16 })
    originalFormat: string;

    @ApiProperty({ example: "image/webp", maxLength: 64 })
    mimeType: string;

    @ApiProperty({ example: 482_311, description: "Stored file size in bytes" })
    sizeBytes: number;

    @ApiProperty({ example: 2560 })
    width: number;

    @ApiProperty({ example: 1440 })
    height: number;

    @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
    capturedAt: Date | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    playtimeMinutesAtCapture: number | null;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 64 })
    playtimeSource: string | null;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 255 })
    achievementName: string | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    achievementUnlockedOffsetMinutes: number | null;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        maxLength: CAPTURE_MAX_CAPTION_LENGTH,
    })
    caption: string | null;

    @ApiProperty({ enum: CaptureMoment, isArray: true })
    moments: CaptureMoment[];

    @ApiPropertyOptional({ type: () => CaptureCropDto, nullable: true })
    crop: CaptureCropDto | null;

    @ApiProperty({
        type: [String],
        description: "Six dominant colors as `#RRGGBB`",
        example: [
            "#1B1F2A",
            "#3A7BD5",
            "#C5D8F5",
            "#F2B35E",
            "#7A4B2A",
            "#E8E1D5",
        ],
    })
    palette: string[];

    @ApiProperty()
    isSpoiler: boolean;

    @ApiPropertyOptional({ type: Number, nullable: true })
    spoilerThresholdMinutes: number | null;

    @ApiProperty({ example: 0 })
    communitySpoilerFlags: number;

    @ApiProperty({ enum: CaptureVisibility })
    visibility: CaptureVisibility;

    @ApiProperty({ enum: CaptureSource })
    source: CaptureSource;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 160 })
    detectionNote: string | null;

    @ApiProperty({ example: 12 })
    likesCount: number;

    @ApiProperty({ example: 3 })
    commentsCount: number;

    @ApiProperty({
        type: Number,
        nullable: true,
        example: 4,
        description:
            "Only the capture's owner sees this; null for everyone else",
    })
    savesCount: number | null;

    @ApiProperty({ type: String, format: "date-time" })
    createdAt: Date;

    @ApiProperty({ type: String, format: "date-time" })
    updatedAt: Date;

    @ApiPropertyOptional({
        type: () => CaptureGameSummaryDto,
        nullable: true,
    })
    game: CaptureGameSummaryDto | null;

    @ApiPropertyOptional({
        type: () => CaptureAuthorSummaryDto,
        nullable: true,
    })
    author: CaptureAuthorSummaryDto | null;

    @ApiProperty()
    isLikedByViewer: boolean;

    @ApiPropertyOptional({
        type: () => [CaptureAuthorSummaryDto],
        description:
            "Up to two people the viewer follows who liked it; only in the feed",
    })
    likedByFollowing?: CaptureAuthorSummaryDto[];

    @ApiProperty()
    isSavedByViewer: boolean;

    @ApiProperty()
    isPinnedInShowcase: boolean;

    @ApiProperty({
        description:
            "True when the viewer still has to reveal a spoiler before seeing the image",
    })
    viewerShouldBlur: boolean;

    @ApiPropertyOptional({
        type: Number,
        nullable: true,
        description:
            "Viewer's playtime in the game, so spoiler thresholds can be compared",
    })
    viewerPlaytimeMinutes: number | null;

    @ApiProperty()
    hasViewerFlaggedSpoiler: boolean;

    @ApiPropertyOptional({
        type: () => [ReviewCaptureUsageDto],
        description:
            "Owner-only reviews that reference this capture, latest review first",
    })
    reviewUsages?: ReviewCaptureUsageDto[];

    @ApiPropertyOptional({
        type: () => [PostCaptureUsageDto],
        description:
            "Owner-only live posts that reference this capture, newest post first",
    })
    postUsages?: PostCaptureUsageDto[];

    @ApiPropertyOptional({
        type: Boolean,
        description:
            "Owner-only: uploaded for a post that is not published yet; the post publishes it without `makeCapturesPublic`",
    })
    isAwaitingPost?: boolean;
}

export class CaptureUploadAcceptedDto {
    @ApiProperty()
    id: string;

    @ApiProperty({ enum: ["processing"] })
    processingStatus: "processing";

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 255 })
    originalFilename: string | null;

    @ApiProperty({ example: 2_048_576, description: "Original upload size" })
    sizeBytes: number;
}

export class CaptureProcessingItemDto {
    @ApiProperty()
    id: string;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 255 })
    originalFilename: string | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    gameId: number | null;

    @ApiProperty({ enum: ["processing", "failed"] })
    processingStatus: "processing" | "failed";

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        enum: ["invalid_image", "processing_failed", null],
    })
    processingError: "invalid_image" | "processing_failed" | null;

    @ApiProperty({ type: String, format: "date-time" })
    createdAt: Date;
}

export class CaptureProcessingStatusResponseDto {
    @ApiProperty({ type: [CaptureProcessingItemDto] })
    processing: CaptureProcessingItemDto[];

    @ApiProperty({ type: [CaptureProcessingItemDto] })
    failed: CaptureProcessingItemDto[];

    @ApiProperty()
    processingCount: number;

    @ApiProperty()
    failedCount: number;

    @ApiProperty({ example: 30 })
    maxProcessing: number;
}

export class UploadCaptureBodyDto {
    @ApiPropertyOptional({ type: Number, example: 1029 })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(1)
    gameId?: number;

    @ApiPropertyOptional({ type: String, maxLength: 64 })
    @IsOptional()
    @IsString()
    @MaxLength(64)
    platformLabel?: string;

    @ApiPropertyOptional({
        type: String,
        maxLength: CAPTURE_MAX_CAPTION_LENGTH,
    })
    @IsOptional()
    @IsString()
    @MaxLength(CAPTURE_MAX_CAPTION_LENGTH)
    caption?: string;

    @ApiPropertyOptional({
        enum: CaptureMoment,
        isArray: true,
        description:
            "JSON array in multipart requests; a plain array in JSON requests",
    })
    @IsOptional()
    @Transform(({ value }) => parseStringList(value))
    @IsArray()
    @IsEnum(CaptureMoment, { each: true })
    moments?: CaptureMoment[];

    @ApiPropertyOptional({ type: Boolean, default: false })
    @IsOptional()
    @ToBoolean()
    @IsBoolean()
    isSpoiler?: boolean;

    @ApiPropertyOptional({ type: Number })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(0)
    spoilerThresholdMinutes?: number;

    @ApiPropertyOptional({
        enum: CaptureVisibility,
        default: CaptureVisibility.PUBLIC,
    })
    @IsOptional()
    @IsEnum(CaptureVisibility)
    visibility?: CaptureVisibility;

    @ApiPropertyOptional({
        type: Boolean,
        default: false,
        description:
            "Uploaded for a post: stays private, whatever `visibility` says, until the post is published",
    })
    @IsOptional()
    @ToBoolean()
    @IsBoolean()
    forPost?: boolean;

    @ApiPropertyOptional({
        enum: CaptureSource,
        default: CaptureSource.UPLOAD,
    })
    @IsOptional()
    @IsEnum(CaptureSource)
    source?: CaptureSource;

    @ApiPropertyOptional({
        type: String,
        maxLength: 20,
        description:
            "Provider item id (e.g. a Steam publishedfileid); requires `source=steam_public` and dedupes imports",
    })
    @IsOptional()
    @IsString()
    @Matches(/^\d{1,20}$/)
    externalId?: string;

    @ApiPropertyOptional({ type: Boolean, default: false })
    @IsOptional()
    @ToBoolean()
    @IsBoolean()
    pinToShowcase?: boolean;

    @ApiPropertyOptional({
        type: () => CaptureCropDto,
        description:
            "JSON object in multipart requests; a plain object in JSON requests",
    })
    @IsOptional()
    @Transform(({ value }) => parseCropField(value))
    @IsObject()
    @ValidateNested()
    crop?: CaptureCropDto;

    @ApiPropertyOptional({ type: String, format: "date-time" })
    @IsOptional()
    @Transform(({ value }) => blankToUndefined(value))
    @IsISO8601()
    capturedAt?: string;
}

export class UpdateCaptureDto {
    @ApiPropertyOptional({ type: Number, nullable: true })
    @IsOptional()
    @Transform(({ value }) => {
        const scalar = blankToUndefined(value);
        return scalar === null || scalar === undefined
            ? scalar
            : Number(scalar);
    })
    @IsInt()
    @Min(1)
    gameId?: number | null;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        maxLength: CAPTURE_MAX_CAPTION_LENGTH,
    })
    @IsOptional()
    @IsString()
    @MaxLength(CAPTURE_MAX_CAPTION_LENGTH)
    caption?: string | null;

    @ApiPropertyOptional({ enum: CaptureMoment, isArray: true })
    @IsOptional()
    @Transform(({ value }) => parseStringList(value))
    @IsArray()
    @IsEnum(CaptureMoment, { each: true })
    moments?: CaptureMoment[];

    @ApiPropertyOptional({ type: Boolean })
    @IsOptional()
    @ToBoolean()
    @IsBoolean()
    isSpoiler?: boolean;

    @ApiPropertyOptional({ type: Number, nullable: true })
    @IsOptional()
    @Transform(({ value }) => {
        const scalar = blankToUndefined(value);
        return scalar === null || scalar === undefined
            ? scalar
            : Number(scalar);
    })
    @IsInt()
    @Min(0)
    spoilerThresholdMinutes?: number | null;

    @ApiPropertyOptional({ enum: CaptureVisibility })
    @IsOptional()
    @IsEnum(CaptureVisibility)
    visibility?: CaptureVisibility;

    @ApiPropertyOptional({ type: () => CaptureCropDto, nullable: true })
    @IsOptional()
    @Transform(({ value }) => parseCropField(value))
    @IsObject()
    @ValidateNested()
    crop?: CaptureCropDto | null;

    @ApiPropertyOptional({ type: String, maxLength: 64 })
    @IsOptional()
    @IsString()
    @MaxLength(64)
    platformLabel?: string;
}

export class FindUserCapturesQueryDto {
    @ApiPropertyOptional({ type: Number })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(1)
    gameId?: number;

    @ApiPropertyOptional({ enum: CaptureMoment })
    @IsOptional()
    @IsEnum(CaptureMoment)
    moment?: CaptureMoment;

    @ApiPropertyOptional({ type: String, format: "uuid" })
    @IsOptional()
    @IsUUID()
    albumId?: string;

    @ApiPropertyOptional({ type: String, maxLength: MAX_CAPTURE_SEARCH_LENGTH })
    @IsOptional()
    @IsString()
    @MaxLength(MAX_CAPTURE_SEARCH_LENGTH)
    search?: string;

    @ApiPropertyOptional({
        enum: CaptureSort,
        default: CaptureSort.NEWEST,
    })
    @IsOptional()
    @IsEnum(CaptureSort)
    sort?: CaptureSort = CaptureSort.NEWEST;

    @ApiPropertyOptional({
        type: String,
        description:
            "Opaque keyset cursor returned by the previous page's `nextCursor`. Takes precedence over `offset`.",
    })
    @IsOptional()
    @IsString()
    @MaxLength(256)
    cursor?: string;

    @ApiPropertyOptional({ type: Number, default: 0, maximum: MAX_OFFSET })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(0)
    @Max(MAX_OFFSET)
    offset?: number = 0;

    @ApiPropertyOptional({
        type: Number,
        default: 24,
        minimum: 1,
        maximum: MAX_PAGE_LIMIT,
    })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(1)
    @Max(MAX_PAGE_LIMIT)
    limit?: number = 24;

    @ApiPropertyOptional({
        type: String,
        format: "uuid",
        description:
            "Leave out captures already in this album (the album picker). Ignored for albums the viewer cannot see.",
    })
    @IsOptional()
    @IsUUID()
    excludeAlbumId?: string;
}

export class PaginatedCapturesResponseDto {
    @ApiProperty({ type: [CaptureResponseDto] })
    data: CaptureResponseDto[];

    @ApiProperty({
        type: String,
        nullable: true,
        description: "Opaque cursor to pass as `cursor` for the next page",
    })
    nextCursor: string | null;

    @ApiProperty()
    hasNextPage: boolean;
}

/**
 * Community gallery of one game. `trending` orders by engagement weighted by recency and is
 * paged with `offset`; `newest` and `most_liked` use the keyset `cursor`.
 */
export class FindGameCapturesQueryDto {
    @ApiPropertyOptional({ enum: CaptureMoment })
    @IsOptional()
    @IsEnum(CaptureMoment)
    moment?: CaptureMoment;

    @ApiPropertyOptional({
        enum: GameCaptureSort,
        default: GameCaptureSort.TRENDING,
        description:
            "`trending` weights likes and comments by recency and pages with `offset`; the other sorts page with `cursor`",
    })
    @IsOptional()
    @IsEnum(GameCaptureSort)
    sort?: GameCaptureSort = GameCaptureSort.TRENDING;

    @ApiPropertyOptional({
        type: String,
        description:
            "Opaque keyset cursor returned by the previous page's `nextCursor`. Only for `newest` and `most_liked`; takes precedence over `offset`.",
    })
    @IsOptional()
    @IsString()
    @MaxLength(256)
    cursor?: string;

    @ApiPropertyOptional({ type: Number, default: 0, maximum: MAX_OFFSET })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(0)
    @Max(MAX_OFFSET)
    offset?: number = 0;

    @ApiPropertyOptional({
        type: Number,
        default: 24,
        minimum: 1,
        maximum: MAX_PAGE_LIMIT,
    })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(1)
    @Max(MAX_PAGE_LIMIT)
    limit?: number = 24;
}

export class CaptureQuotaResponseDto {
    @ApiProperty({ example: 1_248_000_000 })
    usedBytes: number;

    @ApiProperty({ example: 5_368_709_120 })
    limitBytes: number;

    @ApiProperty({ example: 143 })
    totalCaptures: number;

    @ApiProperty()
    isSupporter: boolean;
}

export class DetectCaptureContextRequestDto {
    @ApiProperty({
        type: [String],
        maxItems: MAX_REQUEST_LIST_SIZE,
        example: ["1234567890_20230819142201_1.jpg"],
    })
    @IsArray()
    @IsString({ each: true })
    @MaxLength(512, { each: true })
    @MaxListSize(MAX_REQUEST_LIST_SIZE)
    filenames: string[];
}

export class DetectedCaptureFileDto {
    @ApiProperty({ maxLength: 512 })
    filename: string;

    @ApiPropertyOptional({ type: Number, nullable: true })
    gameId: number | null;

    @ApiPropertyOptional({ type: String, nullable: true })
    gameName: string | null;

    @ApiPropertyOptional({ type: String, nullable: true })
    gameCoverUrl: string | null;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 64 })
    platformLabel: string | null;

    @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
    capturedAt: Date | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    playtimeMinutes: number | null;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 255 })
    achievementName: string | null;

    @ApiProperty({ enum: CAPTURE_DETECTION_METHODS })
    detectionMethod: CaptureDetectionMethod;
}

export class DetectCaptureContextResponseDto {
    @ApiProperty({ type: [DetectedCaptureFileDto] })
    files: DetectedCaptureFileDto[];

    @ApiProperty({ type: [CaptureGameSummaryDto] })
    quickSuggestions: CaptureGameSummaryDto[];
}

export class CapturesGameCountDto {
    @ApiProperty({ example: 1029 })
    gameId: number;

    @ApiProperty({ example: "Hollow Knight" })
    name: string;

    @ApiPropertyOptional({ type: String, nullable: true })
    coverUrl: string | null;

    @ApiProperty({ example: 27 })
    count: number;
}

export class CapturesMomentCountDto {
    @ApiProperty({ enum: CaptureMoment })
    moment: CaptureMoment;

    @ApiProperty({ example: 14 })
    count: number;
}

export class UserCapturesSummaryResponseDto {
    @ApiProperty({ example: 143 })
    totalCaptures: number;

    @ApiProperty({ example: 18 })
    totalGames: number;

    @ApiProperty({ example: 902 })
    totalLikes: number;

    @ApiProperty({ example: 7 })
    showcaseCount: number;

    @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
    firstCaptureAt: Date | null;

    @ApiProperty({ type: [String] })
    palette: string[];

    @ApiProperty({ type: [CapturesMomentCountDto] })
    topMoments: CapturesMomentCountDto[];

    @ApiPropertyOptional({ type: () => CapturesGameCountDto, nullable: true })
    mostPhotographedGame: CapturesGameCountDto | null;

    @ApiProperty({ type: [CapturesGameCountDto] })
    gamesBreakdown: CapturesGameCountDto[];
}

/** Header statistics of one game's community gallery, for the game page. */
export class GameCapturesSummaryResponseDto {
    @ApiProperty({
        example: 143,
        description: "Visible community captures of this game",
    })
    total: number;

    @ApiProperty({
        example: 12,
        description:
            "How many of those the viewer sees blurred (anonymous viewers included)",
    })
    spoilerHiddenCount: number;

    @ApiPropertyOptional({
        type: Number,
        nullable: true,
        example: 95,
        description:
            "The viewer's playtime in this game, in minutes; null when unknown or anonymous",
    })
    viewerPlaytimeMinutes: number | null;

    @ApiProperty({
        type: [CapturesMomentCountDto],
        description: "Moment breakdown, highest count first",
    })
    moments: CapturesMomentCountDto[];
}

export class BulkCaptureActionDto {
    @ApiProperty({
        type: [String],
        maxItems: MAX_REQUEST_LIST_SIZE,
        format: "uuid",
    })
    @IsArray()
    @IsUUID(undefined, { each: true })
    @MaxListSize(MAX_REQUEST_LIST_SIZE)
    captureIds: string[];

    @ApiProperty({ enum: CaptureBulkAction })
    @IsEnum(CaptureBulkAction)
    action: CaptureBulkAction;

    @ApiPropertyOptional({
        type: String,
        format: "uuid",
        description: "Required for `add_to_album`",
    })
    @IsOptional()
    @IsUUID()
    albumId?: string;

    @ApiPropertyOptional({
        enum: CaptureVisibility,
        description: "Required for `set_visibility`",
    })
    @IsOptional()
    @IsEnum(CaptureVisibility)
    visibility?: CaptureVisibility;

    @ApiPropertyOptional({
        type: Boolean,
        description: "Required for `mark_spoiler`",
    })
    @IsOptional()
    @IsBoolean()
    isSpoiler?: boolean;
}

export class BulkCaptureActionResponseDto {
    @ApiProperty()
    affectedCount: number;
}

export class CaptureCommentResponseDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    captureId: string;

    @ApiProperty()
    profileUserId: string;

    @ApiProperty({ maxLength: MAX_CAPTURE_COMMENT_LENGTH })
    content: string;

    @ApiProperty({ type: String, format: "date-time" })
    createdAt: Date;

    @ApiProperty({ type: String, format: "date-time" })
    updatedAt: Date;

    @ApiPropertyOptional({
        type: () => CaptureAuthorSummaryDto,
        nullable: true,
    })
    author: CaptureAuthorSummaryDto | null;
}

export class CreateCaptureCommentDto {
    @ApiProperty({ maxLength: MAX_CAPTURE_COMMENT_LENGTH })
    @IsString()
    @MaxLength(MAX_CAPTURE_COMMENT_LENGTH)
    content: string;

    @ApiPropertyOptional({
        type: String,
        format: "uuid",
        description:
            "Comment of the same capture being answered; its author is notified",
    })
    @IsOptional()
    @IsUUID()
    replyToId?: string;
}

export class PaginatedCaptureCommentsResponseDto {
    @ApiProperty({ type: [CaptureCommentResponseDto] })
    data: CaptureCommentResponseDto[];

    @ApiProperty()
    total: number;

    @ApiProperty()
    hasNextPage: boolean;
}

export class ReportCaptureDto {
    @ApiProperty({ enum: ReportCategory })
    @IsEnum(ReportCategory)
    category: ReportCategory;

    @ApiPropertyOptional({ type: String, maxLength: 500 })
    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string;
}

export class ShowcaseSlotInputDto {
    @ApiProperty({ format: "uuid" })
    @IsUUID()
    captureId: string;

    @ApiPropertyOptional({ type: () => CaptureCropDto, nullable: true })
    @IsOptional()
    @IsObject()
    @ValidateNested()
    @Type(() => CaptureCropDto)
    crop?: CaptureCropDto | null;
}

export class UpdateShowcaseDto {
    @ApiProperty({ enum: ShowcaseLayout })
    @IsEnum(ShowcaseLayout)
    layout: ShowcaseLayout;

    @ApiProperty({
        type: [ShowcaseSlotInputDto],
        maxItems: CAPTURE_MAX_SHOWCASE_SLOTS,
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ShowcaseSlotInputDto)
    @MaxListSize(CAPTURE_MAX_SHOWCASE_SLOTS)
    slots: ShowcaseSlotInputDto[];

    @ApiPropertyOptional({
        type: String,
        format: "uuid",
        nullable: true,
        description: "Null clears the cover",
    })
    @IsOptional()
    @IsUUID()
    coverCaptureId?: string | null;

    @ApiPropertyOptional({ type: Boolean })
    @IsOptional()
    @IsBoolean()
    heroUsesAsCover?: boolean;

    @ApiPropertyOptional({ type: Boolean })
    @IsOptional()
    @IsBoolean()
    dailyRotation?: boolean;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        maxLength: CAPTURE_MAX_CAPTION_LENGTH,
    })
    @IsOptional()
    @IsString()
    @MaxLength(CAPTURE_MAX_CAPTION_LENGTH)
    heroCaptionOverride?: string | null;
}

export class ShowcaseSlotResponseDto {
    @ApiProperty({ example: 0, description: "Zero-based slot position" })
    position: number;

    @ApiProperty({ type: () => CaptureResponseDto })
    capture: CaptureResponseDto;

    @ApiPropertyOptional({ type: () => CaptureCropDto, nullable: true })
    crop: CaptureCropDto | null;
}

export class CaptureShowcaseResponseDto {
    @ApiProperty()
    profileUserId: string;

    @ApiProperty({ enum: ShowcaseLayout })
    layout: ShowcaseLayout;

    @ApiProperty({ type: [ShowcaseSlotResponseDto] })
    slots: ShowcaseSlotResponseDto[];

    @ApiPropertyOptional({ type: () => CaptureResponseDto, nullable: true })
    coverCapture: CaptureResponseDto | null;

    @ApiProperty()
    heroUsesAsCover: boolean;

    @ApiProperty()
    dailyRotation: boolean;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        maxLength: CAPTURE_MAX_CAPTION_LENGTH,
    })
    heroCaptionOverride: string | null;

    @ApiProperty({ description: "The showcase owner's supporter status" })
    isSupporter: boolean;
}

export class ApplyPaletteAccentDto {
    @ApiProperty({ example: "#3A7BD5", maxLength: MAX_HEX_COLOR_LENGTH })
    @IsString()
    @MaxLength(MAX_HEX_COLOR_LENGTH)
    @Matches(/^#[0-9a-fA-F]{6}$/, {
        message: "hexColor must be a #RRGGBB color",
    })
    hexColor: string;
}

export class CreateCaptureAlbumDto {
    @ApiProperty({ maxLength: 120 })
    @IsString()
    @MaxLength(120)
    title: string;

    @ApiPropertyOptional({ type: String, maxLength: 500 })
    @IsOptional()
    @IsString()
    @MaxLength(500)
    intro?: string;

    @ApiPropertyOptional({
        enum: CaptureVisibility,
        default: CaptureVisibility.PUBLIC,
    })
    @IsOptional()
    @IsEnum(CaptureVisibility)
    visibility?: CaptureVisibility;

    @ApiPropertyOptional({
        type: [String],
        format: "uuid",
        maxItems: MAX_REQUEST_LIST_SIZE,
        description: "Optional captures added to the new album, in order",
    })
    @IsOptional()
    @IsArray()
    @IsUUID(undefined, { each: true })
    @MaxListSize(MAX_REQUEST_LIST_SIZE)
    captureIds?: string[];
}

/** One album item to update; every field except `itemId` is optional. */
export class UpdateCaptureAlbumItemDto {
    @ApiProperty({ format: "uuid" })
    @IsUUID()
    itemId: string;

    @ApiPropertyOptional({
        type: Number,
        description:
            "New zero-based position. When any entry carries one, the album is renumbered.",
    })
    @IsOptional()
    @IsInt()
    @Min(0)
    position?: number;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 120 })
    @IsOptional()
    @IsString()
    @MaxLength(120)
    chapterTitle?: string | null;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
    @IsOptional()
    @IsString()
    @MaxLength(1000)
    narrativeText?: string | null;
}

export class UpdateCaptureAlbumDto {
    @ApiPropertyOptional({ type: String, maxLength: 120 })
    @IsOptional()
    @IsString()
    @MaxLength(120)
    title?: string;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
    @IsOptional()
    @IsString()
    @MaxLength(500)
    intro?: string | null;

    @ApiPropertyOptional({ enum: CaptureVisibility })
    @IsOptional()
    @IsEnum(CaptureVisibility)
    visibility?: CaptureVisibility;

    @ApiPropertyOptional({
        type: [UpdateCaptureAlbumItemDto],
        description: "Reorder chapters or edit their titles and narrative text",
        maxItems: MAX_REQUEST_LIST_SIZE,
    })
    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateCaptureAlbumItemDto)
    @MaxListSize(MAX_REQUEST_LIST_SIZE)
    items?: UpdateCaptureAlbumItemDto[];
}

export class AddCaptureAlbumItemsDto {
    @ApiProperty({
        type: [String],
        format: "uuid",
        maxItems: MAX_REQUEST_LIST_SIZE,
    })
    @IsArray()
    @IsUUID(undefined, { each: true })
    @MaxListSize(MAX_REQUEST_LIST_SIZE)
    captureIds: string[];

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        maxLength: 120,
        description: "Chapter title shared by the appended items",
    })
    @IsOptional()
    @IsString()
    @MaxLength(120)
    chapterTitle?: string | null;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        maxLength: 1000,
        description: "Narrative text shared by the appended items",
    })
    @IsOptional()
    @IsString()
    @MaxLength(1000)
    narrativeText?: string | null;
}

export class ReorderCaptureAlbumItemDto {
    @ApiProperty({ format: "uuid" })
    @IsUUID()
    itemId: string;

    @ApiProperty({ example: 0 })
    @IsInt()
    @Min(0)
    position: number;
}

export class CaptureAlbumItemResponseDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    albumId: string;

    @ApiProperty()
    captureId: string;

    @ApiProperty({ example: 0 })
    position: number;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 120 })
    chapterTitle: string | null;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
    narrativeText: string | null;

    @ApiProperty({ type: String, format: "date-time" })
    createdAt: Date;

    @ApiProperty({ type: () => CaptureResponseDto })
    capture: CaptureResponseDto;
}

export class CaptureAlbumSummaryDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    profileUserId: string;

    @ApiProperty({ maxLength: 120 })
    title: string;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 500 })
    intro: string | null;

    @ApiProperty({ enum: CaptureVisibility })
    visibility: CaptureVisibility;

    @ApiProperty()
    itemCount: number;

    @ApiPropertyOptional({ type: () => CaptureResponseDto, nullable: true })
    coverCapture: CaptureResponseDto | null;

    @ApiProperty({
        type: [String],
        description: "Up to three cover image URLs taken from the first items",
    })
    coverImages: string[];

    @ApiPropertyOptional({ type: Number, nullable: true })
    earliestYear: number | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    latestYear: number | null;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        description:
            "Game name when every visible item belongs to the same game",
    })
    primaryGameName: string | null;

    @ApiProperty({ type: String, format: "date-time" })
    createdAt: Date;

    @ApiProperty({ type: String, format: "date-time" })
    updatedAt: Date;
}

export class CaptureAlbumDetailDto extends CaptureAlbumSummaryDto {
    @ApiProperty({ type: [CaptureAlbumItemResponseDto] })
    items: CaptureAlbumItemResponseDto[];

    @ApiPropertyOptional({
        type: Number,
        nullable: true,
        description:
            "Lowest spoiler playtime threshold in the album, in minutes",
    })
    minSpoilerThresholdMinutes: number | null;
}

export class CaptureFeedGroupDto {
    @ApiProperty({ description: "Stable group key for the feed page" })
    id: string;

    @ApiProperty({ type: () => CaptureAuthorSummaryDto })
    author: CaptureAuthorSummaryDto;

    @ApiPropertyOptional({ type: () => CaptureGameSummaryDto, nullable: true })
    game: CaptureGameSummaryDto | null;

    @ApiProperty({ type: String, format: "date-time" })
    createdAt: Date;

    @ApiPropertyOptional({ type: Number, nullable: true })
    playtimeMinutesAtCapture: number | null;

    @ApiProperty({
        type: [CaptureResponseDto],
        description: "Captures of the group in upload order, oldest first",
    })
    captures: CaptureResponseDto[];
}

export class CaptureFeedQueryDto {
    @ApiPropertyOptional({
        enum: ["following", "all"],
        default: "all",
        description: "`following` limits the feed to followed profiles",
    })
    @IsOptional()
    @IsIn(["following", "all"])
    criteria?: "following" | "all" = "all";

    @ApiPropertyOptional({
        type: String,
        maxLength: 256,
        description:
            "Opaque keyset cursor returned by the previous page's `nextCursor`",
    })
    @IsOptional()
    @IsString()
    @MaxLength(256)
    cursor?: string;

    @ApiPropertyOptional({
        type: Number,
        maximum: MAX_OFFSET,
        description:
            "To page by offset, send 0 on the first page. Without it, a page can hold fewer than `limit` groups: continue with `cursor`",
    })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(0)
    @Max(MAX_OFFSET)
    // No initializer: the service tells an offset client (0 included) from a cursor client.
    offset?: number;

    @ApiPropertyOptional({
        type: Number,
        default: 10,
        minimum: 1,
        maximum: MAX_PAGE_LIMIT,
    })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(1)
    @Max(MAX_PAGE_LIMIT)
    limit?: number = 10;
}

export class PaginatedCaptureFeedResponseDto {
    @ApiProperty({ type: [CaptureFeedGroupDto] })
    data: CaptureFeedGroupDto[];

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        description: "Opaque cursor to pass as `cursor` for the next page",
    })
    nextCursor: string | null;

    @ApiProperty()
    hasNextPage: boolean;
}

export class FindSavedCapturesQueryDto {
    @ApiPropertyOptional({
        type: String,
        maxLength: 256,
        description:
            "Opaque keyset cursor returned by the previous page's `nextCursor`",
    })
    @IsOptional()
    @IsString()
    @MaxLength(256)
    cursor?: string;

    @ApiPropertyOptional({
        type: Number,
        default: 24,
        minimum: 1,
        maximum: MAX_PAGE_LIMIT,
    })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(1)
    @Max(MAX_PAGE_LIMIT)
    limit?: number = 24;
}

export class PaginatedSavedCapturesResponseDto {
    @ApiProperty({ type: [CaptureResponseDto] })
    data: CaptureResponseDto[];

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        description: "Opaque cursor to pass as `cursor` for the next page",
    })
    nextCursor: string | null;

    @ApiProperty()
    hasNextPage: boolean;
}

export class SteamImportItemDto {
    @ApiProperty({ maxLength: 512 })
    filename: string;

    @ApiProperty({ example: "2467678847168109067" })
    publishedFileId: string;

    @ApiProperty({ example: 367520 })
    steamAppId: number;

    @ApiProperty({ description: "Full-size JPEG on Steam's CDN" })
    imageUrl: string;

    @ApiPropertyOptional({ type: String, nullable: true })
    thumbnailUrl: string | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    width: number | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    height: number | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    sizeBytes: number | null;

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        maxLength: CAPTURE_MAX_CAPTION_LENGTH,
    })
    caption: string | null;

    @ApiProperty()
    isSpoiler: boolean;

    @ApiProperty({
        description: "True when this profile already imported the screenshot",
    })
    alreadyImported: boolean;

    @ApiPropertyOptional({ type: Number, nullable: true })
    gameId: number | null;

    @ApiPropertyOptional({ type: String, nullable: true })
    gameName: string | null;

    @ApiPropertyOptional({ type: String, nullable: true })
    gameCoverUrl: string | null;

    @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
    capturedAt: Date | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    playtimeMinutes: number | null;

    @ApiPropertyOptional({ type: String, nullable: true, maxLength: 255 })
    achievementName: string | null;
}

export class SteamImportPreviewQueryDto {
    @ApiPropertyOptional({
        type: Number,
        default: 1,
        minimum: 1,
        description: "Steam Web API page of public screenshots",
    })
    @IsOptional()
    @OptionalNumber()
    @IsInt()
    @Min(1)
    page?: number = 1;
}

export class SteamImportPreviewResponseDto {
    @ApiProperty()
    connected: boolean;

    @ApiPropertyOptional({ type: String, nullable: true })
    steamUsername: string | null;

    @ApiProperty({ type: [SteamImportItemDto] })
    items: SteamImportItemDto[];

    @ApiPropertyOptional({ type: String, nullable: true })
    message: string | null;

    @ApiProperty({ example: 1, description: "Echoes the requested page" })
    page: number;

    @ApiProperty({
        example: 137,
        description: "Public screenshots on the profile",
    })
    totalCount: number;

    @ApiProperty()
    hasNextPage: boolean;
}
