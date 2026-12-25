import {
    BadRequestException,
    ForbiddenException,
    HttpException,
    HttpStatus,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
    ServiceUnavailableException,
} from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { UnrecoverableError } from "bullmq";
import {
    Brackets,
    DataSource,
    EntityManager,
    In,
    LessThan,
    MoreThanOrEqual,
    Not,
    QueryFailedError,
    type QueryDeepPartialEntity,
    Repository,
    SelectQueryBuilder,
} from "typeorm";
import { BillingService } from "../billing/billing.service";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { EConnectionType } from "../connection/connections.constants";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { EGameExternalGameCategory } from "../game/game-repository/game-repository.constants";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Profile } from "../profile/entities/profile.entity";
import {
    normalizeGameSearchQuery,
    SearchService,
} from "../search/search.service";
import { NotificationsLifecycleService } from "../notifications/notifications-lifecycle.service";
import { appendNotificationIntent } from "../notifications/notifications-outbox.service";
import { UploadService } from "../upload/upload.service";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import type { SteamPublishedFilesResponse } from "../sync/steam/steam-sync.types";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { ContentTranslationSourceType } from "../translation/translation.registry";
import {
    CAPTURE_ALLOWED_MIME_TYPES,
    CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD,
    CAPTURE_DAILY_UPLOAD_WINDOW_MS,
    CAPTURE_FAILED_RETENTION_MS,
    CAPTURE_FREE_DAILY_UPLOAD_LIMIT,
    CAPTURE_FREE_QUOTA_BYTES,
    CAPTURE_JOURNAL_MAX_ITEMS,
    CAPTURE_MAX_CAPTION_LENGTH,
    CAPTURE_MAX_FILE_SIZE_BYTES,
    CAPTURE_MAX_ORIGINAL_FILENAME_LENGTH,
    CAPTURE_MAX_PROCESSING_PER_USER,
    CAPTURE_FEED_MAX_GROUP_SIZE,
    CAPTURE_FEED_MAX_PAGE_CAPTURES,
    CAPTURE_MAX_SHOWCASE_SLOTS,
    CAPTURE_PROCESSING_FAIL_MS,
    CAPTURE_PROCESSING_REQUEUE_MS,
    CAPTURE_STEAM_IMPORT_PAGE_SIZE,
    CAPTURE_SUPPORTER_QUOTA_BYTES,
    CaptureBulkAction,
    CaptureMoment,
    CaptureProcessingStatus,
    CaptureSort,
    CaptureSource,
    CaptureVisibility,
    GameCaptureSort,
    ShowcaseLayout,
} from "./captures.constants";
import {
    CAPTURE_PREVIEW_EXTENSION,
    CAPTURE_PREVIEW_MIME_TYPE,
    CapturesImageService,
} from "./captures-image.service";
import {
    isCaptureAwaitingPost,
    isCaptureVisibleToViewer,
} from "./captures-hydration.util";
import { loadCaptureReviewUsages } from "./capture-review-usage.util";
import { loadCapturePostUsages } from "./capture-post-usage.util";
import { isValidCursorDateTime } from "../feed/feed-cursor.util";
import { findFollowingCaptures } from "../feed/following-feed-query.util";
import {
    BulkCaptureActionDto,
    BulkCaptureActionResponseDto,
    CaptureAuthorSummaryDto,
    CaptureCommentResponseDto,
    CaptureUploadAcceptedDto,
    CaptureFeedGroupDto,
    CaptureFeedQueryDto,
    CaptureGameSummaryDto,
    CaptureProcessingItemDto,
    CaptureProcessingStatusResponseDto,
    CaptureQuotaResponseDto,
    CaptureResponseDto,
    CapturesMomentCountDto,
    CreateCaptureCommentDto,
    DetectCaptureContextRequestDto,
    DetectCaptureContextResponseDto,
    DetectedCaptureFileDto,
    FindGameCapturesQueryDto,
    FindSavedCapturesQueryDto,
    FindUserCapturesQueryDto,
    GameCapturesSummaryResponseDto,
    PaginatedCaptureCommentsResponseDto,
    PaginatedCaptureFeedResponseDto,
    PaginatedCapturesResponseDto,
    PaginatedSavedCapturesResponseDto,
    SteamImportItemDto,
    SteamImportPreviewQueryDto,
    SteamImportPreviewResponseDto,
    UpdateCaptureDto,
    UploadCaptureBodyDto,
    UserCapturesSummaryResponseDto,
} from "./dto/capture.dto";
import type { CaptureProcessingJobData } from "./capture-processing.constants";
import { CaptureProcessingQueueService } from "./capture-processing-queue.service";
import {
    CaptureCommentRemovedResponseDto,
    CaptureLikeResponseDto,
    CaptureSaveResponseDto,
    CaptureSpoilerFlagResponseDto,
} from "./dto/capture-interaction.dto";
import { CaptureAlbumItem } from "./entities/capture-album-item.entity";
import { CaptureAlbum } from "./entities/capture-album.entity";
import { CaptureComment } from "./entities/capture-comment.entity";
import { CaptureLike } from "./entities/capture-like.entity";
import { CaptureSave } from "./entities/capture-save.entity";
import { Capture } from "./entities/capture.entity";
import { CaptureShowcase } from "./entities/capture-showcase.entity";
import { CaptureSpoilerVote } from "./entities/capture-spoiler-vote.entity";
import type {
    CaptureDetectionMethod,
    CaptureProcessingError,
} from "./captures.constants";
import type {
    ParsedCaptureFilename,
    ProcessedCaptureImage,
} from "./captures-image.service";
import type { ShowcaseSlotData } from "./entities/capture-showcase.entity";
import { countedPlaytimes } from "../playtime/counted-playtime";

/** Feed groups only merge shot bursts taken inside this window. */
const CAPTURE_FEED_GROUP_WINDOW_MS = 2 * 60 * 60 * 1000;
/** Page size the gallery uses when the client does not send one. */
const CAPTURE_DEFAULT_PAGE_LIMIT = 24;
/** Feed pages count grouped posts, not raw captures, since each post carries several slides. */
const CAPTURE_DEFAULT_FEED_LIMIT = 10;
// shortcut: a legacy `offset` reads up to 25 batches (~12k rows) to find its page; deeper offsets end early. Clients page with `cursor`.
const CAPTURE_FEED_OFFSET_SCAN_ROUNDS = 25;
const CAPTURE_MAX_PAGE_LIMIT = 100;
const CAPTURE_MAX_QUICK_SUGGESTIONS = 6;
/** The processing panel shows at most this many rows per list. */
const CAPTURE_PROCESSING_HISTORY_LIMIT = 200;
/** Parallel uploads from one user serialize on this lock while quota checks run. */
const CAPTURE_UPLOAD_LOCK_TIMEOUT_SECONDS = 10;
const CAPTURE_MAX_PALETTE_COLORS = 6;
const QUICK_SUGGESTIONS_FALLBACK_TTL_MS = 5 * 60 * 1000;
const CATALOG_TITLE_SEARCH_CONCURRENCY = 6;
const LIBRARY_TITLE_BATCH_SIZE = 20;
/**
 * Engagement weighted by recency for the game page: a like is worth one point, a comment two,
 * and the score decays with age so old hits do not pin the top forever.
 */
const CAPTURE_TRENDING_SCORE_SQL =
    "(capture.likesCount + (2 * capture.commentsCount) + 1) / POWER((TIMESTAMPDIFF(SECOND, capture.createdAt, NOW()) / 3600) + 2, 1.5)";

interface CaptureFeedCursor {
    createdAt: string;
    id: string;
}
type FeedCursor = CaptureFeedCursor;

interface FeedScanRawRow {
    id: string;
    profileUserId: string;
    gameId: string | number | null;
    capturedAt: Date | string | null;
    createdAt: Date | string;
    createdAtCursor?: string | null;
}

interface CaptureFeedLightRow {
    id: string;
    profileUserId: string;
    gameId: number | null;
    capturedAt: Date | null;
    createdAt: Date;
    createdAtCursor: string;
}

interface CaptureFeedLightGroup {
    rows: CaptureFeedLightRow[];
    head: CaptureFeedLightRow;
    tail: CaptureFeedLightRow;
}

interface CaptureFeedScanOptions {
    viewerUserId?: string;
    criteria: "all" | "following";
    /** Explicit following authors; when omitted, following uses the viewer + follow graph. */
    authorIds?: string[];
    cursor?: CaptureFeedCursor | null;
    groupLimit: number;
    excludeCapturesInPosts?: boolean;
    includeViewerPrivate?: boolean;
    /** Batches to read; one batch holds a whole page. */
    scanRounds?: number;
}

interface CaptureFeedScanResult {
    groups: CaptureFeedLightGroup[];
    exhausted: boolean;
    scannedThrough: CaptureFeedCursor | null;
}

interface SavedCaptureCursor {
    createdAt: string;
    captureId: string;
}

interface SavedCaptureScanRow {
    captureId: string;
    savedAtCursor: string | null;
}

const FEED_CURSOR_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

const parseUtcDate = (value: Date | string): Date =>
    value instanceof Date
        ? value
        : new Date(
              value.includes("T") || value.endsWith("Z")
                  ? value
                  : `${value.replace(" ", "T")}Z`,
          );

const formatMysqlDatetime6 = (date: Date): string =>
    `${date.toISOString().replace("T", " ").replace("Z", "")}000`;

const encodeFeedCursor = (cursor: FeedCursor): string =>
    Buffer.from(`${cursor.createdAt}|${cursor.id}`, "utf8").toString(
        "base64url",
    );

const decodeFeedCursor = (raw: string): FeedCursor => {
    if (raw.length > 256) {
        throw new BadRequestException("Invalid feed cursor.");
    }
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const parts = decoded.split("|");
    if (parts.length !== 2) {
        throw new BadRequestException("Invalid feed cursor.");
    }
    const [createdAt, id] = parts;
    if (!isValidCursorDateTime(createdAt) || !FEED_CURSOR_ID_RE.test(id)) {
        throw new BadRequestException("Invalid feed cursor.");
    }
    return { createdAt, id };
};

const encodeSavedCaptureCursor = (cursor: SavedCaptureCursor): string =>
    Buffer.from(`${cursor.createdAt}|${cursor.captureId}`, "utf8").toString(
        "base64url",
    );

const decodeSavedCaptureCursor = (raw: string): SavedCaptureCursor => {
    if (raw.length > 256) {
        throw new BadRequestException("Invalid saved captures cursor.");
    }
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const parts = decoded.split("|");
    if (parts.length !== 2) {
        throw new BadRequestException("Invalid saved captures cursor.");
    }
    const [createdAt, captureId] = parts;
    if (
        !isValidCursorDateTime(createdAt) ||
        !FEED_CURSOR_ID_RE.test(captureId)
    ) {
        throw new BadRequestException("Invalid saved captures cursor.");
    }
    return { createdAt, captureId };
};

interface UserCaptureCursor {
    sort: CaptureSort;
    /** Only part of the `most_liked` ordering; `0` for the time sorts. */
    likesCount: number;
    createdAt: string;
    id: string;
}

const USER_CAPTURE_CURSOR_LIKES_RE = /^\d{1,10}$/;

const encodeUserCaptureCursor = (cursor: UserCaptureCursor): string =>
    Buffer.from(
        `${cursor.sort}|${cursor.likesCount}|${cursor.createdAt}|${cursor.id}`,
        "utf8",
    ).toString("base64url");

const decodeUserCaptureCursor = (raw: string): UserCaptureCursor => {
    if (raw.length > 256) {
        throw new BadRequestException("Invalid captures cursor.");
    }
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const parts = decoded.split("|");
    if (parts.length !== 4) {
        throw new BadRequestException("Invalid captures cursor.");
    }
    const [sort, likesCount, createdAt, id] = parts;
    if (
        !Object.values(CaptureSort).includes(sort as CaptureSort) ||
        !USER_CAPTURE_CURSOR_LIKES_RE.test(likesCount) ||
        !isValidCursorDateTime(createdAt) ||
        !FEED_CURSOR_ID_RE.test(id)
    ) {
        throw new BadRequestException("Invalid captures cursor.");
    }
    return {
        sort: sort as CaptureSort,
        likesCount: Number(likesCount),
        createdAt,
        id,
    };
};

interface CaptureHydrationHints {
    supporterUserIds?: ReadonlySet<string>;
    gamesById?: ReadonlyMap<number, CaptureGameSummaryDto>;
    skipViewerInteractions?: boolean;
    pinnedCaptureIds?: ReadonlySet<string>;
    viewerPlaytimeMinutesByGame?: ReadonlyMap<number, number>;
}

/** Comment id plus the fields of its capture that decide visibility. */
interface CaptureCommentVisibilityRow {
    id: string;
    profileUserId: string;
    visibility: CaptureVisibility;
}

// IGDB stores protocol-relative thumbnail URLs with the size in the path.
const igdbCoverUrl = (url?: string) => {
    if (!url) return null;
    const sized = url.replace(/\/t_[a-z0-9_]+\//, "/t_cover_big/");
    return sized.startsWith("//") ? `https:${sized}` : sized;
};

const escapeLike = (value: string) =>
    value.replace(/[\\%_]/g, (character) => `\\${character}`);

const clampLimit = (value: number | undefined, fallback: number) => {
    const numeric = Number(value);
    if (value == null || !Number.isFinite(numeric)) return fallback;
    return Math.min(Math.max(Math.trunc(numeric), 1), CAPTURE_MAX_PAGE_LIMIT);
};

const clampOffset = (value: number | undefined) => {
    const numeric = Number(value);
    if (value == null || !Number.isFinite(numeric)) return 0;
    return Math.max(Math.trunc(numeric), 0);
};

/** Steam CDN hosts the client may fetch imported screenshots from. */
const STEAM_SCREENSHOT_HOSTS = new Set([
    "images.steamusercontent.com",
    "steamuserimages-a.akamaihd.net",
]);

const isSteamScreenshotUrl = (value: string | undefined): value is string => {
    if (!value) return false;
    try {
        const url = new URL(value);
        return (
            url.protocol === "https:" &&
            STEAM_SCREENSHOT_HOSTS.has(url.hostname)
        );
    } catch {
        return false;
    }
};

/** Steam's own screenshot filename, so the uploader's detect-context reads the app id. */
const steamScreenshotFilename = (appId: number, takenAt: Date) =>
    `${appId}_${takenAt.toISOString().replace(/[-:T]/g, "").slice(0, 14)}_1.jpg`;

const positiveNumberOrNull = (value: unknown) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
};

const takeCodePoints = (value: string, maxLength: number): string => {
    let result = "";
    for (const character of value) {
        if (result.length + character.length > maxLength) break;
        result += character;
    }
    return result;
};

/** Basename only, trimmed; overlong names keep a short extension and never split surrogate pairs. */
const normalizeCaptureOriginalFilename = (
    value: string | undefined | null,
): string | null => {
    const basename = (value ?? "").split(/[/\\]/).pop()?.trim() ?? "";
    if (!basename) return null;
    if (basename.length <= CAPTURE_MAX_ORIGINAL_FILENAME_LENGTH)
        return basename;

    const lastDot = basename.lastIndexOf(".");
    const extensionLength = basename.length - lastDot;
    const extension =
        lastDot > 0 && extensionLength > 1 && extensionLength <= 16
            ? basename.slice(lastDot)
            : "";
    const stem = extension ? basename.slice(0, lastDot) : basename;
    return (
        takeCodePoints(
            stem,
            CAPTURE_MAX_ORIGINAL_FILENAME_LENGTH - extension.length,
        ) + extension
    );
};

/**
 * Reads, writes and hydrates captures (player screenshots) and their social data.
 *
 * Hydration is batched: every relation a page needs (games, authors, likes, saves, spoiler
 * votes, showcase pins, viewer playtime) is loaded in a fixed number of queries, and the
 * spoiler decision is computed per viewer so the gallery never leaks a blurred image.
 */
@Injectable()
export class CapturesService {
    private readonly logger = new Logger(CapturesService.name);
    private quickSuggestionsFallbackCache: {
        expiresAt: number;
        items: CaptureGameSummaryDto[];
    } | null = null;

    constructor(
        @InjectRepository(Capture)
        private readonly captureRepository: Repository<Capture>,
        @InjectRepository(CaptureLike)
        private readonly likeRepository: Repository<CaptureLike>,
        @InjectRepository(CaptureSave)
        private readonly saveRepository: Repository<CaptureSave>,
        @InjectRepository(CaptureComment)
        private readonly commentRepository: Repository<CaptureComment>,
        @InjectRepository(CaptureSpoilerVote)
        private readonly spoilerVoteRepository: Repository<CaptureSpoilerVote>,
        @InjectRepository(CaptureShowcase)
        private readonly showcaseRepository: Repository<CaptureShowcase>,
        @InjectRepository(CaptureAlbum)
        private readonly albumRepository: Repository<CaptureAlbum>,
        @InjectRepository(CaptureAlbumItem)
        private readonly albumItemRepository: Repository<CaptureAlbumItem>,
        @InjectRepository(Profile)
        private readonly profileRepository: Repository<Profile>,
        @InjectRepository(Game)
        private readonly gameRepository: Repository<Game>,
        @InjectRepository(GameExternalGame)
        private readonly gameExternalGameRepository: Repository<GameExternalGame>,
        @InjectRepository(UserPlaytime)
        private readonly playtimeRepository: Repository<UserPlaytime>,
        @InjectRepository(UserFollow)
        private readonly followRepository: Repository<UserFollow>,
        @InjectRepository(CollectionEntry)
        private readonly collectionEntryRepository: Repository<CollectionEntry>,
        @InjectRepository(UserConnection)
        private readonly connectionRepository: Repository<UserConnection>,
        private readonly dataSource: DataSource,
        private readonly uploadService: UploadService,
        private readonly capturesImageService: CapturesImageService,
        private readonly steamSyncService: SteamSyncService,
        private readonly billingService: BillingService,
        private readonly contentTranslationQueue: ContentTranslationQueueService,
        private readonly captureProcessingQueue: CaptureProcessingQueueService,
        @Optional()
        private readonly searchService?: SearchService,
        @Optional()
        private readonly notificationsLifecycleService?: NotificationsLifecycleService,
    ) {}

    /**
     * Builds the public/authenticated shape of captures. Public so the showcase and album
     * services can reuse the same smart-spoiler and viewer state.
     */
    async hydrateCaptures(
        captures: Capture[],
        viewerUserId?: string,
        hints: CaptureHydrationHints = {},
    ): Promise<CaptureResponseDto[]> {
        if (captures.length === 0) return [];

        const captureIds = captures.map((capture) => capture.id);
        const gameIds = [
            ...new Set(
                captures
                    .map((capture) => capture.gameId)
                    .filter((gameId): gameId is number => gameId != null)
                    .map(Number),
            ),
        ];
        const missingGameIds = hints.gamesById
            ? gameIds.filter((gameId) => !hints.gamesById!.has(gameId))
            : gameIds;
        const profileUserIds = [
            ...new Set(captures.map((capture) => capture.profileUserId)),
        ];

        const [
            profiles,
            supporters,
            games,
            likes,
            saves,
            spoilerVotes,
            showcases,
            playtimeByGame,
            reviewUsagesByCapture,
            postUsagesByCapture,
        ] = await Promise.all([
            this.profileRepository.find({
                select: {
                    userId: true,
                    username: true,
                    avatar: { id: true, filename: true, extension: true },
                },
                where: { userId: In(profileUserIds) },
                relations: { avatar: true },
            }),
            hints.supporterUserIds
                ? Promise.resolve(hints.supporterUserIds)
                : this.billingService.findSupporterUserIdsIn(profileUserIds),
            missingGameIds.length > 0
                ? this.gameRepository.find({
                      select: {
                          id: true,
                          name: true,
                          cover: { id: true, url: true },
                      },
                      where: { id: In(missingGameIds) },
                      relations: { cover: true },
                  })
                : Promise.resolve([]),
            viewerUserId && !hints.skipViewerInteractions
                ? this.likeRepository.find({
                      select: { captureId: true },
                      where: {
                          captureId: In(captureIds),
                          profileUserId: viewerUserId,
                      },
                  })
                : Promise.resolve([]),
            viewerUserId && !hints.skipViewerInteractions
                ? this.saveRepository.find({
                      select: { captureId: true },
                      where: {
                          captureId: In(captureIds),
                          profileUserId: viewerUserId,
                      },
                  })
                : Promise.resolve([]),
            viewerUserId && !hints.skipViewerInteractions
                ? this.spoilerVoteRepository.find({
                      select: { captureId: true },
                      where: {
                          captureId: In(captureIds),
                          profileUserId: viewerUserId,
                      },
                  })
                : Promise.resolve([]),
            hints.pinnedCaptureIds
                ? Promise.resolve([])
                : this.showcaseRepository.find({
                      select: { profileUserId: true, slots: true },
                      where: { profileUserId: In(profileUserIds) },
                  }),
            hints.viewerPlaytimeMinutesByGame
                ? Promise.resolve(hints.viewerPlaytimeMinutesByGame)
                : viewerUserId && gameIds.length > 0
                  ? this.loadViewerPlaytimeMinutes(viewerUserId, gameIds)
                  : Promise.resolve(new Map<number, number>()),
            loadCaptureReviewUsages(this.dataSource, captures, viewerUserId),
            loadCapturePostUsages(this.dataSource, captures, viewerUserId),
        ]);

        const profileById = new Map(
            profiles.map((profile) => [profile.userId, profile]),
        );
        const gameSummaryById = new Map<number, CaptureGameSummaryDto>(
            hints.gamesById ?? [],
        );
        for (const game of games) {
            gameSummaryById.set(Number(game.id), this.toGameSummary(game));
        }
        const likedIds = new Set(likes.map((like) => like.captureId));
        const savedIds = new Set(saves.map((save) => save.captureId));
        const flaggedIds = new Set(spoilerVotes.map((vote) => vote.captureId));
        const pinnedByProfile = new Map(
            showcases.map((showcase) => [
                showcase.profileUserId,
                new Set((showcase.slots ?? []).map((slot) => slot.captureId)),
            ]),
        );

        return captures.map((capture) => {
            const viewerPlaytimeMinutes =
                playtimeByGame.get(Number(capture.gameId)) ?? null;
            const viewerShouldBlur = this.shouldBlurForViewer(
                capture,
                viewerUserId,
                viewerPlaytimeMinutes,
            );
            const gameSummary =
                capture.gameId != null
                    ? (gameSummaryById.get(Number(capture.gameId)) ?? null)
                    : null;
            const profile = profileById.get(capture.profileUserId) ?? null;

            return {
                id: capture.id,
                profileUserId: capture.profileUserId,
                gameId: capture.gameId == null ? null : Number(capture.gameId),
                platformId: capture.platformId ?? null,
                platformLabel: capture.platformLabel ?? null,
                // Only `ready` rows are hydrated, so the rendition key always exists here.
                storageKey: capture.storageKey!,
                // Clients render storage keys through the shared upload helper.
                imageUrl: capture.storageKey!,
                previewImageUrl: capture.previewStorageKey ?? null,
                originalFilename: capture.originalFilename ?? null,
                originalFormat: capture.originalFormat,
                mimeType: capture.mimeType,
                sizeBytes: Number(capture.sizeBytes),
                width: capture.width,
                height: capture.height,
                capturedAt: capture.capturedAt ?? null,
                playtimeMinutesAtCapture:
                    capture.playtimeMinutesAtCapture ?? null,
                playtimeSource: capture.playtimeSource ?? null,
                achievementName: capture.achievementName ?? null,
                achievementUnlockedOffsetMinutes:
                    capture.achievementUnlockedOffsetMinutes ?? null,
                caption: capture.caption ?? null,
                moments: capture.moments ?? [],
                crop: capture.crop ?? null,
                palette: capture.palette ?? [],
                isSpoiler: capture.isSpoiler,
                spoilerThresholdMinutes:
                    capture.spoilerThresholdMinutes ?? null,
                communitySpoilerFlags: capture.communitySpoilerFlags ?? 0,
                visibility: capture.visibility,
                source: capture.source,
                detectionNote: capture.detectionNote ?? null,
                likesCount: capture.likesCount ?? 0,
                commentsCount: capture.commentsCount ?? 0,
                savesCount:
                    viewerUserId === capture.profileUserId
                        ? (capture.savesCount ?? 0)
                        : null,
                createdAt: capture.createdAt,
                updatedAt: capture.updatedAt,
                game: gameSummary,
                author: profile
                    ? this.toAuthorSummary(
                          profile,
                          supporters.has(profile.userId),
                      )
                    : null,
                isLikedByViewer: likedIds.has(capture.id),
                isSavedByViewer: savedIds.has(capture.id),
                isPinnedInShowcase: hints.pinnedCaptureIds
                    ? hints.pinnedCaptureIds.has(capture.id)
                    : (pinnedByProfile
                          .get(capture.profileUserId)
                          ?.has(capture.id) ?? false),
                viewerShouldBlur,
                viewerPlaytimeMinutes,
                hasViewerFlaggedSpoiler: flaggedIds.has(capture.id),
                ...(viewerUserId === capture.profileUserId
                    ? {
                          isAwaitingPost: isCaptureAwaitingPost(capture),
                          reviewUsages:
                              reviewUsagesByCapture.get(
                                  capture.id.toLowerCase(),
                              ) ?? [],
                          postUsages:
                              postUsagesByCapture.get(
                                  capture.id.toLowerCase(),
                              ) ?? [],
                      }
                    : {}),
            };
        });
    }

    /**
     * Storage usage and entitlement for the capture gallery header.
     */
    async getQuota(
        userId: string,
        manager?: EntityManager,
        isSupporter?: boolean,
    ): Promise<CaptureQuotaResponseDto> {
        const repository =
            manager?.getRepository(Capture) ?? this.captureRepository;
        const [raw, supporter] = await Promise.all([
            repository
                .createQueryBuilder("capture")
                // Processing rows reserve their original size; failed rows were zeroed.
                .select(
                    "COALESCE(SUM(CASE WHEN capture.processingStatus <> 'failed' THEN capture.sizeBytes ELSE 0 END), 0)",
                    "usedBytes",
                )
                .addSelect(
                    "COALESCE(SUM(CASE WHEN capture.processingStatus = 'ready' THEN 1 ELSE 0 END), 0)",
                    "totalCaptures",
                )
                .where("capture.profileUserId = :userId", { userId })
                .getRawOne<{
                    usedBytes: string | number;
                    totalCaptures: string | number;
                }>(),
            isSupporter ?? this.billingService.isSupporter(userId),
        ]);

        return {
            usedBytes: Number(raw?.usedBytes ?? 0),
            limitBytes: supporter
                ? CAPTURE_SUPPORTER_QUOTA_BYTES
                : CAPTURE_FREE_QUOTA_BYTES,
            totalCaptures: Number(raw?.totalCaptures ?? 0),
            isSupporter: supporter,
        };
    }

    /**
     * Resolves game, platform and shot date from filenames picked in the uploader.
     */
    async detectContext(
        userId: string,
        dto: DetectCaptureContextRequestDto,
    ): Promise<DetectCaptureContextResponseDto> {
        const filenames = dto.filenames ?? [];
        const parsedFiles = filenames.map((filename) => ({
            filename,
            parsed: this.capturesImageService.parseFilenameMetadata(filename),
        }));

        const uniqueSteamAppIds = [
            ...new Set(
                parsedFiles
                    .map(({ parsed }) => parsed.steamAppId)
                    .filter((appId): appId is number => appId != null),
            ),
        ];
        const uniqueTitleQueries = [
            ...new Set(
                parsedFiles
                    .filter(({ parsed }) => parsed.steamAppId == null)
                    .map(({ parsed }) => parsed.titleQuery)
                    .filter((title): title is string => Boolean(title?.trim())),
            ),
        ];

        const [steamGamesByAppId, titleGamesByQuery, quickSuggestions] =
            await Promise.all([
                this.resolveGamesBySteamAppIds(uniqueSteamAppIds),
                this.resolveGamesByTitles(userId, uniqueTitleQueries),
                this.buildQuickSuggestions(userId),
            ]);

        const matchedGameIds = [
            ...new Set(
                parsedFiles
                    .map(({ parsed }) => {
                        const match =
                            parsed.steamAppId != null
                                ? steamGamesByAppId.get(parsed.steamAppId)
                                : parsed.titleQuery
                                  ? titleGamesByQuery.get(parsed.titleQuery)
                                  : undefined;
                        return match?.id ?? null;
                    })
                    .filter((gameId): gameId is number => gameId != null),
            ),
        ];

        const playtimeByGame =
            matchedGameIds.length > 0
                ? await this.loadViewerPlaytimeMinutes(userId, matchedGameIds)
                : new Map<number, number>();

        const files: DetectedCaptureFileDto[] = parsedFiles.map(
            ({ filename, parsed }) => {
                const game =
                    parsed.steamAppId != null
                        ? (steamGamesByAppId.get(parsed.steamAppId) ?? null)
                        : parsed.titleQuery
                          ? (titleGamesByQuery.get(parsed.titleQuery) ?? null)
                          : null;
                const gameId = game?.id ?? null;

                return {
                    filename,
                    gameId,
                    gameName: game?.name ?? null,
                    gameCoverUrl: game?.coverUrl ?? null,
                    platformLabel: parsed.platformLabel,
                    capturedAt: parsed.capturedAt,
                    playtimeMinutes:
                        gameId != null
                            ? (playtimeByGame.get(gameId) ?? null)
                            : null,
                    achievementName: null,
                    detectionMethod: this.detectionMethodFor(gameId, parsed),
                };
            },
        );

        return {
            files,
            quickSuggestions,
        };
    }

    /**
     * Accepts one screenshot for background processing: validates the header, reserves quota
     * under a per-user lock, stages the original and enqueues the worker job.
     */
    async upload(
        userId: string,
        file: Express.Multer.File,
        body: UploadCaptureBodyDto,
    ): Promise<CaptureUploadAcceptedDto> {
        if (!file?.buffer?.length) {
            throw new BadRequestException("A capture file is required.");
        }

        const normalizedMime = (file.mimetype ?? "")
            .split(";")[0]
            .trim()
            .toLowerCase();
        if (
            !(CAPTURE_ALLOWED_MIME_TYPES as readonly string[]).includes(
                normalizedMime,
            )
        ) {
            throw new BadRequestException("Unsupported image type.");
        }

        const fileSize = file.size ?? file.buffer.length;
        if (fileSize > CAPTURE_MAX_FILE_SIZE_BYTES) {
            throw new HttpException(
                {
                    statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
                    code: "CAPTURE_FILE_TOO_LARGE",
                    message: "The capture file is too large.",
                    maxBytes: CAPTURE_MAX_FILE_SIZE_BYTES,
                },
                HttpStatus.PAYLOAD_TOO_LARGE,
            );
        }

        const externalId = body.externalId ?? null;
        if (externalId && body.source !== CaptureSource.STEAM_PUBLIC) {
            throw new BadRequestException(
                "externalId is only accepted for steam_public captures.",
            );
        }
        if (
            externalId &&
            (await this.captureRepository.findOne({
                where: {
                    profileUserId: userId,
                    source: CaptureSource.STEAM_PUBLIC,
                    externalId,
                },
            }))
        ) {
            throw this.alreadyImportedException();
        }

        const probe = await this.probeCaptureOrFail(file.buffer);
        const parsed = this.capturesImageService.parseFilenameMetadata(
            file.originalname ?? "",
        );

        // Cheap unlocked checks reject most over-limit uploads before staging bytes.
        const quota = await this.getQuota(userId);
        this.assertQuotaFits(quota, fileSize);
        if (!quota.isSupporter) {
            await this.assertFreeDailyUploadLimit(userId);
        }
        await this.assertProcessingBacklog(userId);

        const staged = await this.uploadService.saveBuffer(
            userId,
            file.buffer,
            normalizedMime,
            undefined,
            "private, no-store",
        );

        let saved: Capture;
        try {
            saved = await this.withUserUploadLock(userId, async (manager) => {
                const lockedQuota = await this.getQuota(
                    userId,
                    manager,
                    quota.isSupporter,
                );
                this.assertQuotaFits(lockedQuota, fileSize);
                if (!lockedQuota.isSupporter) {
                    await this.assertFreeDailyUploadLimit(userId, manager);
                }
                await this.assertProcessingBacklog(userId, manager);

                return this.insertProcessingCapture(
                    {
                        userId,
                        file,
                        body,
                        normalizedMime,
                        fileSize,
                        parsed,
                        probe,
                        stagingStorageKey: staged.fileNameWithExtension,
                    },
                    manager,
                );
            });
        } catch (error) {
            await this.deleteStorageObject(staged.fileNameWithExtension);
            throw error;
        }

        try {
            await this.captureProcessingQueue.enqueue(
                saved.id,
                saved.pinToShowcase,
            );
        } catch (error) {
            // The row is durable and the sweeper re-enqueues it; never reject a committed upload.
            this.logger.error(
                `Could not enqueue capture ${saved.id}; the sweeper will recover it: ${error}`,
            );
        }

        return {
            id: saved.id,
            processingStatus: "processing",
            originalFilename: saved.originalFilename,
            sizeBytes: fileSize,
        };
    }

    /**
     * Worker job: decodes the staged original, stores the renditions, resolves game and
     * playtime and publishes the row. Busy work never touches the API request path.
     */
    async processCaptureJob(
        data: CaptureProcessingJobData,
        job: { attemptsMade: number; opts: { attempts?: number } },
    ): Promise<void> {
        let capture: Capture | null = null;
        let renditionKeys: { stored: string; preview: string } | null = null;
        let publishAttempted = false;
        let published = false;

        try {
            capture = await this.captureRepository.findOne({
                where: { id: data.captureId },
            });
            if (!capture) return;

            if (capture.processingStatus === CaptureProcessingStatus.READY) {
                // A retry after publication only needs to finish the deferred pin.
                if (capture.pinToShowcase) {
                    await this.pinPublishedCapture(capture);
                }
                return;
            }
            if (
                capture.processingStatus !==
                    CaptureProcessingStatus.PROCESSING ||
                !capture.stagingStorageKey
            ) {
                return;
            }

            const isSupporter = await this.billingService.isSupporter(
                capture.profileUserId,
            );
            let processed: ProcessedCaptureImage;
            try {
                const original = await this.uploadService.read(
                    capture.stagingStorageKey,
                );
                processed = await this.capturesImageService.processUpload(
                    original,
                    capture.mimeType,
                    isSupporter,
                );
            } catch (error) {
                if (error instanceof BadRequestException) {
                    throw new UnrecoverableError(
                        "The capture image could not be decoded.",
                    );
                }
                throw error;
            }

            const stored = await this.uploadService.saveBuffer(
                capture.profileUserId,
                processed.outputBuffer,
                processed.outputMimeType,
                processed.outputExtension,
            );
            let storedPreview: Awaited<ReturnType<UploadService["saveBuffer"]>>;
            try {
                storedPreview = await this.uploadService.saveBuffer(
                    capture.profileUserId,
                    processed.previewBuffer,
                    CAPTURE_PREVIEW_MIME_TYPE,
                    CAPTURE_PREVIEW_EXTENSION,
                );
            } catch (error) {
                await this.deleteStorageObject(stored.fileNameWithExtension);
                throw error;
            }
            renditionKeys = {
                stored: stored.fileNameWithExtension,
                preview: storedPreview.fileNameWithExtension,
            };

            const parsed = this.capturesImageService.parseFilenameMetadata(
                capture.originalFilename ?? "",
            );
            let detectedGame: CaptureGameSummaryDto | null = null;
            let gameId = capture.gameId == null ? null : Number(capture.gameId);
            if (gameId == null) {
                detectedGame = await this.detectGameFromParsed(
                    capture.profileUserId,
                    parsed,
                );
                gameId = detectedGame ? detectedGame.id : null;
            }
            const playtime =
                gameId == null
                    ? { minutes: null, source: null }
                    : await this.resolvePlaytime(capture.profileUserId, gameId);
            const detectionNote =
                capture.gameId == null && detectedGame
                    ? parsed.steamAppId != null
                        ? "Matched the Steam app id in the filename."
                        : "Matched the game title in the filename."
                    : null;

            publishAttempted = true;
            const result = await this.captureRepository
                .createQueryBuilder()
                .update(Capture)
                .set({
                    gameId,
                    storageKey: stored.fileNameWithExtension,
                    previewStorageKey: storedPreview.fileNameWithExtension,
                    stagingStorageKey: null,
                    processingStatus: CaptureProcessingStatus.READY,
                    processingError: null,
                    originalFormat: processed.originalFormat,
                    mimeType: processed.outputMimeType,
                    sizeBytes: processed.sizeBytes,
                    width: processed.width,
                    height: processed.height,
                    capturedAt: capture.capturedAt ?? processed.capturedAt,
                    playtimeMinutesAtCapture: playtime.minutes,
                    playtimeSource: playtime.source,
                    palette: processed.palette,
                    detectionNote,
                })
                .where("id = :id AND processingStatus = :processingStatus", {
                    id: capture.id,
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                })
                .execute();

            if (!result.affected) {
                // The owner deleted the row while it was processing.
                await Promise.all([
                    this.deleteStorageObject(stored.fileNameWithExtension),
                    this.deleteStorageObject(
                        storedPreview.fileNameWithExtension,
                    ),
                ]);
                renditionKeys = null;
                return;
            }
            published = true;

            await this.deleteStorageObject(capture.stagingStorageKey);

            if (capture.caption) {
                void this.contentTranslationQueue.enqueue(
                    ContentTranslationSourceType.CAPTURE_CAPTION,
                    capture.id,
                );
            }
            if (capture.pinToShowcase) {
                await this.pinPublishedCapture(capture);
            }
        } catch (error) {
            if (!published && capture && renditionKeys) {
                const referenced =
                    publishAttempted &&
                    (await this.captureReferencesRenditions(
                        capture.id,
                        renditionKeys,
                    ));
                if (!referenced) {
                    await Promise.all([
                        this.deleteStorageObject(renditionKeys.stored),
                        this.deleteStorageObject(renditionKeys.preview),
                    ]);
                }
            }

            const finalAttempt =
                job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
            if (error instanceof UnrecoverableError || finalAttempt) {
                await this.markProcessingFailed(
                    capture ?? { id: data.captureId },
                    error instanceof UnrecoverableError
                        ? "invalid_image"
                        : "processing_failed",
                );
            }
            throw error;
        }
    }

    /**
     * Upload panel: the owner's in-flight and failed rows, newest first.
     */
    async getProcessingStatus(
        userId: string,
    ): Promise<CaptureProcessingStatusResponseDto> {
        const select = {
            id: true,
            originalFilename: true,
            gameId: true,
            processingStatus: true,
            processingError: true,
            createdAt: true,
        };
        const { processing, processingCount, failed, failedCount } =
            await this.dataSource.transaction(
                "REPEATABLE READ",
                async (manager) => {
                    const repository = manager.getRepository(Capture);
                    const processing = await repository.find({
                        select,
                        where: {
                            profileUserId: userId,
                            processingStatus:
                                CaptureProcessingStatus.PROCESSING,
                        },
                        order: { createdAt: "DESC" },
                        take: CAPTURE_PROCESSING_HISTORY_LIMIT,
                    });
                    const processingCount = await repository.count({
                        where: {
                            profileUserId: userId,
                            processingStatus:
                                CaptureProcessingStatus.PROCESSING,
                        },
                    });
                    const failed = await repository.find({
                        select,
                        where: {
                            profileUserId: userId,
                            processingStatus: CaptureProcessingStatus.FAILED,
                        },
                        order: { createdAt: "DESC" },
                        take: CAPTURE_PROCESSING_HISTORY_LIMIT,
                    });
                    const failedCount = await repository.count({
                        where: {
                            profileUserId: userId,
                            processingStatus: CaptureProcessingStatus.FAILED,
                        },
                    });
                    return {
                        processing,
                        processingCount,
                        failed,
                        failedCount,
                    };
                },
            );

        return {
            processing: processing.map((capture) =>
                this.toProcessingItem(capture),
            ),
            failed: failed.map((capture) => this.toProcessingItem(capture)),
            processingCount,
            failedCount,
            maxProcessing: CAPTURE_MAX_PROCESSING_PER_USER,
        };
    }

    /**
     * Worker safety net: re-enqueues lost jobs, fails rows stuck over two hours and drops
     * failed rows the owner never dismissed.
     */
    @Cron("*/10 * * * *")
    async sweepCaptureProcessing(): Promise<void> {
        const now = Date.now();
        const stale = await this.captureRepository.find({
            where: {
                processingStatus: CaptureProcessingStatus.PROCESSING,
                createdAt: LessThan(
                    new Date(now - CAPTURE_PROCESSING_REQUEUE_MS),
                ),
            },
            order: { createdAt: "ASC" },
            take: 500,
        });

        for (const capture of stale) {
            try {
                if (
                    capture.createdAt.getTime() <
                    now - CAPTURE_PROCESSING_FAIL_MS
                ) {
                    await this.markProcessingFailed(
                        capture,
                        "processing_failed",
                    );
                } else if (
                    !(await this.captureProcessingQueue.hasLiveJob(capture.id))
                ) {
                    await this.captureProcessingQueue.enqueue(
                        capture.id,
                        capture.pinToShowcase,
                    );
                }
            } catch (error) {
                this.logger.error(
                    `Could not recover capture ${capture.id}: ${error}`,
                );
            }
        }

        const expired = await this.captureRepository.find({
            select: { id: true, stagingStorageKey: true },
            where: {
                processingStatus: CaptureProcessingStatus.FAILED,
                createdAt: LessThan(
                    new Date(now - CAPTURE_FAILED_RETENTION_MS),
                ),
            },
            take: 500,
        });
        const removable: string[] = [];
        for (const capture of expired) {
            if (
                !capture.stagingStorageKey ||
                (await this.deleteStorageObject(capture.stagingStorageKey))
            ) {
                removable.push(capture.id);
            }
        }
        if (removable.length > 0) {
            await this.captureRepository.delete({ id: In(removable) });
        }
    }

    /**
     * Gallery listing for one profile, honoring the viewer's access to followers/private shots.
     * Keyset paging keeps deep pages as cheap as the first one; `offset` remains for older
     * clients that paginate by page position.
     */
    async findAllForUser(
        targetUserId: string,
        query: FindUserCapturesQueryDto,
        viewerUserId?: string,
    ): Promise<PaginatedCapturesResponseDto> {
        const visibilityLevels = await this.resolveVisibilityLevels(
            viewerUserId,
            targetUserId,
        );
        const sort = query.sort ?? CaptureSort.NEWEST;
        const limit = clampLimit(query.limit, CAPTURE_DEFAULT_PAGE_LIMIT);
        const startCursor = query.cursor?.trim()
            ? decodeUserCaptureCursor(query.cursor.trim())
            : null;
        if (startCursor && startCursor.sort !== sort) {
            throw new BadRequestException(
                "Captures cursor does not match the requested sort.",
            );
        }
        const offset = startCursor ? 0 : clampOffset(query.offset);

        const pageQb = this.buildUserCapturesQuery(
            targetUserId,
            query,
            visibilityLevels,
        );

        switch (sort) {
            case CaptureSort.OLDEST:
                pageQb
                    .orderBy("capture.createdAt", "ASC")
                    .addOrderBy("capture.id", "ASC");
                break;
            case CaptureSort.MOST_LIKED:
                pageQb
                    .orderBy("capture.likesCount", "DESC")
                    .addOrderBy("capture.createdAt", "DESC")
                    .addOrderBy("capture.id", "DESC");
                break;
            default:
                pageQb
                    .orderBy("capture.createdAt", "DESC")
                    .addOrderBy("capture.id", "DESC");
        }

        if (startCursor) {
            const cursorCreatedAt = startCursor.createdAt;
            const cursorId = startCursor.id;
            // The leading equality lets MySQL seek the ordering index instead of scanning
            // from the profile's first row; same shape as the feed keyset.
            switch (sort) {
                case CaptureSort.OLDEST:
                    pageQb.andWhere(
                        "capture.createdAt >= :cursorCreatedAt AND (capture.createdAt > :cursorCreatedAt OR capture.id > :cursorId)",
                        { cursorCreatedAt, cursorId },
                    );
                    break;
                case CaptureSort.MOST_LIKED:
                    pageQb.andWhere(
                        "capture.likesCount <= :cursorLikes AND (capture.likesCount < :cursorLikes OR (capture.createdAt <= :cursorCreatedAt AND (capture.createdAt < :cursorCreatedAt OR capture.id < :cursorId)))",
                        {
                            cursorLikes: startCursor.likesCount,
                            cursorCreatedAt,
                            cursorId,
                        },
                    );
                    break;
                default:
                    pageQb.andWhere(
                        "capture.createdAt <= :cursorCreatedAt AND (capture.createdAt < :cursorCreatedAt OR capture.id < :cursorId)",
                        { cursorCreatedAt, cursorId },
                    );
            }
        }

        // Fetch one extra row so `hasNextPage` needs no COUNT over the whole gallery.
        const { entities, raw } = await pageQb
            .addSelect(
                "DATE_FORMAT(capture.createdAt, '%Y-%m-%d %H:%i:%s.%f')",
                "createdAtCursor",
            )
            .offset(offset)
            .limit(limit + 1)
            .getRawAndEntities<{ createdAtCursor?: string | null }>();

        const hasNextPage = entities.length > limit;
        const captures = hasNextPage ? entities.slice(0, limit) : entities;
        const lastCapture = captures[captures.length - 1];
        const lastCreatedAtCursor = raw[captures.length - 1]?.createdAtCursor;

        return {
            data: await this.hydrateCaptures(captures, viewerUserId),
            nextCursor:
                hasNextPage && lastCapture
                    ? encodeUserCaptureCursor({
                          sort,
                          likesCount:
                              sort === CaptureSort.MOST_LIKED
                                  ? lastCapture.likesCount
                                  : 0,
                          createdAt:
                              lastCreatedAtCursor ||
                              formatMysqlDatetime6(lastCapture.createdAt),
                          id: lastCapture.id,
                      })
                    : null,
            hasNextPage,
        };
    }

    /**
     * Community gallery of one game for the game page: only captures any viewer may see, exactly
     * like the feed. `trending` pages by offset (engagement/recency score), while `newest` and
     * `most_liked` reuse the profile gallery's keyset cursors.
     */
    async findAllForGame(
        gameId: number,
        query: FindGameCapturesQueryDto,
        viewerUserId?: string,
    ): Promise<PaginatedCapturesResponseDto> {
        this.assertPositiveGameId(gameId);

        const sort = query.sort ?? GameCaptureSort.TRENDING;
        const limit = clampLimit(query.limit, CAPTURE_DEFAULT_PAGE_LIMIT);
        const rawCursor = query.cursor?.trim();
        if (rawCursor && sort === GameCaptureSort.TRENDING) {
            throw new BadRequestException(
                "The trending sort is paged with `offset` and does not accept a cursor.",
            );
        }
        const startCursor = rawCursor
            ? decodeUserCaptureCursor(rawCursor)
            : null;
        const keysetSort =
            sort === GameCaptureSort.MOST_LIKED
                ? CaptureSort.MOST_LIKED
                : CaptureSort.NEWEST;
        if (startCursor && startCursor.sort !== keysetSort) {
            throw new BadRequestException(
                "Captures cursor does not match the requested sort.",
            );
        }
        const offset = startCursor ? 0 : clampOffset(query.offset);

        const pageQb = this.buildPublicGameCapturesQuery(gameId, query.moment);

        switch (sort) {
            case GameCaptureSort.NEWEST:
                pageQb
                    .orderBy("capture.createdAt", "DESC")
                    .addOrderBy("capture.id", "DESC");
                break;
            case GameCaptureSort.MOST_LIKED:
                pageQb
                    .orderBy("capture.likesCount", "DESC")
                    .addOrderBy("capture.createdAt", "DESC")
                    .addOrderBy("capture.id", "DESC");
                break;
            default:
                pageQb
                    .orderBy(CAPTURE_TRENDING_SCORE_SQL, "DESC")
                    .addOrderBy("capture.createdAt", "DESC")
                    .addOrderBy("capture.id", "DESC");
        }

        if (startCursor) {
            const cursorCreatedAt = startCursor.createdAt;
            const cursorId = startCursor.id;
            // Same keyset shapes as the profile gallery, so MySQL seeks the ordering index.
            if (sort === GameCaptureSort.MOST_LIKED) {
                pageQb.andWhere(
                    "capture.likesCount <= :cursorLikes AND (capture.likesCount < :cursorLikes OR (capture.createdAt <= :cursorCreatedAt AND (capture.createdAt < :cursorCreatedAt OR capture.id < :cursorId)))",
                    {
                        cursorLikes: startCursor.likesCount,
                        cursorCreatedAt,
                        cursorId,
                    },
                );
            } else {
                pageQb.andWhere(
                    "capture.createdAt <= :cursorCreatedAt AND (capture.createdAt < :cursorCreatedAt OR capture.id < :cursorId)",
                    { cursorCreatedAt, cursorId },
                );
            }
        }

        // One extra row answers `hasNextPage` without a COUNT over the whole game.
        const { entities, raw } = await pageQb
            .addSelect(
                "DATE_FORMAT(capture.createdAt, '%Y-%m-%d %H:%i:%s.%f')",
                "createdAtCursor",
            )
            .offset(offset)
            .limit(limit + 1)
            .getRawAndEntities<{ createdAtCursor?: string | null }>();

        const hasNextPage = entities.length > limit;
        const captures = hasNextPage ? entities.slice(0, limit) : entities;
        const lastCapture = captures[captures.length - 1];
        const lastCreatedAtCursor = raw[captures.length - 1]?.createdAtCursor;

        return {
            data: await this.hydrateCaptures(captures, viewerUserId),
            nextCursor:
                hasNextPage && lastCapture && sort !== GameCaptureSort.TRENDING
                    ? encodeUserCaptureCursor({
                          sort: keysetSort,
                          likesCount:
                              sort === GameCaptureSort.MOST_LIKED
                                  ? lastCapture.likesCount
                                  : 0,
                          createdAt:
                              lastCreatedAtCursor ||
                              formatMysqlDatetime6(lastCapture.createdAt),
                          id: lastCapture.id,
                      })
                    : null,
            hasNextPage,
        };
    }

    /**
     * Game page statistics: how many community captures exist, how many the viewer sees blurred
     * and the moment breakdown. Visibility is the same as the listing; the blur count mirrors
     * `computeViewerShouldBlur` in SQL so it never loads every capture row.
     */
    async getGameSummary(
        gameId: number,
        viewerUserId?: string,
    ): Promise<GameCapturesSummaryResponseDto> {
        this.assertPositiveGameId(gameId);

        const viewerPlaytimeMinutes = viewerUserId
            ? ((
                  await this.loadViewerPlaytimeMinutes(viewerUserId, [gameId])
              ).get(gameId) ?? null)
            : null;

        const [totals, momentRows] = await Promise.all([
            this.buildPublicGameCapturesQuery(gameId)
                .select("COUNT(*)", "total")
                .addSelect(
                    `COALESCE(SUM(CASE WHEN
                        capture.profileUserId <> COALESCE(:viewerUserId, '')
                        AND (capture.isSpoiler = 1 OR COALESCE(capture.communitySpoilerFlags, 0) >= :spoilerFlagThreshold)
                        AND NOT (
                            capture.spoilerThresholdMinutes IS NOT NULL
                            AND :viewerPlaytimeMinutes IS NOT NULL
                            AND :viewerPlaytimeMinutes >= capture.spoilerThresholdMinutes
                        )
                    THEN 1 ELSE 0 END), 0)`,
                    "spoilerHiddenCount",
                )
                .setParameters({
                    viewerUserId: viewerUserId ?? null,
                    viewerPlaytimeMinutes,
                    spoilerFlagThreshold:
                        CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD,
                })
                .getRawOne<{
                    total: string | number;
                    spoilerHiddenCount: string | number;
                }>(),
            this.captureRepository.query(
                `SELECT jt.moment AS moment, COUNT(*) AS count
                 FROM capture c
                 JOIN JSON_TABLE(c.moments, '$[*]' COLUMNS (moment VARCHAR(32) PATH '$')) jt
                 WHERE c.gameId = ? AND c.visibility = ? AND c.processingStatus = ?
                 GROUP BY jt.moment
                 ORDER BY count DESC`,
                [
                    gameId,
                    CaptureVisibility.PUBLIC,
                    CaptureProcessingStatus.READY,
                ],
            ) as Promise<{ moment: CaptureMoment; count: string | number }[]>,
        ]);

        const moments: CapturesMomentCountDto[] = (momentRows ?? [])
            .filter((row) => Boolean(row.moment))
            .map((row) => ({ moment: row.moment, count: Number(row.count) }))
            .filter((row) => row.count > 0)
            .sort((left, right) => right.count - left.count);

        return {
            total: Number(totals?.total ?? 0),
            spoilerHiddenCount: Number(totals?.spoilerHiddenCount ?? 0),
            viewerPlaytimeMinutes,
            moments,
        };
    }

    /**
     * Captures of one game for the journal playlog: same visibility as the gallery,
     * newest shot first, capped so a huge gallery cannot bloat the timeline.
     */
    async findAllForJournal(
        targetUserId: string,
        gameId: number,
        viewerUserId?: string,
    ): Promise<CaptureResponseDto[]> {
        const visibilityLevels = await this.resolveVisibilityLevels(
            viewerUserId,
            targetUserId,
        );
        const captures = await this.buildUserCapturesQuery(
            targetUserId,
            { gameId },
            visibilityLevels,
        )
            .orderBy("COALESCE(capture.capturedAt, capture.createdAt)", "DESC")
            .addOrderBy("capture.id", "DESC")
            .limit(CAPTURE_JOURNAL_MAX_ITEMS)
            .getMany();

        return this.hydrateCaptures(captures, viewerUserId);
    }

    /**
     * Profile header statistics: counts, dominant palette, moments and the game breakdown.
     */
    async getUserSummary(
        targetUserId: string,
        viewerUserId?: string,
    ): Promise<UserCapturesSummaryResponseDto> {
        const visibilityLevels = await this.resolveVisibilityLevels(
            viewerUserId,
            targetUserId,
        );

        const visibilityClause = visibilityLevels
            ? ` AND c.visibility IN (${visibilityLevels.map(() => "?").join(", ")})`
            : "";
        const readyClause = " AND c.processingStatus = 'ready'";
        const rawParams: unknown[] = visibilityLevels
            ? [targetUserId, ...visibilityLevels]
            : [targetUserId];

        const applyVisibility = <T extends SelectQueryBuilder<Capture>>(
            qb: T,
        ) => {
            qb.where("capture.profileUserId = :targetUserId", {
                targetUserId,
            }).andWhere("capture.processingStatus = :captureReady", {
                captureReady: CaptureProcessingStatus.READY,
            });
            if (visibilityLevels) {
                qb.andWhere("capture.visibility IN (:...visibilityLevels)", {
                    visibilityLevels,
                });
            }
            return qb;
        };

        const [totalsRaw, gameRows, paletteRows, momentRows, showcase] =
            await Promise.all([
                applyVisibility(
                    this.captureRepository.createQueryBuilder("capture"),
                )
                    .select("COUNT(*)", "totalCaptures")
                    .addSelect(
                        "COALESCE(SUM(capture.likesCount), 0)",
                        "totalLikes",
                    )
                    .addSelect("MIN(capture.createdAt)", "firstCaptureAt")
                    .getRawOne<{
                        totalCaptures: string | number;
                        totalLikes: string | number;
                        firstCaptureAt: Date | string | null;
                    }>(),
                applyVisibility(
                    this.captureRepository.createQueryBuilder("capture"),
                )
                    .select("capture.gameId", "gameId")
                    .addSelect("COUNT(*)", "count")
                    .andWhere("capture.gameId IS NOT NULL")
                    .groupBy("capture.gameId")
                    .orderBy("count", "DESC")
                    .getRawMany<{
                        gameId: string | number;
                        count: string | number;
                    }>(),
                this.captureRepository.query(
                    `SELECT jt.color AS color, COUNT(*) AS count
                     FROM capture c
                     JOIN JSON_TABLE(c.palette, '$[*]' COLUMNS (color VARCHAR(16) PATH '$')) jt
                     WHERE c.profileUserId = ?${visibilityClause}${readyClause}
                     GROUP BY jt.color
                     ORDER BY count DESC
                     LIMIT ${CAPTURE_MAX_PALETTE_COLORS}`,
                    rawParams,
                ) as Promise<{ color: string; count: string | number }[]>,
                this.captureRepository.query(
                    `SELECT jt.moment AS moment, COUNT(*) AS count
                     FROM capture c
                     JOIN JSON_TABLE(c.moments, '$[*]' COLUMNS (moment VARCHAR(32) PATH '$')) jt
                     WHERE c.profileUserId = ?${visibilityClause}${readyClause}
                     GROUP BY jt.moment
                     ORDER BY count DESC`,
                    rawParams,
                ) as Promise<
                    { moment: CaptureMoment; count: string | number }[]
                >,
                this.showcaseRepository.findOne({
                    select: { profileUserId: true, slots: true },
                    where: { profileUserId: targetUserId },
                }),
            ]);

        const gameCounts = new Map<number, number>();
        for (const row of gameRows) {
            if (row.gameId == null) continue;
            gameCounts.set(Number(row.gameId), Number(row.count));
        }

        const palette = paletteRows
            .filter((row) => Boolean(row.color))
            .map((row) => row.color);
        const topMoments = momentRows
            .filter((row) => Boolean(row.moment))
            .map((row) => ({ moment: row.moment, count: Number(row.count) }));
        const firstCaptureAt =
            totalsRaw?.firstCaptureAt == null
                ? null
                : totalsRaw.firstCaptureAt instanceof Date
                  ? totalsRaw.firstCaptureAt
                  : new Date(totalsRaw.firstCaptureAt);

        const gameBreakdown = await this.buildGameBreakdown(gameCounts);

        return {
            totalCaptures: Number(totalsRaw?.totalCaptures ?? 0),
            totalGames: gameCounts.size,
            totalLikes: Number(totalsRaw?.totalLikes ?? 0),
            showcaseCount: showcase?.slots?.length ?? 0,
            firstCaptureAt,
            palette,
            topMoments,
            mostPhotographedGame: gameBreakdown[0] ?? null,
            gamesBreakdown: gameBreakdown,
        };
    }

    /**
     * Community feed. Consecutive shots from the same author and game within two hours are
     * grouped into one card, matching the design's "published 3 captures" slides.
     */
    async getFeed(
        query: CaptureFeedQueryDto,
        viewerUserId?: string,
    ): Promise<PaginatedCaptureFeedResponseDto> {
        const limit = clampLimit(query.limit, CAPTURE_DEFAULT_FEED_LIMIT);
        const startCursor = query.cursor?.trim()
            ? decodeFeedCursor(query.cursor.trim())
            : null;
        const offset = startCursor ? 0 : clampOffset(query.offset);
        const criteria = query.criteria ?? "all";
        const targetGroupCount = offset + limit + 1;

        const scan = await this.scanFeedGroups({
            viewerUserId,
            criteria,
            cursor: startCursor,
            groupLimit: targetGroupCount,
            excludeCapturesInPosts: false,
            // The next offset skips `limit` groups, so a page asked by offset (0 included) must be
            // full. A cursor resumes where the page ended, so one bounded batch is enough.
            scanRounds:
                !startCursor && query.offset !== undefined
                    ? CAPTURE_FEED_OFFSET_SCAN_ROUNDS
                    : 1,
        });
        const rawGroups = scan.groups;
        const pageGroups = rawGroups.slice(offset, offset + limit);
        if (pageGroups.length === 0) {
            return {
                data: [],
                nextCursor: null,
                hasNextPage: false,
            };
        }

        const hydratedGroups = await this.hydrateFeedCaptureGroups(
            pageGroups,
            viewerUserId,
        );
        const data = pageGroups
            .map((group) => hydratedGroups.get(group.head.id))
            .filter((group): group is CaptureFeedGroupDto => Boolean(group));

        const hasNextPage =
            rawGroups.length >= targetGroupCount || !scan.exhausted;
        const lastRow = pageGroups[pageGroups.length - 1]?.tail ?? null;
        const nextCursor =
            hasNextPage && lastRow
                ? encodeFeedCursor({
                      createdAt: lastRow.createdAtCursor,
                      id: lastRow.id,
                  })
                : null;

        return {
            data,
            nextCursor,
            hasNextPage,
        };
    }

    /**
     * Light grouped keyset scan shared by the captures feed and the combined feed.
     * The first `groupLimit - 1` groups are complete; group number `groupLimit` only
     * proves that more exist and may be open, so callers must not show it. A group cut
     * by the end of the scan is left out, and `scannedThrough` marks the unread boundary:
     * a page of huge bursts holds fewer groups than its limit, never a partial group.
     */
    async scanFeedGroups(
        options: CaptureFeedScanOptions,
    ): Promise<CaptureFeedScanResult> {
        const {
            viewerUserId,
            criteria,
            cursor: startCursor = null,
            groupLimit,
            excludeCapturesInPosts = false,
        } = options;

        let followingAuthorIds: string[] | undefined;
        let ownPrivateAllowed = false;
        if (criteria === "following") {
            if (options.authorIds) {
                followingAuthorIds = [...new Set(options.authorIds)];
                ownPrivateAllowed = options.includeViewerPrivate === true;
            } else if (viewerUserId) {
                const followed = await this.followRepository.find({
                    where: { followerUserId: viewerUserId },
                    select: { followedUserId: true },
                });
                if (followed.length > 0) {
                    followingAuthorIds = [
                        ...new Set([
                            viewerUserId,
                            ...followed.map((follow) => follow.followedUserId),
                        ]),
                    ];
                    ownPrivateAllowed = options.includeViewerPrivate !== false;
                }
            }
        }

        const fetchBatch = (
            limit: number,
            cursor: FeedCursor | null,
        ): Promise<FeedScanRawRow[]> => {
            if (followingAuthorIds) {
                return findFollowingCaptures(
                    (sql, params) => this.dataSource.query(sql, params),
                    {
                        authorIds: followingAuthorIds,
                        viewerUserId,
                        ownPrivateAllowed,
                        excludeCapturesInPosts,
                        cursor,
                        limit,
                    },
                );
            }
            const qb = this.captureRepository
                .createQueryBuilder("capture")
                .select("capture.id", "id")
                .addSelect("capture.profileUserId", "profileUserId")
                .addSelect("capture.gameId", "gameId")
                .addSelect("capture.capturedAt", "capturedAt")
                .addSelect("capture.createdAt", "createdAt")
                .addSelect(
                    "DATE_FORMAT(capture.createdAt, '%Y-%m-%d %H:%i:%s.%f')",
                    "createdAtCursor",
                )
                .where("capture.visibility = :publicVisibility", {
                    publicVisibility: CaptureVisibility.PUBLIC,
                })
                .andWhere("capture.processingStatus = :captureReady", {
                    captureReady: CaptureProcessingStatus.READY,
                })
                .orderBy("capture.createdAt", "DESC")
                .addOrderBy("capture.id", "DESC")
                .limit(limit);
            if (excludeCapturesInPosts) {
                // Without the hint MySQL picks the index without inLivePost and walks every newer attached capture.
                qb.andWhere("capture.inLivePost = 0").useIndex(
                    "IDX_capture_inlive_vis_created",
                );
            }
            if (cursor) {
                // Explicit `createdAt <=` lets MySQL seek into the ordered index instead of scanning from the top.
                qb.andWhere(
                    "capture.createdAt <= :cursorCreatedAt AND (capture.createdAt < :cursorCreatedAt OR capture.id < :cursorId)",
                    {
                        cursorCreatedAt: cursor.createdAt,
                        cursorId: cursor.id,
                    },
                );
            }
            return qb.getRawMany<FeedScanRawRow>();
        };

        // Phase 1: keyset-step lightweight grouping columns only, avoiding O(R²) OFFSET scans and SELECT * for skipped rows.
        const groups: CaptureFeedLightGroup[] = [];
        // Enough for full cards on the whole page, plus the row that starts the next group.
        const batchSize =
            Math.min(
                (groupLimit - 1) * CAPTURE_FEED_MAX_GROUP_SIZE,
                CAPTURE_FEED_MAX_PAGE_CAPTURES,
            ) + 1;
        let scanCursor: FeedCursor | null = startCursor;
        let exhausted = false;
        const maxRounds = options.scanRounds ?? 1;

        for (
            let round = 0;
            round < maxRounds && !exhausted && groups.length < groupLimit;
            round++
        ) {
            const batch = await fetchBatch(batchSize, scanCursor);
            exhausted = batch.length < batchSize;

            for (const rawRow of batch) {
                const createdAt = parseUtcDate(rawRow.createdAt);
                const row: CaptureFeedLightRow = {
                    id: rawRow.id,
                    profileUserId: rawRow.profileUserId,
                    gameId:
                        rawRow.gameId == null ? null : Number(rawRow.gameId),
                    capturedAt:
                        rawRow.capturedAt == null
                            ? null
                            : parseUtcDate(rawRow.capturedAt),
                    createdAt,
                    createdAtCursor:
                        rawRow.createdAtCursor ||
                        formatMysqlDatetime6(createdAt),
                };
                scanCursor = { createdAt: row.createdAtCursor, id: row.id };

                const currentGroup = groups[groups.length - 1];
                if (
                    currentGroup &&
                    currentGroup.rows.length < CAPTURE_FEED_MAX_GROUP_SIZE &&
                    this.belongsToFeedGroup(currentGroup.tail, row)
                ) {
                    currentGroup.rows.push(row);
                    currentGroup.tail = row;
                    continue;
                }
                groups.push({ rows: [row], head: row, tail: row });
                // The start of the last requested group completes every group before it.
                if (groups.length >= groupLimit) {
                    exhausted = false;
                    break;
                }
            }
        }

        // The end of the scan can cut the last group; leave it unread. A batch is
        // larger than a group, so at least one complete group always remains.
        const lastGroup = groups[groups.length - 1];
        if (
            !exhausted &&
            groups.length < groupLimit &&
            lastGroup &&
            lastGroup.rows.length < CAPTURE_FEED_MAX_GROUP_SIZE
        ) {
            groups.pop();
            scanCursor = {
                createdAt: lastGroup.head.createdAtCursor,
                id: lastGroup.head.id,
            };
        }

        return { groups, exhausted, scannedThrough: scanCursor };
    }

    /** Phase 2: fetch full capture rows only for the selected groups and hydrate them. */
    async hydrateFeedCaptureGroups(
        groups: CaptureFeedLightGroup[],
        viewerUserId?: string,
    ): Promise<Map<string, CaptureFeedGroupDto>> {
        const result = new Map<string, CaptureFeedGroupDto>();
        const pageCaptureIds = groups.flatMap((group) =>
            group.rows.map((row) => row.id),
        );
        if (pageCaptureIds.length === 0) return result;

        const pageCaptureRows = await this.captureRepository.find({
            where: { id: In(pageCaptureIds) },
        });
        const captureById = new Map(
            pageCaptureRows.map((capture) => [capture.id, capture]),
        );
        const orderedCaptures = pageCaptureIds
            .map((id) => captureById.get(id))
            .filter((capture): capture is Capture => Boolean(capture));
        const hydrated = await this.hydrateCaptures(
            orderedCaptures,
            viewerUserId,
        );
        const hydratedById = new Map(
            hydrated.map((capture) => [capture.id, capture]),
        );

        for (const group of groups) {
            const captures = group.rows
                .map((raw) => hydratedById.get(raw.id))
                .filter((item): item is CaptureResponseDto => Boolean(item));
            const head = captures[0];
            if (!head?.author) continue;
            result.set(group.head.id, {
                id: `${head.profileUserId}:${head.game?.id ?? "none"}:${head.id}`,
                author: head.author,
                game: head.game,
                createdAt: head.createdAt,
                playtimeMinutesAtCapture: head.playtimeMinutesAtCapture,
                captures,
            });
        }
        return result;
    }

    /**
     * The viewer's private saved list: newest save first, visibility re-checked at read time.
     * Legacy self-saves stay hidden, and private captures of other users never appear.
     */
    async findSaved(
        viewerUserId: string,
        query: FindSavedCapturesQueryDto,
    ): Promise<PaginatedSavedCapturesResponseDto> {
        const limit = clampLimit(query.limit, CAPTURE_DEFAULT_PAGE_LIMIT);
        const startCursor = query.cursor?.trim()
            ? decodeSavedCaptureCursor(query.cursor.trim())
            : null;

        const pageQb = this.saveRepository
            .createQueryBuilder("save")
            .innerJoin(Capture, "capture", "capture.id = save.captureId")
            .select("save.captureId", "captureId")
            .addSelect(
                "DATE_FORMAT(save.createdAt, '%Y-%m-%d %H:%i:%s.%f')",
                "savedAtCursor",
            )
            .where("save.profileUserId = :viewerUserId", { viewerUserId })
            // Self-saves are legacy rows; `unsave` still cleans them up.
            .andWhere("capture.profileUserId <> :viewerUserId")
            .andWhere("capture.processingStatus = :captureReady", {
                captureReady: CaptureProcessingStatus.READY,
            })
            // Public, or followers-only when the viewer follows the author. Private never shows.
            .andWhere(
                "(capture.visibility = :publicVisibility OR (capture.visibility = :followersVisibility AND EXISTS (SELECT 1 FROM user_follow follow WHERE follow.followerUserId = :viewerUserId AND follow.followedUserId = capture.profileUserId)))",
                {
                    publicVisibility: CaptureVisibility.PUBLIC,
                    followersVisibility: CaptureVisibility.FOLLOWERS,
                },
            )
            .orderBy("save.createdAt", "DESC")
            .addOrderBy("save.captureId", "DESC")
            .limit(limit + 1);

        if (startCursor) {
            pageQb.andWhere(
                "save.createdAt <= :cursorSavedAt AND (save.createdAt < :cursorSavedAt OR save.captureId < :cursorCaptureId)",
                {
                    cursorSavedAt: startCursor.createdAt,
                    cursorCaptureId: startCursor.captureId,
                },
            );
        }

        const rows = await pageQb.getRawMany<SavedCaptureScanRow>();
        const hasNextPage = rows.length > limit;
        const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
        if (pageRows.length === 0) {
            return { data: [], nextCursor: null, hasNextPage: false };
        }

        // One capture read plus hydration, then restore the save order from the keyset rows.
        const captureIds = pageRows.map((row) => row.captureId);
        const captures = await this.captureRepository.find({
            where: { id: In(captureIds) },
        });
        const captureById = new Map(
            captures.map((capture) => [capture.id, capture]),
        );
        const orderedCaptures = captureIds
            .map((captureId) => captureById.get(captureId))
            .filter((capture): capture is Capture => Boolean(capture));
        const lastRow = pageRows[pageRows.length - 1];

        return {
            data: await this.hydrateCaptures(orderedCaptures, viewerUserId),
            nextCursor:
                hasNextPage && lastRow.savedAtCursor
                    ? encodeSavedCaptureCursor({
                          createdAt: lastRow.savedAtCursor,
                          captureId: lastRow.captureId,
                      })
                    : null,
            hasNextPage,
        };
    }

    /**
     * Single capture read, hiding private/followers-only shots from viewers without access.
     */
    async findOneById(
        id: string,
        viewerUserId?: string,
    ): Promise<CaptureResponseDto> {
        const capture = await this.findVisibleCaptureOrFail(id, viewerUserId);
        const [hydrated] = await this.hydrateCaptures([capture], viewerUserId);
        return hydrated;
    }

    /**
     * Capture for a report: the reporter's view when a viewer is given, otherwise only
     * existence. Null instead of 404 so the report service picks its own response.
     */
    async findCaptureForReport(
        id: string,
        viewerUserId?: string,
    ): Promise<Capture | null> {
        if (!viewerUserId) {
            return this.captureRepository.findOne({ where: { id } });
        }
        return this.findVisibleCapture(id, viewerUserId);
    }

    /**
     * Capture comment for a report with its capture (for `gameId`, `rootId` and the
     * snapshot): the thread's visibility rules when a viewer is given, else existence only.
     */
    async findCaptureCommentForReport(
        commentId: string,
        viewerUserId?: string,
    ): Promise<{ comment: CaptureComment; capture: Capture } | null> {
        const comment = await this.commentRepository.findOne({
            where: { id: commentId },
        });
        if (!comment) return null;
        const capture = await this.captureRepository.findOne({
            where: { id: comment.captureId },
        });
        if (!capture) return null;
        if (!viewerUserId) return { comment, capture };
        if (capture.processingStatus !== CaptureProcessingStatus.READY) {
            return null;
        }
        return (await this.canViewCapture(capture, viewerUserId))
            ? { comment, capture }
            : null;
    }

    /**
     * Capture ids the viewer may see. Batched for the translation read endpoint: one capture
     * read plus one follow read for up to 50 ids.
     */
    async filterVisibleCaptureIds(
        viewerUserId: string | undefined,
        captureIds: string[],
    ): Promise<string[]> {
        if (captureIds.length === 0) return [];

        const captures = await this.captureRepository.find({
            select: { id: true, profileUserId: true, visibility: true },
            where: {
                id: In(captureIds),
                processingStatus: CaptureProcessingStatus.READY,
            },
        });
        const followedUserIds = await this.followedOwnerIds(
            viewerUserId,
            captures,
        );

        return captures
            .filter((capture) =>
                isCaptureVisibleToViewer(
                    capture,
                    viewerUserId,
                    followedUserIds.has(capture.profileUserId),
                ),
            )
            .map((capture) => capture.id);
    }

    /**
     * Comment ids whose capture the viewer may see. The comment read joins its capture, so this
     * stays one comment read plus one follow read for up to 50 ids.
     */
    async filterVisibleCommentIds(
        viewerUserId: string | undefined,
        commentIds: string[],
    ): Promise<string[]> {
        if (commentIds.length === 0) return [];

        const rows: CaptureCommentVisibilityRow[] = await this.commentRepository
            .createQueryBuilder("comment")
            .innerJoin(Capture, "capture", "capture.id = comment.captureId")
            .select("comment.id", "id")
            .addSelect("capture.profileUserId", "profileUserId")
            .addSelect("capture.visibility", "visibility")
            .where("comment.id IN (:...commentIds)", { commentIds })
            .andWhere("capture.processingStatus = :captureReady", {
                captureReady: CaptureProcessingStatus.READY,
            })
            .getRawMany();
        const followedUserIds = await this.followedOwnerIds(viewerUserId, rows);

        return rows
            .filter((row) =>
                isCaptureVisibleToViewer(
                    row,
                    viewerUserId,
                    followedUserIds.has(row.profileUserId),
                ),
            )
            .map((row) => row.id);
    }

    /** One follow read for every followers-only owner in the batch. */
    private async followedOwnerIds(
        viewerUserId: string | undefined,
        sources: Pick<Capture, "profileUserId" | "visibility">[],
    ): Promise<Set<string>> {
        const ownerIds = [
            ...new Set(
                sources
                    .filter(
                        (source) =>
                            source.visibility === CaptureVisibility.FOLLOWERS &&
                            source.profileUserId !== viewerUserId,
                    )
                    .map((source) => source.profileUserId),
            ),
        ];
        if (!viewerUserId || ownerIds.length === 0) return new Set();

        const follows = await this.followRepository.find({
            select: { followedUserId: true },
            where: {
                followerUserId: viewerUserId,
                followedUserId: In(ownerIds),
            },
        });
        return new Set(follows.map((follow) => follow.followedUserId));
    }

    /**
     * Owner-only metadata update; image bytes never change here.
     */
    async update(
        userId: string,
        id: string,
        dto: UpdateCaptureDto,
    ): Promise<CaptureResponseDto> {
        const capture = await this.findOwnedCaptureOrFail(userId, id);
        if (capture.processingStatus !== CaptureProcessingStatus.READY) {
            throw new NotFoundException("Capture not found.");
        }

        // Writes only the edited columns: saving the loaded entity would also write back a stale
        // `inLivePost` or `visibility` that a concurrent post create or delete has just changed.
        const changes: QueryDeepPartialEntity<Capture> = {};
        if (dto.gameId !== undefined) {
            changes.gameId = dto.gameId == null ? null : Number(dto.gameId);
        }
        if (dto.caption !== undefined) {
            changes.caption = dto.caption?.trim() || null;
        }
        if (dto.moments !== undefined) {
            changes.moments = dto.moments;
        }
        if (dto.isSpoiler !== undefined) {
            changes.isSpoiler = dto.isSpoiler;
        }
        if (dto.spoilerThresholdMinutes !== undefined) {
            changes.spoilerThresholdMinutes =
                dto.spoilerThresholdMinutes ?? null;
        }
        if (dto.visibility !== undefined) {
            // An edit form resends the current value; only a real change is the owner's choice.
            // MySQL assigns left to right, so this must come before `visibility`.
            changes.visibilityOutsidePost = () =>
                `IF(visibility = '${dto.visibility}', visibilityOutsidePost, NULL)`;
            changes.visibility = dto.visibility;
        }
        if (dto.crop !== undefined) {
            changes.crop = dto.crop ?? null;
        }
        if (dto.platformLabel !== undefined) {
            changes.platformLabel = dto.platformLabel?.trim() || null;
        }

        const previousCaption = capture.caption;
        let saved = capture;
        if (Object.keys(changes).length > 0) {
            await this.captureRepository.update(
                { id: capture.id, profileUserId: userId },
                changes,
            );
            saved = await this.findOwnedCaptureOrFail(userId, id);
        }
        if (
            dto.caption !== undefined &&
            saved.caption &&
            saved.caption !== previousCaption
        ) {
            void this.contentTranslationQueue.enqueue(
                ContentTranslationSourceType.CAPTURE_CAPTION,
                saved.id,
            );
        }
        const [hydrated] = await this.hydrateCaptures([saved], userId);
        return hydrated;
    }

    /**
     * Deletes the row (cascading social rows) after best-effort storage and showcase cleanup.
     */
    async remove(userId: string, id: string): Promise<void> {
        const cleanup = await this.dataSource.transaction((manager) =>
            this.removeCaptureRow(manager, userId, id),
        );
        await cleanup();
    }

    /**
     * Deletes the row on the caller's manager and returns the cleanup to run after its commit.
     * Shared by owner deletion and report handling; the cleanup never throws.
     */
    async removeCaptureRow(
        manager: EntityManager,
        userId: string,
        id: string,
    ): Promise<() => Promise<void>> {
        // Also removes `processing`/`failed` rows: deleting is how a client cancels a job.
        // The row lock makes the worker's conditional ready update either win outright or
        // lose to this delete, so its rendition cleanup and ours cannot both be skipped.
        const repository = manager.getRepository(Capture);
        const capture = await repository.findOne({
            where: { id },
            lock: { mode: "pessimistic_write" },
        });
        if (!capture) {
            throw new NotFoundException("Capture not found.");
        }
        if (capture.profileUserId !== userId) {
            throw new ForbiddenException("You do not own this capture.");
        }
        await this.notificationsLifecycleService?.invalidateContent(
            "capture",
            capture.id,
            manager,
        );
        await repository.delete({ id: capture.id });
        return () => this.cleanupRemovedCapture(userId, capture);
    }

    /** Storage and showcase cleanup after the delete committed; a failure is logged, not thrown. */
    private async cleanupRemovedCapture(
        userId: string,
        capture: Capture,
    ): Promise<void> {
        await Promise.all([
            this.deleteStorageObject(capture.storageKey),
            this.deleteStorageObject(capture.previewStorageKey),
            this.deleteStorageObject(capture.stagingStorageKey),
            this.removeCaptureFromShowcase(userId, [capture.id]).catch(
                (error) =>
                    this.logger.error(
                        `Could not remove capture ${capture.id} from the showcase: ${error}`,
                    ),
            ),
        ]);
    }

    /**
     * Applies one action to several owned captures at once (album, showcase, spoiler,
     * visibility or delete).
     */
    async bulkAction(
        userId: string,
        dto: BulkCaptureActionDto,
    ): Promise<BulkCaptureActionResponseDto> {
        const captures = await this.captureRepository.find({
            where: {
                id: In(dto.captureIds ?? []),
                profileUserId: userId,
                processingStatus: CaptureProcessingStatus.READY,
            },
        });
        if (captures.length === 0) return { affectedCount: 0 };

        const captureIds = captures.map((capture) => capture.id);

        switch (dto.action) {
            case CaptureBulkAction.ADD_TO_ALBUM: {
                if (!dto.albumId) {
                    throw new BadRequestException(
                        "albumId is required to add captures to an album.",
                    );
                }
                const album = await this.albumRepository.findOne({
                    where: { id: dto.albumId },
                });
                if (!album || album.profileUserId !== userId) {
                    throw new NotFoundException("Album not found.");
                }

                const [existingItems, lastItem] = await Promise.all([
                    this.albumItemRepository.find({
                        select: { captureId: true },
                        where: {
                            albumId: album.id,
                            captureId: In(captureIds),
                        },
                    }),
                    this.albumItemRepository.findOne({
                        select: { position: true },
                        where: { albumId: album.id },
                        order: { position: "DESC" },
                    }),
                ]);
                const existingCaptureIds = new Set(
                    existingItems.map((item) => item.captureId),
                );
                let position = (lastItem?.position ?? -1) + 1;

                const newItems = captures
                    .filter((capture) => !existingCaptureIds.has(capture.id))
                    .map((capture) =>
                        this.albumItemRepository.create({
                            albumId: album.id,
                            captureId: capture.id,
                            position: position++,
                            chapterTitle: null,
                            narrativeText: null,
                        }),
                    );

                if (newItems.length > 0) {
                    await this.albumItemRepository.save(newItems);
                }
                return { affectedCount: newItems.length };
            }
            case CaptureBulkAction.PIN_TO_SHOWCASE: {
                return {
                    affectedCount: await this.appendShowcaseSlots(
                        userId,
                        captures,
                    ),
                };
            }
            case CaptureBulkAction.MARK_SPOILER: {
                const result = await this.captureRepository.update(
                    { id: In(captureIds), profileUserId: userId },
                    { isSpoiler: dto.isSpoiler ?? true },
                );
                return { affectedCount: result?.affected ?? captures.length };
            }
            case CaptureBulkAction.SET_VISIBILITY: {
                if (!dto.visibility) {
                    throw new BadRequestException(
                        "visibility is required to change capture visibility.",
                    );
                }
                const result = await this.captureRepository.update(
                    { id: In(captureIds), profileUserId: userId },
                    { visibility: dto.visibility, visibilityOutsidePost: null },
                );
                return { affectedCount: result?.affected ?? captures.length };
            }
            case CaptureBulkAction.DELETE: {
                await Promise.all([
                    ...captures.flatMap((capture) => [
                        this.deleteStorageObject(capture.storageKey),
                        this.deleteStorageObject(capture.previewStorageKey),
                    ]),
                    this.removeCaptureFromShowcase(userId, captureIds),
                ]);
                await this.captureRepository.delete({
                    id: In(captureIds),
                    profileUserId: userId,
                });
                await Promise.all(
                    captures.map((capture) =>
                        this.notificationsLifecycleService?.invalidateContent(
                            "capture",
                            capture.id,
                        ),
                    ),
                );
                return { affectedCount: captures.length };
            }
            default:
                throw new BadRequestException("Unsupported bulk action.");
        }
    }

    /**
     * Idempotent like; the denormalized counter is recomputed from the join table.
     */
    async like(
        userId: string,
        captureId: string,
    ): Promise<CaptureLikeResponseDto> {
        return this.dataSource.transaction(async (manager) => {
            const capture = await this.findVisibleCaptureOrFail(
                captureId,
                userId,
                { manager, lock: true },
            );
            const likeRepository = manager.getRepository(CaptureLike);
            const existing = await likeRepository.findOne({
                where: { captureId, profileUserId: userId },
            });
            if (!existing) {
                await likeRepository.insert({
                    captureId,
                    profileUserId: userId,
                });
                if (capture.profileUserId !== userId) {
                    await appendNotificationIntent(manager, {
                        eventType: "content.liked",
                        eventVersion: 1,
                        occurredAt: new Date(),
                        recipientUserId: capture.profileUserId,
                        actorUserId: userId,
                        payload: {
                            subjectType: "capture",
                            subjectId: captureId,
                            rootType: "capture",
                            rootId: captureId,
                        },
                    });
                }
            }
            const likesCount = await likeRepository.count({
                where: { captureId },
            });
            await manager
                .getRepository(Capture)
                .update({ id: captureId }, { likesCount });
            return { likesCount, isLikedByViewer: true };
        });
    }

    async unlike(
        userId: string,
        captureId: string,
    ): Promise<CaptureLikeResponseDto> {
        await this.findVisibleCaptureOrFail(captureId, userId);
        await this.likeRepository.delete({ captureId, profileUserId: userId });
        const likesCount = await this.likeRepository.count({
            where: { captureId },
        });
        await this.captureRepository.update({ id: captureId }, { likesCount });
        return { likesCount, isLikedByViewer: false };
    }

    /**
     * Idempotent save/bookmark; the counter is recomputed from the join table.
     * Saving your own capture is meaningless (the showcase and albums cover that).
     */
    async save(
        userId: string,
        captureId: string,
    ): Promise<CaptureSaveResponseDto> {
        const capture = await this.findVisibleCaptureOrFail(captureId, userId);
        if (capture.profileUserId === userId) {
            throw new BadRequestException("You cannot save your own capture.");
        }

        await this.saveRepository.upsert({ captureId, profileUserId: userId }, [
            "captureId",
            "profileUserId",
        ]);
        const savesCount = await this.saveRepository.count({
            where: { captureId },
        });
        await this.captureRepository.update({ id: captureId }, { savesCount });
        return { isSavedByViewer: true };
    }

    async unsave(
        userId: string,
        captureId: string,
    ): Promise<CaptureSaveResponseDto> {
        await this.findVisibleCaptureOrFail(captureId, userId);
        await this.saveRepository.delete({ captureId, profileUserId: userId });
        const savesCount = await this.saveRepository.count({
            where: { captureId },
        });
        await this.captureRepository.update({ id: captureId }, { savesCount });
        return { isSavedByViewer: false };
    }

    /**
     * Comment thread for a capture the viewer may see, oldest first.
     */
    async listComments(
        captureId: string,
        offset = 0,
        limit = CAPTURE_DEFAULT_PAGE_LIMIT,
        viewerUserId?: string,
    ): Promise<PaginatedCaptureCommentsResponseDto> {
        await this.findVisibleCaptureOrFail(captureId, viewerUserId);

        const pageSize = clampLimit(limit, CAPTURE_DEFAULT_PAGE_LIMIT);
        const pageOffset = clampOffset(offset);
        const [comments, total] = await Promise.all([
            this.commentRepository.find({
                where: { captureId },
                order: { createdAt: "ASC", id: "ASC" },
                skip: pageOffset,
                take: pageSize,
            }),
            this.commentRepository.count({ where: { captureId } }),
        ]);
        const authors = await this.buildAuthorSummaries(
            comments.map((comment) => comment.profileUserId),
        );

        return {
            data: comments.map((comment) => ({
                id: comment.id,
                captureId: comment.captureId,
                profileUserId: comment.profileUserId,
                content: comment.content,
                createdAt: comment.createdAt,
                updatedAt: comment.updatedAt,
                author: authors.get(comment.profileUserId) ?? null,
            })),
            total,
            hasNextPage: pageOffset + comments.length < total,
        };
    }

    /**
     * Adds a comment and keeps the capture's counter in sync.
     */
    async addComment(
        userId: string,
        captureId: string,
        dto: CreateCaptureCommentDto,
    ): Promise<CaptureCommentResponseDto> {
        const saved = await this.dataSource.transaction(async (manager) => {
            const capture = await this.findVisibleCaptureOrFail(
                captureId,
                userId,
                { manager, lock: true },
            );
            const commentRepository = manager.getRepository(CaptureComment);
            const answered = dto.replyToId
                ? await commentRepository.findOneBy({
                      id: dto.replyToId,
                      captureId,
                  })
                : null;
            if (dto.replyToId && !answered) {
                throw new BadRequestException(
                    "Replied comment is not part of this capture.",
                );
            }
            const inserted = await commentRepository.save(
                commentRepository.create({
                    captureId,
                    profileUserId: userId,
                    content: dto.content,
                }),
            );
            if (answered && answered.profileUserId !== userId) {
                await appendNotificationIntent(manager, {
                    eventType: "comment.replied",
                    eventVersion: 1,
                    occurredAt: inserted.createdAt ?? new Date(),
                    recipientUserId: answered.profileUserId,
                    actorUserId: userId,
                    payload: {
                        commentId: inserted.id,
                        parentCommentId: answered.id,
                        rootType: "capture",
                        rootId: captureId,
                    },
                });
            }
            if (
                capture.profileUserId !== userId &&
                capture.profileUserId !== answered?.profileUserId
            ) {
                await appendNotificationIntent(manager, {
                    eventType: "comment.created",
                    eventVersion: 1,
                    occurredAt: inserted.createdAt ?? new Date(),
                    recipientUserId: capture.profileUserId,
                    actorUserId: userId,
                    payload: {
                        commentId: inserted.id,
                        rootType: "capture",
                        rootId: captureId,
                    },
                });
            }
            const commentsCount = await commentRepository.count({
                where: { captureId },
            });
            await manager
                .getRepository(Capture)
                .update({ id: captureId }, { commentsCount });
            return inserted;
        });
        void this.contentTranslationQueue.enqueue(
            ContentTranslationSourceType.CAPTURE_COMMENT,
            saved.id,
        );
        const authors = await this.buildAuthorSummaries([userId]);

        return {
            id: saved.id,
            captureId: saved.captureId,
            profileUserId: saved.profileUserId,
            content: saved.content,
            createdAt: saved.createdAt,
            updatedAt: saved.updatedAt,
            author: authors.get(saved.profileUserId) ?? null,
        };
    }

    /**
     * Removes a comment when the caller wrote it or owns the capture; runs on `manager` when given.
     */
    async deleteComment(
        userId: string,
        captureId: string,
        commentId: string,
        manager?: EntityManager,
    ): Promise<CaptureCommentRemovedResponseDto> {
        const exec = async (
            commentManager: EntityManager,
        ): Promise<CaptureCommentRemovedResponseDto> => {
            const capture = await this.findVisibleCaptureOrFail(
                captureId,
                userId,
            );
            const comment = await commentManager
                .getRepository(CaptureComment)
                .findOne({
                    where: { id: commentId, captureId },
                });
            if (!comment) {
                throw new NotFoundException("Comment not found.");
            }
            if (
                comment.profileUserId !== userId &&
                capture.profileUserId !== userId
            ) {
                throw new ForbiddenException("You cannot delete this comment.");
            }

            const commentsCount = await this.deleteCommentAndSyncCount(
                commentManager,
                comment,
            );
            return { commentsCount };
        };
        if (manager) return exec(manager);
        return this.dataSource.transaction(exec);
    }

    /**
     * Removes a reported comment on the caller's manager, without the viewer checks of the
     * owner flow, and recomputes the capture's counter in the same transaction.
     */
    async removeCommentOnManager(
        manager: EntityManager,
        commentId: string,
    ): Promise<void> {
        const comment = await manager.getRepository(CaptureComment).findOne({
            where: { id: commentId },
            lock: { mode: "pessimistic_write" },
        });
        if (!comment) {
            throw new NotFoundException("Comment not found.");
        }
        await this.deleteCommentAndSyncCount(manager, comment);
    }

    /** Deletes one comment and recomputes its capture's counter on the given manager. */
    private async deleteCommentAndSyncCount(
        manager: EntityManager,
        comment: CaptureComment,
    ): Promise<number> {
        const commentRepository = manager.getRepository(CaptureComment);
        await commentRepository.delete({ id: comment.id });
        await this.notificationsLifecycleService?.invalidateComment(
            comment.id,
            manager,
        );
        const commentsCount = await commentRepository.count({
            where: { captureId: comment.captureId },
        });
        await manager
            .getRepository(Capture)
            .update({ id: comment.captureId }, { commentsCount });
        return commentsCount;
    }

    /**
     * One viewer's spoiler flag; idempotent per user and reflected by the community counter.
     */
    async flagSpoiler(
        userId: string,
        captureId: string,
    ): Promise<CaptureSpoilerFlagResponseDto> {
        await this.findVisibleCaptureOrFail(captureId, userId);
        await this.spoilerVoteRepository.upsert(
            { captureId, profileUserId: userId },
            ["captureId", "profileUserId"],
        );
        const communitySpoilerFlags = await this.spoilerVoteRepository.count({
            where: { captureId },
        });
        await this.captureRepository.update(
            { id: captureId },
            { communitySpoilerFlags },
        );
        return { communitySpoilerFlags, hasViewerFlaggedSpoiler: true };
    }

    /**
     * Lists the user's public Steam screenshots so the client can import them through the
     * upload endpoint; local files are still picked from the Steam screenshots folder.
     */
    async getSteamImportPreview(
        userId: string,
        query: SteamImportPreviewQueryDto,
    ): Promise<SteamImportPreviewResponseDto> {
        const page = query.page ?? 1;
        const connection = await this.connectionRepository.findOne({
            where: {
                profileUserId: userId,
                type: EConnectionType.STEAM,
            },
        });

        if (!connection) {
            return {
                connected: false,
                steamUsername: null,
                page,
                totalCount: 0,
                hasNextPage: false,
                items: [],
                message:
                    "Connect your Steam account in Preferences > Connections to import public screenshots.",
            };
        }

        let preview: SteamPublishedFilesResponse;
        try {
            preview = await this.steamSyncService.getPublicScreenshots(
                connection.sourceUserId,
                page,
                CAPTURE_STEAM_IMPORT_PAGE_SIZE,
            );
        } catch (error) {
            this.logger.warn(
                `Steam screenshot preview failed for ${userId}: ${error}`,
            );
            throw new ServiceUnavailableException(
                "Steam screenshots are unavailable right now. Try again later.",
            );
        }

        const usable = preview.items.filter(
            (item) =>
                item.visibility === 0 &&
                isSteamScreenshotUrl(item.file_url) &&
                Number.isFinite(item.consumer_appid) &&
                Number.isFinite(item.time_created),
        );
        const gamesByAppId = await this.resolveGamesBySteamAppIds([
            ...new Set(usable.map((item) => item.consumer_appid)),
        ]);
        const gameIds = [
            ...new Set(
                usable
                    .map((item) => gamesByAppId.get(item.consumer_appid)?.id)
                    .filter((gameId): gameId is number => gameId != null),
            ),
        ];
        const playtimeByGame =
            gameIds.length > 0
                ? await this.loadViewerPlaytimeMinutes(userId, gameIds)
                : new Map<number, number>();
        const publishedFileIds = usable.map((item) => item.publishedfileid);
        const importedFileIds = new Set(
            publishedFileIds.length === 0
                ? []
                : (
                      await this.captureRepository.find({
                          select: { externalId: true },
                          where: {
                              profileUserId: userId,
                              source: CaptureSource.STEAM_PUBLIC,
                              externalId: In(publishedFileIds),
                          },
                      })
                  ).map((capture) => capture.externalId),
        );

        const items: SteamImportItemDto[] = usable.map((item) => {
            const capturedAt = new Date(item.time_created * 1000);
            const game = gamesByAppId.get(item.consumer_appid) ?? null;
            const caption = item.title
                ?.trim()
                .slice(0, CAPTURE_MAX_CAPTION_LENGTH);
            return {
                filename: steamScreenshotFilename(
                    item.consumer_appid,
                    capturedAt,
                ),
                publishedFileId: item.publishedfileid,
                steamAppId: item.consumer_appid,
                imageUrl: item.file_url,
                thumbnailUrl: isSteamScreenshotUrl(item.preview_url)
                    ? item.preview_url
                    : null,
                width: positiveNumberOrNull(item.image_width),
                height: positiveNumberOrNull(item.image_height),
                sizeBytes: positiveNumberOrNull(item.file_size),
                caption: caption || null,
                isSpoiler: item.spoiler_tag === true,
                alreadyImported: importedFileIds.has(item.publishedfileid),
                gameId: game?.id ?? null,
                gameName: game?.name ?? null,
                gameCoverUrl: game?.coverUrl ?? null,
                capturedAt,
                playtimeMinutes:
                    game != null ? (playtimeByGame.get(game.id) ?? null) : null,
                achievementName: null,
            };
        });

        return {
            connected: true,
            steamUsername: connection.sourceUsername ?? connection.sourceUserId,
            page,
            totalCount: preview.total,
            hasNextPage: page * CAPTURE_STEAM_IMPORT_PAGE_SIZE < preview.total,
            items,
            message:
                items.length === 0
                    ? "Steam returned no public screenshots for this page. Only screenshots uploaded and set to Public on your Steam profile appear here; you can still pick local files from the Steam screenshots folder (userdata/<id>/760/remote)."
                    : null,
        };
    }

    /**
     * Free accounts may upload at most `CAPTURE_FREE_DAILY_UPLOAD_LIMIT` captures in any
     * rolling 24 hours. Serve by `IDX_capture_profile_created`; failed rows never count.
     */
    private async assertFreeDailyUploadLimit(
        userId: string,
        manager?: EntityManager,
    ): Promise<void> {
        const since = new Date(Date.now() - CAPTURE_DAILY_UPLOAD_WINDOW_MS);
        const repository =
            manager?.getRepository(Capture) ?? this.captureRepository;
        const uploadedInWindow = await repository.count({
            where: {
                profileUserId: userId,
                createdAt: MoreThanOrEqual(since),
                processingStatus: Not(CaptureProcessingStatus.FAILED),
            },
        });
        if (uploadedInWindow < CAPTURE_FREE_DAILY_UPLOAD_LIMIT) return;

        throw new HttpException(
            {
                statusCode: HttpStatus.TOO_MANY_REQUESTS,
                code: "CAPTURE_DAILY_LIMIT_REACHED",
                message: "Daily capture upload limit reached.",
                dailyLimit: CAPTURE_FREE_DAILY_UPLOAD_LIMIT,
                uploadedInWindow,
            },
            HttpStatus.TOO_MANY_REQUESTS,
        );
    }

    /** 409 for an import of a provider item this profile already stores. */
    private alreadyImportedException(): HttpException {
        return new HttpException(
            {
                statusCode: HttpStatus.CONFLICT,
                code: "CAPTURE_ALREADY_IMPORTED",
                message: "This capture was already imported.",
            },
            HttpStatus.CONFLICT,
        );
    }

    /** Header-only probe; a file sharp cannot read is a client error, not a retryable one. */
    private async probeCaptureOrFail(buffer: Buffer) {
        try {
            return await this.capturesImageService.probeUpload(buffer);
        } catch (error) {
            if (error instanceof BadRequestException) {
                throw this.invalidImageException();
            }
            throw error;
        }
    }

    private invalidImageException(): HttpException {
        return new HttpException(
            {
                statusCode: HttpStatus.BAD_REQUEST,
                code: "CAPTURE_INVALID_IMAGE",
                message: "The capture image could not be read.",
            },
            HttpStatus.BAD_REQUEST,
        );
    }

    private assertQuotaFits(
        quota: CaptureQuotaResponseDto,
        fileSize: number,
    ): void {
        if (quota.usedBytes + fileSize <= quota.limitBytes) return;

        throw new HttpException(
            {
                statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
                code: "CAPTURE_QUOTA_EXCEEDED",
                message: "Capture storage quota exceeded.",
                usedBytes: quota.usedBytes,
                limitBytes: quota.limitBytes,
                totalCaptures: quota.totalCaptures,
                isSupporter: quota.isSupporter,
            },
            HttpStatus.PAYLOAD_TOO_LARGE,
        );
    }

    private async assertProcessingBacklog(
        userId: string,
        manager?: EntityManager,
    ): Promise<void> {
        const repository =
            manager?.getRepository(Capture) ?? this.captureRepository;
        const processingCount = await repository.count({
            where: {
                profileUserId: userId,
                processingStatus: CaptureProcessingStatus.PROCESSING,
            },
        });
        if (processingCount < CAPTURE_MAX_PROCESSING_PER_USER) return;

        throw new HttpException(
            {
                statusCode: HttpStatus.TOO_MANY_REQUESTS,
                code: "CAPTURE_PROCESSING_BACKLOG",
                message: "Too many captures are still processing.",
                processingCount,
                maxProcessing: CAPTURE_MAX_PROCESSING_PER_USER,
                retryAfterSeconds: 5,
            },
            HttpStatus.TOO_MANY_REQUESTS,
        );
    }

    /**
     * Serializes one user's quota checks and insert on a MySQL named lock, so three parallel
     * uploads cannot all squeeze under the same remaining bytes.
     */
    private async withUserUploadLock<T>(
        userId: string,
        task: (manager: EntityManager) => Promise<T>,
    ): Promise<T> {
        const lockName = `capture-upload:${userId}`;
        const runner = this.dataSource.createQueryRunner();
        let lockAcquired = false;
        try {
            await runner.connect();
            const [lock] = await runner.query(
                "SELECT GET_LOCK(?, ?) AS acquired",
                [lockName, CAPTURE_UPLOAD_LOCK_TIMEOUT_SECONDS],
            );
            if (Number(lock?.acquired) !== 1) {
                throw new ServiceUnavailableException(
                    "Capture upload is busy. Try again.",
                );
            }
            lockAcquired = true;
            // Every query in the task must use this manager so it reuses the pinned connection.
            return await task(runner.manager);
        } finally {
            let releaseFailed = false;
            try {
                if (lockAcquired) {
                    await runner.query("SELECT RELEASE_LOCK(?)", [lockName]);
                }
            } catch (error) {
                releaseFailed = true;
                this.logger.error(
                    `Could not release capture upload lock for ${userId}: ${error}`,
                );
            } finally {
                if (releaseFailed) {
                    // The connection may still hold the named lock; destroy it instead of
                    // returning it to the pool where the next upload would block on it.
                    (
                        runner as unknown as {
                            databaseConnection?: { destroy?: () => void };
                        }
                    ).databaseConnection?.destroy?.();
                }
                try {
                    await runner.release();
                } catch (error) {
                    this.logger.error(
                        `Could not release the capture upload connection: ${error}`,
                    );
                }
            }
        }
    }

    private async insertProcessingCapture(
        params: {
            userId: string;
            file: Express.Multer.File;
            body: UploadCaptureBodyDto;
            normalizedMime: string;
            fileSize: number;
            parsed: ParsedCaptureFilename;
            probe: Awaited<ReturnType<CapturesImageService["probeUpload"]>>;
            stagingStorageKey: string;
        },
        manager?: EntityManager,
    ): Promise<Capture> {
        const { userId, file, body, normalizedMime, fileSize, parsed } = params;
        const repository =
            manager?.getRepository(Capture) ?? this.captureRepository;
        try {
            return await repository.save(
                repository.create({
                    profileUserId: userId,
                    gameId: body.gameId ?? null,
                    platformId: null,
                    platformLabel: body.platformLabel ?? parsed.platformLabel,
                    storageKey: null,
                    stagingStorageKey: params.stagingStorageKey,
                    previewStorageKey: null,
                    originalFilename: normalizeCaptureOriginalFilename(
                        file.originalname,
                    ),
                    originalFormat: params.probe.originalFormat,
                    mimeType: normalizedMime,
                    sizeBytes: fileSize,
                    width: params.probe.width,
                    height: params.probe.height,
                    capturedAt: body.capturedAt
                        ? new Date(body.capturedAt)
                        : (parsed.capturedAt ?? null),
                    playtimeMinutesAtCapture: null,
                    playtimeSource: null,
                    achievementName: null,
                    achievementUnlockedOffsetMinutes: null,
                    caption: body.caption?.trim() || null,
                    moments: body.moments ?? [],
                    crop: body.crop ?? null,
                    palette: [],
                    isSpoiler: body.isSpoiler ?? false,
                    spoilerThresholdMinutes:
                        body.spoilerThresholdMinutes ?? null,
                    communitySpoilerFlags: 0,
                    visibility: body.forPost
                        ? CaptureVisibility.PRIVATE
                        : (body.visibility ?? CaptureVisibility.PUBLIC),
                    visibilityOutsidePost: body.forPost
                        ? CaptureVisibility.PRIVATE
                        : null,
                    source: body.source ?? CaptureSource.UPLOAD,
                    externalId: body.externalId ?? null,
                    detectionNote: null,
                    likesCount: 0,
                    commentsCount: 0,
                    savesCount: 0,
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                    processingError: null,
                    pinToShowcase: Boolean(body.pinToShowcase),
                }),
            );
        } catch (error) {
            if (
                error instanceof QueryFailedError &&
                (error.driverError as { code?: string } | undefined)?.code ===
                    "ER_DUP_ENTRY"
            ) {
                throw this.alreadyImportedException();
            }
            throw error;
        }
    }

    private async markProcessingFailed(
        capture: Pick<Capture, "id"> & { stagingStorageKey?: string | null },
        processingError: CaptureProcessingError,
    ): Promise<void> {
        try {
            const result = await this.captureRepository.update(
                {
                    id: capture.id,
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                },
                {
                    processingStatus: CaptureProcessingStatus.FAILED,
                    processingError,
                    sizeBytes: 0,
                },
            );
            if (
                result.affected &&
                capture.stagingStorageKey &&
                (await this.deleteStorageObject(capture.stagingStorageKey))
            ) {
                // Keep the key if S3 failed, so the delete path and the purge can retry it.
                await this.captureRepository.update(
                    {
                        id: capture.id,
                        stagingStorageKey: capture.stagingStorageKey,
                    },
                    { stagingStorageKey: null },
                );
            }
        } catch (error) {
            this.logger.error(`Could not fail capture ${capture.id}: ${error}`);
        }
    }

    private toProcessingItem(capture: Capture): CaptureProcessingItemDto {
        return {
            id: capture.id,
            originalFilename: capture.originalFilename,
            gameId: capture.gameId == null ? null : Number(capture.gameId),
            processingStatus: capture.processingStatus as
                | "processing"
                | "failed",
            processingError: capture.processingError,
            createdAt: capture.createdAt,
        };
    }

    /** Computes blur state for one capture from the viewer's identity and playtime. */
    private shouldBlurForViewer(
        capture: Capture,
        viewerUserId: string | undefined,
        viewerPlaytimeMinutes: number | null,
    ): boolean {
        if (viewerUserId && viewerUserId === capture.profileUserId)
            return false;

        const effectiveSpoiler =
            capture.isSpoiler ||
            (capture.communitySpoilerFlags ?? 0) >=
                CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD;
        if (!effectiveSpoiler) return false;

        const threshold = capture.spoilerThresholdMinutes;
        if (
            threshold != null &&
            viewerPlaytimeMinutes != null &&
            viewerPlaytimeMinutes >= threshold
        ) {
            return false;
        }
        return true;
    }

    /** Total playtime the viewer has in each game, in rounded minutes. */
    private async loadViewerPlaytimeMinutes(
        viewerUserId: string,
        gameIds: number[],
    ): Promise<Map<number, number>> {
        const rows = await this.playtimeRepository.find({
            select: {
                gameId: true,
                totalPlaytimeSeconds: true,
                source: true,
                platformId: true,
            },
            where: {
                profileUserId: viewerUserId,
                gameId: In(gameIds),
            },
        });

        const secondsByGame = new Map<number, number>();
        for (const row of countedPlaytimes(rows)) {
            const gameId = Number(row.gameId);
            secondsByGame.set(
                gameId,
                (secondsByGame.get(gameId) ?? 0) +
                    Number(row.totalPlaytimeSeconds ?? 0),
            );
        }

        const minutesByGame = new Map<number, number>();
        for (const [gameId, seconds] of secondsByGame) {
            if (seconds > 0) {
                minutesByGame.set(gameId, Math.round(seconds / 60));
            }
        }
        return minutesByGame;
    }

    /** Playtime and its source for the capture owner's own upload. */
    private async resolvePlaytime(
        userId: string,
        gameId: number,
    ): Promise<{ minutes: number | null; source: string | null }> {
        const rows = countedPlaytimes(
            await this.playtimeRepository.find({
                select: {
                    totalPlaytimeSeconds: true,
                    source: true,
                    platformId: true,
                },
                where: { profileUserId: userId, gameId },
            }),
        );
        if (rows.length === 0) return { minutes: null, source: null };

        const totalSeconds = rows.reduce(
            (sum, row) => sum + Number(row.totalPlaytimeSeconds ?? 0),
            0,
        );
        const sources = [
            ...new Set(rows.map((row) => row.source).filter(Boolean)),
        ];

        return {
            minutes: totalSeconds > 0 ? Math.round(totalSeconds / 60) : null,
            source:
                sources.length === 1
                    ? String(sources[0])
                    : sources.length > 1
                      ? "multiple"
                      : null,
        };
    }

    /** Public gallery listing visibility for a viewer. `null` means "all levels". */
    private async resolveVisibilityLevels(
        viewerUserId: string | undefined,
        targetUserId: string,
    ): Promise<CaptureVisibility[] | null> {
        if (viewerUserId === targetUserId) return null;
        if (
            viewerUserId &&
            (await this.isFollowing(viewerUserId, targetUserId))
        ) {
            return [CaptureVisibility.PUBLIC, CaptureVisibility.FOLLOWERS];
        }
        return [CaptureVisibility.PUBLIC];
    }

    /** Read-time follow lookup shared with public review reads (one query per batch). */
    async findFollowedUserIds(
        followerUserId: string | undefined,
        followedUserIds: readonly string[],
    ): Promise<Set<string>> {
        if (!followerUserId) return new Set();
        const ids = [...new Set(followedUserIds)].filter(
            (id) => id && id !== followerUserId,
        );
        if (ids.length === 0) return new Set();
        const follows = await this.followRepository.find({
            where: {
                followerUserId,
                followedUserId: In(ids),
            },
            select: { followedUserId: true },
        });
        return new Set(follows.map((follow) => follow.followedUserId));
    }

    private async isFollowing(
        followerUserId: string,
        followedUserId: string,
    ): Promise<boolean> {
        const follow = await this.followRepository.findOne({
            where: { followerUserId, followedUserId },
        });
        return !!follow;
    }

    private async findVisibleCapture(
        id: string,
        viewerUserId?: string,
        options: { manager?: EntityManager; lock?: boolean } = {},
    ): Promise<Capture | null> {
        const repository =
            options.manager?.getRepository(Capture) ?? this.captureRepository;
        const capture = await repository.findOne({
            where: { id },
            lock: options.lock
                ? { mode: "pessimistic_write" as const }
                : undefined,
        });
        if (
            !capture ||
            capture.processingStatus !== CaptureProcessingStatus.READY
        ) {
            return null;
        }
        return (await this.canViewCapture(capture, viewerUserId))
            ? capture
            : null;
    }

    private async findVisibleCaptureOrFail(
        id: string,
        viewerUserId?: string,
        options: { manager?: EntityManager; lock?: boolean } = {},
    ): Promise<Capture> {
        const capture = await this.findVisibleCapture(
            id,
            viewerUserId,
            options,
        );
        // Hides the existence of private/followers-only captures.
        if (!capture) {
            throw new NotFoundException("Capture not found.");
        }
        return capture;
    }

    private async canViewCapture(
        capture: Capture,
        viewerUserId?: string,
    ): Promise<boolean> {
        const isFollower =
            viewerUserId &&
            viewerUserId !== capture.profileUserId &&
            capture.visibility === CaptureVisibility.FOLLOWERS
                ? await this.isFollowing(viewerUserId, capture.profileUserId)
                : false;
        return isCaptureVisibleToViewer(capture, viewerUserId, isFollower);
    }

    private async findOwnedCaptureOrFail(
        userId: string,
        id: string,
    ): Promise<Capture> {
        const capture = await this.captureRepository.findOne({
            where: { id },
        });
        if (!capture) {
            throw new NotFoundException("Capture not found.");
        }
        if (capture.profileUserId !== userId) {
            throw new ForbiddenException("You do not own this capture.");
        }
        return capture;
    }

    /**
     * Community visibility shared by the game listing and its summary: what the feed serves
     * (public, fully processed captures), scoped to one game and optionally one moment.
     */
    private buildPublicGameCapturesQuery(
        gameId: number,
        moment?: CaptureMoment,
    ): SelectQueryBuilder<Capture> {
        const qb = this.captureRepository
            .createQueryBuilder("capture")
            .where("capture.gameId = :gameId", { gameId })
            .andWhere("capture.visibility = :publicVisibility", {
                publicVisibility: CaptureVisibility.PUBLIC,
            })
            .andWhere("capture.processingStatus = :captureReady", {
                captureReady: CaptureProcessingStatus.READY,
            });

        if (moment) {
            qb.andWhere("JSON_CONTAINS(capture.moments, :momentJson)", {
                momentJson: JSON.stringify(moment),
            });
        }

        return qb;
    }

    /** Route params arrive as strings; only a real IGDB id can name a game gallery. */
    private assertPositiveGameId(gameId: number): void {
        if (!Number.isSafeInteger(gameId) || gameId <= 0) {
            throw new BadRequestException("gameId must be a positive integer.");
        }
    }

    private buildUserCapturesQuery(
        targetUserId: string,
        query: FindUserCapturesQueryDto,
        visibilityLevels: CaptureVisibility[] | null,
    ): SelectQueryBuilder<Capture> {
        const qb = this.captureRepository
            .createQueryBuilder("capture")
            .where("capture.profileUserId = :targetUserId", { targetUserId })
            .andWhere("capture.processingStatus = :captureReady", {
                captureReady: CaptureProcessingStatus.READY,
            });

        if (visibilityLevels) {
            qb.andWhere("capture.visibility IN (:...visibilityLevels)", {
                visibilityLevels,
            });
        }
        if (query.gameId != null) {
            qb.andWhere("capture.gameId = :gameId", { gameId: query.gameId });
        }
        if (query.moment) {
            qb.andWhere("JSON_CONTAINS(capture.moments, :momentJson)", {
                momentJson: JSON.stringify(query.moment),
            });
        }
        if (query.albumId) {
            // Unique (albumId, captureId) guarantees one row per capture and lets MySQL drive from the album.
            qb.innerJoin(
                CaptureAlbumItem,
                "albumItem",
                "albumItem.captureId = capture.id AND albumItem.albumId = :albumId",
                { albumId: query.albumId },
            ).innerJoin(
                CaptureAlbum,
                "album",
                visibilityLevels
                    ? "album.id = albumItem.albumId AND album.profileUserId = :targetUserId AND album.visibility IN (:...albumVisibilityLevels)"
                    : "album.id = albumItem.albumId AND album.profileUserId = :targetUserId",
                visibilityLevels
                    ? {
                          targetUserId,
                          albumVisibilityLevels: visibilityLevels,
                      }
                    : { targetUserId },
            );
        }
        if (query.excludeAlbumId) {
            // Only the target's albums the viewer may see can exclude, so the filter never reveals a hidden album's items.
            qb.andWhere(
                visibilityLevels
                    ? "NOT EXISTS (SELECT 1 FROM capture_album_item excludedItem INNER JOIN capture_album excludedAlbum ON excludedAlbum.id = excludedItem.albumId AND excludedAlbum.profileUserId = :targetUserId AND excludedAlbum.visibility IN (:...excludedAlbumVisibilityLevels) WHERE excludedItem.albumId = :excludeAlbumId AND excludedItem.captureId = capture.id)"
                    : "NOT EXISTS (SELECT 1 FROM capture_album_item excludedItem INNER JOIN capture_album excludedAlbum ON excludedAlbum.id = excludedItem.albumId AND excludedAlbum.profileUserId = :targetUserId WHERE excludedItem.albumId = :excludeAlbumId AND excludedItem.captureId = capture.id)",
                {
                    targetUserId,
                    excludeAlbumId: query.excludeAlbumId,
                    ...(visibilityLevels
                        ? { excludedAlbumVisibilityLevels: visibilityLevels }
                        : {}),
                },
            );
        }
        if (query.search?.trim()) {
            const rawTrimmed = query.search.trim();
            const captionNeedle = `%${escapeLike(rawTrimmed)}%`;
            const normalized = normalizeGameSearchQuery(rawTrimmed);
            if (normalized) {
                const gameNeedle = `%${escapeLike(normalized)}%`;
                qb.andWhere(
                    "(capture.caption LIKE :captionNeedle OR EXISTS (SELECT 1 FROM game searchGame WHERE searchGame.id = capture.gameId AND searchGame.searchName LIKE :gameNeedle))",
                    { captionNeedle, gameNeedle },
                );
            } else {
                qb.andWhere("capture.caption LIKE :captionNeedle", {
                    captionNeedle,
                });
            }
        }

        return qb;
    }

    /** Resolves the game from a parsed filename, preferring the user's own library. */
    private async detectGameFromParsed(
        userId: string,
        parsed: ParsedCaptureFilename,
    ): Promise<CaptureGameSummaryDto | null> {
        if (parsed.steamAppId != null) {
            const byAppId = await this.resolveGamesBySteamAppIds([
                parsed.steamAppId,
            ]);
            const matched = byAppId.get(parsed.steamAppId);
            if (matched) return matched;
        }

        if (parsed.titleQuery) {
            const byTitle = await this.resolveGamesByTitles(userId, [
                parsed.titleQuery,
            ]);
            return byTitle.get(parsed.titleQuery) ?? null;
        }

        return null;
    }

    /** Batch-resolves Steam AppIDs against `game_external_game` and slim `game` rows. */
    private async resolveGamesBySteamAppIds(
        steamAppIds: number[],
    ): Promise<Map<number, CaptureGameSummaryDto>> {
        const result = new Map<number, CaptureGameSummaryDto>();
        if (steamAppIds.length === 0) return result;

        const externalGames = await this.gameExternalGameRepository.find({
            select: { uid: true, gameId: true },
            where: {
                uid: In(steamAppIds.map(String)),
                category: EGameExternalGameCategory.Steam,
            },
        });
        if (externalGames.length === 0) return result;

        const gameIdByAppId = new Map<number, number>();
        for (const row of externalGames) {
            const appId = Number(row.uid);
            if (!gameIdByAppId.has(appId)) {
                gameIdByAppId.set(appId, Number(row.gameId));
            }
        }

        const gameIds = [...new Set(gameIdByAppId.values())];
        const games = await this.gameRepository.find({
            select: {
                id: true,
                name: true,
                cover: { id: true, url: true },
            },
            where: { id: In(gameIds) },
            relations: { cover: true },
        });
        const summaryByGameId = new Map(
            games.map((game) => [Number(game.id), this.toGameSummary(game)]),
        );

        for (const [appId, gameId] of gameIdByAppId) {
            const summary = summaryByGameId.get(gameId);
            if (summary) result.set(appId, summary);
        }
        return result;
    }

    /**
     * Batch-resolves filename titles: checks the user's library in SQL first, then searches
     * the catalog through Manticore so we never run a full-table LIKE scan on `game`.
     */
    private async resolveGamesByTitles(
        userId: string,
        titles: string[],
    ): Promise<Map<string, CaptureGameSummaryDto>> {
        const result = new Map<string, CaptureGameSummaryDto>();
        const normalizedPairs = titles
            .map((raw) => ({
                raw,
                normalized: normalizeGameSearchQuery(raw).toLowerCase(),
            }))
            .filter((entry) => entry.normalized.length > 0);
        if (normalizedPairs.length === 0) return result;

        const libraryMatches = await this.findLibraryGamesByTitles(
            userId,
            normalizedPairs,
        );
        for (const [raw, summary] of libraryMatches) {
            result.set(raw, summary);
        }

        const unmatched = normalizedPairs.filter(({ raw }) => !result.has(raw));
        if (unmatched.length === 0 || !this.searchService) {
            return result;
        }

        // Deduplicate catalog searches by normalized query and bound concurrency.
        const uniqueNormalized = [
            ...new Set(unmatched.map((entry) => entry.normalized)),
        ];
        const catalogByNormalized = new Map<string, CaptureGameSummaryDto>();

        for (
            let index = 0;
            index < uniqueNormalized.length;
            index += CATALOG_TITLE_SEARCH_CONCURRENCY
        ) {
            const batch = uniqueNormalized.slice(
                index,
                index + CATALOG_TITLE_SEARCH_CONCURRENCY,
            );
            const settled = await Promise.all(
                batch.map(async (normalized) => {
                    const hit = await this.searchCatalogGameByTitle(normalized);
                    return [normalized, hit] as const;
                }),
            );
            for (const [normalized, hit] of settled) {
                if (hit) catalogByNormalized.set(normalized, hit);
            }
        }

        for (const { raw, normalized } of unmatched) {
            const hit = catalogByNormalized.get(normalized);
            if (hit) result.set(raw, hit);
        }

        return result;
    }

    private async findLibraryGamesByTitles(
        userId: string,
        pairs: { raw: string; normalized: string }[],
    ): Promise<Map<string, CaptureGameSummaryDto>> {
        const result = new Map<string, CaptureGameSummaryDto>();
        const uniqueNormalized = [
            ...new Set(pairs.map((entry) => entry.normalized)),
        ];
        const candidates: {
            id: number;
            name: string;
            searchName: string;
            coverUrl: string | null;
            ratingCount: number;
        }[] = [];

        for (
            let offset = 0;
            offset < uniqueNormalized.length;
            offset += LIBRARY_TITLE_BATCH_SIZE
        ) {
            const chunk = uniqueNormalized.slice(
                offset,
                offset + LIBRARY_TITLE_BATCH_SIZE,
            );
            const qb = this.collectionEntryRepository
                .createQueryBuilder("entry")
                .innerJoin("entry.game", "game")
                .leftJoin("game.cover", "cover")
                .select("game.id", "id")
                .addSelect("game.name", "name")
                .addSelect("game.searchName", "searchName")
                .addSelect(
                    "COALESCE(game.totalRatingCount, game.aggregatedRatingCount, 0)",
                    "ratingCount",
                )
                .addSelect("cover.url", "coverUrl")
                .where("entry.libraryUserId = :userId", { userId })
                .andWhere(
                    new Brackets((orWhere) => {
                        chunk.forEach((normalized, idx) => {
                            const param = `needle_${idx}`;
                            orWhere.orWhere(`game.searchName LIKE :${param}`, {
                                [param]: `%${escapeLike(normalized)}%`,
                            });
                        });
                    }),
                );

            const rows = await qb.getRawMany<{
                id: string | number;
                name: string;
                searchName: string;
                coverUrl: string | null;
                ratingCount: string | number;
            }>();
            for (const row of rows) {
                candidates.push({
                    id: Number(row.id),
                    name: row.name,
                    searchName: (row.searchName ?? "").toLowerCase(),
                    coverUrl: igdbCoverUrl(row.coverUrl ?? undefined),
                    ratingCount: Number(row.ratingCount),
                });
            }
        }

        if (candidates.length === 0) return result;
        candidates.sort(
            (left, right) =>
                left.name.length - right.name.length ||
                right.ratingCount - left.ratingCount,
        );

        for (const { raw, normalized } of pairs) {
            const best = candidates.find((candidate) =>
                candidate.searchName.includes(normalized),
            );
            if (best) {
                result.set(raw, {
                    id: best.id,
                    name: best.name,
                    coverUrl: best.coverUrl,
                });
            }
        }

        return result;
    }

    private async searchCatalogGameByTitle(
        query: string,
    ): Promise<CaptureGameSummaryDto | null> {
        if (!this.searchService) return null;
        try {
            const response = await this.searchService.searchGames({
                query,
                limit: 1,
                page: 1,
            });
            const hit = response?.data?.items?.[0];
            if (!hit) return null;
            return {
                id: Number(hit.id),
                name: hit.name,
                coverUrl: igdbCoverUrl(hit.coverUrl),
            };
        } catch (error) {
            this.logger.warn(
                `Catalog search fallback skipped for "${query}": ${error}`,
            );
            return null;
        }
    }

    private detectionMethodFor(
        gameId: number | null,
        parsed: ParsedCaptureFilename,
    ): CaptureDetectionMethod {
        if (gameId == null) return "unrecognized";
        return parsed.steamAppId != null ? "steam_filename" : "title_match";
    }

    /** Recently updated games from the user's library, with a cached Manticore fallback. */
    private async buildQuickSuggestions(
        userId: string,
    ): Promise<CaptureGameSummaryDto[]> {
        const entries = await this.collectionEntryRepository.find({
            select: {
                id: true,
                updatedAt: true,
                game: { id: true, name: true, cover: { id: true, url: true } },
            },
            where: { libraryUserId: userId },
            relations: { game: { cover: true } },
            order: { updatedAt: "DESC" },
            take: CAPTURE_MAX_QUICK_SUGGESTIONS,
        });
        const libraryGames = entries
            .map((entry) => entry.game)
            .filter((game): game is Game => !!game);

        if (libraryGames.length > 0) {
            return libraryGames
                .slice(0, CAPTURE_MAX_QUICK_SUGGESTIONS)
                .map((game) => this.toGameSummary(game));
        }

        return this.loadQuickSuggestionsFallback();
    }

    private async loadQuickSuggestionsFallback(): Promise<
        CaptureGameSummaryDto[]
    > {
        const now = Date.now();
        if (
            this.quickSuggestionsFallbackCache &&
            this.quickSuggestionsFallbackCache.expiresAt > now
        ) {
            return this.quickSuggestionsFallbackCache.items;
        }
        if (!this.searchService) return [];

        try {
            const response = await this.searchService.searchGames({
                limit: CAPTURE_MAX_QUICK_SUGGESTIONS,
                page: 1,
            });
            const items = (response?.data?.items ?? [])
                .slice(0, CAPTURE_MAX_QUICK_SUGGESTIONS)
                .map((hit) => ({
                    id: Number(hit.id),
                    name: hit.name,
                    coverUrl: igdbCoverUrl(hit.coverUrl),
                }));
            this.quickSuggestionsFallbackCache = {
                expiresAt: now + QUICK_SUGGESTIONS_FALLBACK_TTL_MS,
                items,
            };
            return items;
        } catch (error) {
            this.logger.warn(
                `Quick suggestions catalog fallback unavailable: ${error}`,
            );
            return [];
        }
    }

    private async buildGameBreakdown(gameCounts: Map<number, number>): Promise<
        {
            gameId: number;
            name: string;
            coverUrl: string | null;
            count: number;
        }[]
    > {
        if (gameCounts.size === 0) return [];

        const games = await this.gameRepository.find({
            select: {
                id: true,
                name: true,
                cover: { id: true, url: true },
            },
            where: { id: In([...gameCounts.keys()]) },
            relations: { cover: true },
        });
        const gameById = new Map(games.map((game) => [Number(game.id), game]));

        return [...gameCounts.entries()]
            .sort((left, right) => right[1] - left[1])
            .map(([gameId, count]) => {
                const game = gameById.get(gameId);
                return {
                    gameId,
                    name: game?.name ?? "Unknown game",
                    coverUrl: igdbCoverUrl(game?.cover?.url),
                    count,
                };
            });
    }

    public async buildAuthorSummaries(
        userIds: string[],
    ): Promise<Map<string, CaptureAuthorSummaryDto>> {
        const uniqueIds = [...new Set(userIds)];
        if (uniqueIds.length === 0) return new Map();

        const [profiles, supporters] = await Promise.all([
            this.profileRepository.find({
                select: {
                    userId: true,
                    username: true,
                    avatar: { id: true, filename: true, extension: true },
                },
                where: { userId: In(uniqueIds) },
                relations: { avatar: true },
            }),
            this.billingService.findSupporterUserIdsIn(uniqueIds),
        ]);

        return new Map(
            profiles.map((profile) => [
                profile.userId,
                this.toAuthorSummary(profile, supporters.has(profile.userId)),
            ]),
        );
    }

    public async buildGameSummaries(
        gameIds: number[],
    ): Promise<Map<number, CaptureGameSummaryDto>> {
        const uniqueIds = [...new Set(gameIds)];
        if (uniqueIds.length === 0) return new Map();
        const games = await this.gameRepository.find({
            select: {
                id: true,
                name: true,
                cover: { id: true, url: true },
            },
            where: { id: In(uniqueIds) },
            relations: { cover: true },
        });
        return new Map(
            games.map((game) => [Number(game.id), this.toGameSummary(game)]),
        );
    }

    private toAuthorSummary(
        profile: Profile,
        isSupporter: boolean,
    ): CaptureAuthorSummaryDto {
        return {
            userId: profile.userId,
            username: profile.username,
            avatarUrl: profile.avatar
                ? `${profile.avatar.filename}.${profile.avatar.extension}`
                : null,
            isSupporter,
        };
    }

    private toGameSummary(game: Game): CaptureGameSummaryDto {
        return {
            id: Number(game.id),
            name: game.name,
            coverUrl: igdbCoverUrl(game.cover?.url),
        };
    }

    private belongsToFeedGroup(
        previous: Pick<
            Capture,
            "profileUserId" | "gameId" | "capturedAt" | "createdAt"
        >,
        current: Pick<
            Capture,
            "profileUserId" | "gameId" | "capturedAt" | "createdAt"
        >,
    ): boolean {
        if (previous.profileUserId !== current.profileUserId) return false;
        if (previous.gameId !== current.gameId) return false;
        const previousTimestamp = (
            previous.capturedAt ?? previous.createdAt
        ).getTime();
        const currentTimestamp = (
            current.capturedAt ?? current.createdAt
        ).getTime();
        return (
            Math.abs(currentTimestamp - previousTimestamp) <=
            CAPTURE_FEED_GROUP_WINDOW_MS
        );
    }

    /** Finishes a deferred pin, then clears the flag so retries cannot pin twice. */
    private async pinPublishedCapture(capture: Capture): Promise<void> {
        await this.appendShowcaseSlots(capture.profileUserId, [capture]);
        await this.captureRepository.update(
            { id: capture.id, pinToShowcase: true },
            { pinToShowcase: false },
        );
    }

    /** True when the row already points at either rendition; unknown results assume it does. */
    private async captureReferencesRenditions(
        captureId: string,
        keys: { stored: string; preview: string },
    ): Promise<boolean> {
        try {
            const capture = await this.captureRepository.findOne({
                select: { storageKey: true, previewStorageKey: true },
                where: { id: captureId },
            });
            return (
                capture?.storageKey === keys.stored ||
                capture?.previewStorageKey === keys.preview
            );
        } catch {
            return true;
        }
    }

    /** Appends captures to the owner's showcase, deduplicating and respecting the slot cap. */
    private async appendShowcaseSlots(
        userId: string,
        captures: Capture[],
    ): Promise<number> {
        return this.dataSource.transaction(async (manager) => {
            // Lock the owner so concurrent pins cannot read and overwrite the same slot array.
            await manager.getRepository(Profile).findOne({
                where: { userId },
                lock: { mode: "pessimistic_write" },
            });
            const repository = manager.getRepository(CaptureShowcase);

            let showcase = await repository.findOne({
                where: { profileUserId: userId },
            });
            if (!showcase) {
                showcase = repository.create({
                    profileUserId: userId,
                    layout: ShowcaseLayout.MOSAIC,
                    slots: [],
                });
            }

            const slots: ShowcaseSlotData[] = [...(showcase.slots ?? [])];
            const pinned = new Set(slots.map((slot) => slot.captureId));
            let added = 0;

            for (const capture of captures) {
                if (slots.length >= CAPTURE_MAX_SHOWCASE_SLOTS) break;
                if (pinned.has(capture.id)) continue;

                slots.push({
                    captureId: capture.id,
                    crop: capture.crop ?? null,
                });
                pinned.add(capture.id);
                added++;
            }

            if (added > 0) {
                showcase.slots = slots;
                await repository.save(showcase);
            }
            return added;
        });
    }

    /** Removes deleted captures from the owner's showcase and clears a matching cover. */
    private async removeCaptureFromShowcase(
        userId: string,
        captureIds: string[],
    ): Promise<void> {
        if (captureIds.length === 0) return;

        const showcase = await this.showcaseRepository.findOne({
            where: { profileUserId: userId },
        });
        if (!showcase) return;

        const deletedIds = new Set(captureIds);
        const slots = showcase.slots ?? [];
        const remainingSlots = slots.filter(
            (slot) => !deletedIds.has(slot.captureId),
        );
        const coverWasDeleted =
            showcase.coverCaptureId != null &&
            deletedIds.has(showcase.coverCaptureId);

        if (remainingSlots.length === slots.length && !coverWasDeleted) {
            return;
        }

        showcase.slots = remainingSlots;
        if (coverWasDeleted) {
            showcase.coverCaptureId = null;
        }
        await this.showcaseRepository.save(showcase);
    }

    /** Missing S3 objects must never block the database delete. */
    private async deleteStorageObject(
        storageKey: string | null,
    ): Promise<boolean> {
        if (!storageKey) return true;
        try {
            await this.uploadService.delete(storageKey);
            return true;
        } catch (error) {
            this.logger.warn(
                `Could not delete capture object ${storageKey}: ${error}`,
            );
            return false;
        }
    }
}
