import {
    BadRequestException,
    HttpException,
    NotFoundException,
    ServiceUnavailableException,
} from "@nestjs/common";
import { UnrecoverableError } from "bullmq";
import { In, Not, QueryFailedError } from "typeorm";
import { BillingService } from "../billing/billing.service";
import { CaptureProcessingQueueService } from "./capture-processing-queue.service";
import { Profile } from "../profile/entities/profile.entity";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { ContentTranslationSourceType } from "../translation/translation.registry";
import { UploadService } from "../upload/upload.service";
import {
    CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD,
    CAPTURE_FREE_DAILY_UPLOAD_LIMIT,
    CAPTURE_FREE_QUOTA_BYTES,
    CAPTURE_JOURNAL_MAX_ITEMS,
    CAPTURE_STEAM_IMPORT_PAGE_SIZE,
    CAPTURE_SUPPORTER_QUOTA_BYTES,
    CaptureBulkAction,
    CaptureMoment,
    CaptureProcessingStatus,
    CaptureSort,
    CaptureSource,
    CaptureVisibility,
    GameCaptureSort,
} from "./captures.constants";
import { CapturesImageService } from "./captures-image.service";
import { CapturesService } from "./captures.service";
import { NotificationOutbox } from "../notifications/entity/notification-outbox.entity";
import {
    BulkCaptureActionDto,
    CaptureFeedQueryDto,
    FindGameCapturesQueryDto,
    FindUserCapturesQueryDto,
    UploadCaptureBodyDto,
} from "./dto/capture.dto";
import { CaptureAlbumItem } from "./entities/capture-album-item.entity";
import { CaptureAlbum } from "./entities/capture-album.entity";
import { CaptureComment } from "./entities/capture-comment.entity";
import { CaptureLike } from "./entities/capture-like.entity";
import { Capture } from "./entities/capture.entity";
import { CaptureShowcase } from "./entities/capture-showcase.entity";

const GIGABYTE = 1024 * 1024 * 1024;
const NOW = new Date("2026-01-01T12:00:00.000Z");

type RepositoryMock = {
    find: jest.Mock;
    findOne: jest.Mock;
    findOneBy: jest.Mock;
    findAndCount: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    insert: jest.Mock;
    upsert: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
    count: jest.Mock;
    query: jest.Mock;
    createQueryBuilder: jest.Mock;
};

function repositoryMock(): RepositoryMock {
    return {
        find: jest.fn(),
        findOne: jest.fn(),
        findOneBy: jest.fn(),
        findAndCount: jest.fn(),
        create: jest.fn((value: unknown) => value),
        save: jest.fn(async (value: unknown) => value),
        insert: jest.fn(),
        upsert: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        count: jest.fn(),
        query: jest.fn(),
        createQueryBuilder: jest.fn(),
    };
}

function queryBuilderMock() {
    const builder: Record<string, jest.Mock> = {};
    for (const method of [
        "select",
        "addSelect",
        "where",
        "andWhere",
        "orWhere",
        "innerJoin",
        "innerJoinAndSelect",
        "leftJoinAndSelect",
        "orderBy",
        "addOrderBy",
        "offset",
        "limit",
        "setParameters",
        "getRawOne",
        "getRawMany",
        "getOne",
        "getMany",
        "getRawAndEntities",
        "getManyAndCount",
        "update",
        "set",
        "execute",
    ]) {
        builder[method] = jest.fn(() => builder);
    }
    builder.execute.mockResolvedValue({ affected: 1 });
    return builder;
}

function profileMock(userId: string, username = "rook"): Partial<Profile> {
    return {
        userId,
        username,
        avatar: null,
        banner: null,
    };
}

function captureMock(overrides: Partial<Capture> = {}): Capture {
    return {
        id: "capture-1",
        profileUserId: "author-1",
        gameId: 1,
        platformId: null,
        platformLabel: null,
        storageKey: "file.webp",
        stagingStorageKey: null,
        processingStatus: CaptureProcessingStatus.READY,
        processingError: null,
        pinToShowcase: false,
        originalFilename: "file.png",
        originalFormat: "PNG",
        mimeType: "image/webp",
        sizeBytes: 1024,
        width: 1920,
        height: 1080,
        capturedAt: null,
        playtimeMinutesAtCapture: null,
        playtimeSource: null,
        achievementName: null,
        achievementUnlockedOffsetMinutes: null,
        caption: null,
        moments: [],
        crop: null,
        palette: ["#112233"],
        isSpoiler: false,
        spoilerThresholdMinutes: null,
        communitySpoilerFlags: 0,
        visibility: CaptureVisibility.PUBLIC,
        source: CaptureSource.UPLOAD,
        externalId: null,
        detectionNote: null,
        likesCount: 0,
        commentsCount: 0,
        savesCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
        ...overrides,
    } as Capture;
}

function uploadedFile(
    overrides: Partial<Express.Multer.File> = {},
): Express.Multer.File {
    return {
        fieldname: "file",
        originalname: "HollowKnight_20260101120000.png",
        encoding: "7bit",
        mimetype: "image/png",
        size: 2048,
        buffer: Buffer.from("capture"),
        destination: "",
        filename: "",
        path: "",
        stream: undefined as never,
        ...overrides,
    } as Express.Multer.File;
}

function processedImage() {
    return {
        outputBuffer: Buffer.from("webp"),
        outputMimeType: "image/webp" as const,
        outputExtension: "webp" as const,
        width: 1920,
        height: 1080,
        sizeBytes: 1024,
        originalFormat: "PNG" as const,
        palette: ["#112233", "#445566"],
        capturedAt: null,
    };
}

describe("CapturesService", () => {
    const repositories = {
        capture: repositoryMock(),
        like: repositoryMock(),
        save: repositoryMock(),
        comment: repositoryMock(),
        spoilerVote: repositoryMock(),
        showcase: repositoryMock(),
        album: repositoryMock(),
        albumItem: repositoryMock(),
        profile: repositoryMock(),
        game: repositoryMock(),
        gameExternalGame: repositoryMock(),
        playtime: repositoryMock(),
        follow: repositoryMock(),
        collectionEntry: repositoryMock(),
        connection: repositoryMock(),
        outbox: repositoryMock(),
    };
    const manager = {
        queryRunner: { isTransactionActive: true },
        getRepository: jest.fn((entity: unknown) => {
            if (entity === Capture) return repositories.capture;
            if (entity === CaptureLike) return repositories.like;
            if (entity === CaptureComment) return repositories.comment;
            if (entity === CaptureShowcase) return repositories.showcase;
            if (entity === Profile) return repositories.profile;
            if (entity === NotificationOutbox) return repositories.outbox;
            throw new Error("Unexpected repository in test");
        }),
    };
    const queryRunner = {
        connect: jest.fn(async () => undefined),
        query: jest.fn(async (sql: string) =>
            sql.includes("GET_LOCK") ? [{ acquired: 1 }] : [{ released: 1 }],
        ),
        release: jest.fn(async () => undefined),
        manager,
    };
    const dataSource = {
        manager,
        query: jest.fn(async () => []),
        createQueryRunner: jest.fn(() => queryRunner),
        transaction: jest.fn(
            async (
                isolationOrCallback: unknown,
                maybeCallback?: (entityManager: typeof manager) => unknown,
            ) => {
                const callback = (maybeCallback ?? isolationOrCallback) as (
                    entityManager: typeof manager,
                ) => unknown;
                return callback(manager);
            },
        ),
    };
    const uploadService = {
        saveBuffer: jest.fn(),
        read: jest.fn(),
        delete: jest.fn(),
    };
    const imageService = {
        parseFilenameMetadata: jest.fn(),
        processUpload: jest.fn(),
        probeUpload: jest.fn(),
    };
    const captureProcessingQueue = {
        enqueue: jest.fn(async () => undefined),
        hasLiveJob: jest.fn(async () => false),
    };
    const steamSyncService = {
        getPublicScreenshots: jest.fn(),
    };
    const billingService = {
        isSupporter: jest.fn(),
        findSupporterUserIdsIn: jest.fn(),
    };
    const contentTranslationQueue = {
        enqueue: jest.fn(async () => undefined),
    };

    let service: CapturesService;

    beforeEach(() => {
        jest.clearAllMocks();
        for (const repository of Object.values(repositories)) {
            for (const mock of Object.values(repository)) {
                mock.mockClear();
            }
            repository.find.mockResolvedValue([]);
            repository.findOne.mockResolvedValue(null);
            repository.findOneBy.mockResolvedValue(null);
            repository.findAndCount.mockResolvedValue([[], 0]);
            repository.count.mockResolvedValue(0);
            repository.query.mockResolvedValue([]);
            repository.update.mockResolvedValue({ affected: 0 });
            repository.delete.mockResolvedValue({ affected: 0 });
            repository.create.mockImplementation((value: unknown) => value);
            repository.save.mockImplementation(async (value: unknown) => value);
            repository.createQueryBuilder.mockReset();
        }

        billingService.isSupporter.mockResolvedValue(false);
        billingService.findSupporterUserIdsIn.mockResolvedValue(new Set());
        uploadService.delete.mockResolvedValue(undefined);
        uploadService.read.mockResolvedValue(Buffer.from("original"));
        steamSyncService.getPublicScreenshots.mockResolvedValue({
            total: 0,
            items: [],
        });
        imageService.parseFilenameMetadata.mockReturnValue({
            titleQuery: null,
            capturedAt: null,
            platformLabel: null,
            detectionMethod: "unrecognized",
        });
        imageService.probeUpload.mockResolvedValue({
            width: 1920,
            height: 1080,
            originalFormat: "PNG",
        });
        queryRunner.query.mockImplementation(async (sql: string) =>
            sql.includes("GET_LOCK") ? [{ acquired: 1 }] : [{ released: 1 }],
        );
        // No captures uploaded in the last 24 hours and nothing pending by default.
        mockCounts({});

        service = new CapturesService(
            repositories.capture as never,
            repositories.like as never,
            repositories.save as never,
            repositories.comment as never,
            repositories.spoilerVote as never,
            repositories.showcase as never,
            repositories.album as never,
            repositories.albumItem as never,
            repositories.profile as never,
            repositories.game as never,
            repositories.gameExternalGame as never,
            repositories.playtime as never,
            repositories.follow as never,
            repositories.collectionEntry as never,
            repositories.connection as never,
            dataSource as never,
            uploadService as unknown as UploadService,
            imageService as unknown as CapturesImageService,
            steamSyncService as unknown as SteamSyncService,
            billingService as unknown as BillingService,
            contentTranslationQueue as unknown as ContentTranslationQueueService,
            captureProcessingQueue as unknown as CaptureProcessingQueueService,
        );
    });

    /** `capture.count` serves both the daily limit and the processing backlog. */
    const mockCounts = (counts: {
        daily?: number;
        processing?: number;
        failed?: number;
    }) => {
        repositories.capture.count.mockImplementation(
            async (options?: { where?: { processingStatus?: unknown } }) => {
                const status = options?.where?.processingStatus;
                if (status === CaptureProcessingStatus.PROCESSING) {
                    return counts.processing ?? 0;
                }
                if (status === CaptureProcessingStatus.FAILED) {
                    return counts.failed ?? 0;
                }
                return counts.daily ?? 0;
            },
        );
    };

    const stagedUpload = () => {
        repositories.capture.save.mockImplementation(async (value: any) => ({
            ...value,
            id: "capture-1",
        }));
        uploadService.saveBuffer.mockResolvedValue({
            fileNameWithExtension: "staged.png",
            fileName: "staged",
            fileExt: "png",
        });
    };

    const quotaQuery = (usedBytes: number, totalCaptures: number) => {
        const builder = queryBuilderMock();
        builder.getRawOne.mockResolvedValue({
            usedBytes: String(usedBytes),
            totalCaptures: String(totalCaptures),
        });
        return builder;
    };

    describe("quota enforcement", () => {
        it("rejects an upload that would exceed the free 1 GB quota", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(CAPTURE_FREE_QUOTA_BYTES - 50, 12),
            );

            const error = await service
                .upload(
                    "user-1",
                    uploadedFile({ size: 100 }),
                    {} as UploadCaptureBodyDto,
                )
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getStatus()).toBe(413);
            expect((error as HttpException).getResponse()).toMatchObject({
                code: "CAPTURE_QUOTA_EXCEEDED",
                usedBytes: CAPTURE_FREE_QUOTA_BYTES - 50,
                limitBytes: CAPTURE_FREE_QUOTA_BYTES,
                totalCaptures: 12,
                isSupporter: false,
            });
            expect(imageService.processUpload).not.toHaveBeenCalled();
            expect(uploadService.saveBuffer).not.toHaveBeenCalled();
        });

        it("accepts a supporter beyond 1 GB against the 50 GB quota", async () => {
            billingService.isSupporter.mockResolvedValue(true);
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(6 * GIGABYTE, 40),
            );
            stagedUpload();

            const result = await service.upload(
                "user-1",
                uploadedFile({ size: 2048 }),
                {} as UploadCaptureBodyDto,
            );

            expect(imageService.probeUpload).toHaveBeenCalledWith(
                expect.any(Buffer),
            );
            expect(imageService.processUpload).not.toHaveBeenCalled();
            expect(uploadService.saveBuffer).toHaveBeenCalledTimes(1);
            expect(uploadService.saveBuffer).toHaveBeenCalledWith(
                "user-1",
                expect.any(Buffer),
                "image/png",
                undefined,
                "private, no-store",
            );
            expect(result).toMatchObject({
                id: "capture-1",
                processingStatus: "processing",
                originalFilename: "HollowKnight_20260101120000.png",
                sizeBytes: 2048,
            });
            expect(captureProcessingQueue.enqueue).toHaveBeenCalledWith(
                "capture-1",
                false,
            );

            const quota = await service.getQuota("user-1");
            expect(quota.limitBytes).toBe(CAPTURE_SUPPORTER_QUOTA_BYTES);
            expect(quota.isSupporter).toBe(true);
            // Supporters are not subject to the daily upload cap: only the backlog is counted.
            expect(repositories.capture.count).toHaveBeenCalledWith({
                where: {
                    profileUserId: "user-1",
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                },
            });
        });

        it("counts processing rows as used storage and only ready rows as captures", async () => {
            const builder = quotaQuery(1000, 4);
            repositories.capture.createQueryBuilder.mockReturnValue(builder);

            await service.getQuota("user-1");

            expect(builder.select).toHaveBeenCalledWith(
                expect.stringContaining("processingStatus <> 'failed'"),
                "usedBytes",
            );
            expect(builder.addSelect).toHaveBeenCalledWith(
                expect.stringContaining("processingStatus = 'ready'"),
                "totalCaptures",
            );
        });

        it("rejects a free upload once 300 captures were uploaded in 24 hours", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(GIGABYTE / 2, 400),
            );
            repositories.capture.count.mockResolvedValue(
                CAPTURE_FREE_DAILY_UPLOAD_LIMIT,
            );

            const error = await service
                .upload(
                    "user-1",
                    uploadedFile({ size: 100 }),
                    {} as UploadCaptureBodyDto,
                )
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getStatus()).toBe(429);
            expect((error as HttpException).getResponse()).toMatchObject({
                code: "CAPTURE_DAILY_LIMIT_REACHED",
                dailyLimit: CAPTURE_FREE_DAILY_UPLOAD_LIMIT,
                uploadedInWindow: CAPTURE_FREE_DAILY_UPLOAD_LIMIT,
            });
            const where = repositories.capture.count.mock.calls[0][0].where;
            expect(where.profileUserId).toBe("user-1");
            expect(where.processingStatus).toEqual(
                Not(CaptureProcessingStatus.FAILED),
            );
            const since = where.createdAt.value as Date;
            expect(Date.now() - since.getTime()).toBeGreaterThanOrEqual(
                24 * 60 * 60 * 1000,
            );
            expect(imageService.processUpload).not.toHaveBeenCalled();
            expect(uploadService.saveBuffer).not.toHaveBeenCalled();
        });

        it("still accepts the 300th free upload of the day", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(GIGABYTE / 2, 400),
            );
            mockCounts({ daily: CAPTURE_FREE_DAILY_UPLOAD_LIMIT - 1 });
            stagedUpload();

            await service.upload(
                "user-1",
                uploadedFile({ size: 2048 }),
                {} as UploadCaptureBodyDto,
            );

            expect(uploadService.saveBuffer).toHaveBeenCalled();
        });

        it("rejects uploads while the user has 30 captures processing", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            mockCounts({ processing: 30 });

            const error = await service
                .upload(
                    "user-1",
                    uploadedFile({ size: 100 }),
                    {} as UploadCaptureBodyDto,
                )
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getStatus()).toBe(429);
            expect((error as HttpException).getResponse()).toMatchObject({
                code: "CAPTURE_PROCESSING_BACKLOG",
                processingCount: 30,
                maxProcessing: 30,
                retryAfterSeconds: 5,
            });
            expect(uploadService.saveBuffer).not.toHaveBeenCalled();
        });

        it("rejects an image sharp cannot decode with CAPTURE_INVALID_IMAGE", async () => {
            imageService.probeUpload.mockRejectedValue(
                new BadRequestException("Could not read the image."),
            );

            const error = await service
                .upload("user-1", uploadedFile(), {} as UploadCaptureBodyDto)
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getStatus()).toBe(400);
            expect((error as HttpException).getResponse()).toMatchObject({
                statusCode: 400,
                code: "CAPTURE_INVALID_IMAGE",
            });
            expect(
                repositories.capture.createQueryBuilder,
            ).not.toHaveBeenCalled();
            expect(uploadService.saveBuffer).not.toHaveBeenCalled();
        });
    });

    describe("smart spoiler evaluation", () => {
        const spoiler = (overrides: Partial<Capture> = {}) =>
            captureMock({
                isSpoiler: true,
                spoilerThresholdMinutes: 600,
                ...overrides,
            });

        it("never blurs a capture for its owner", async () => {
            const [result] = await service.hydrateCaptures(
                [spoiler()],
                "author-1",
            );

            expect(result.viewerShouldBlur).toBe(false);
        });

        it("does not blur for a visitor whose playtime reaches the threshold", async () => {
            repositories.playtime.find.mockResolvedValue([
                {
                    gameId: 1,
                    totalPlaytimeSeconds: 10 * 60 * 60,
                    profileUserId: "viewer-1",
                },
            ]);

            const [result] = await service.hydrateCaptures(
                [spoiler()],
                "viewer-1",
            );

            expect(result.viewerPlaytimeMinutes).toBe(600);
            expect(result.viewerShouldBlur).toBe(false);
        });

        it("blurs for a visitor below the spoiler threshold", async () => {
            repositories.playtime.find.mockResolvedValue([
                {
                    gameId: 1,
                    totalPlaytimeSeconds: 2 * 60 * 60,
                    profileUserId: "viewer-1",
                },
            ]);

            const [result] = await service.hydrateCaptures(
                [spoiler()],
                "viewer-1",
            );

            expect(result.viewerPlaytimeMinutes).toBe(120);
            expect(result.viewerShouldBlur).toBe(true);
        });

        it("blurs once the community flag threshold is reached", async () => {
            const [result] = await service.hydrateCaptures(
                [
                    spoiler({
                        isSpoiler: false,
                        spoilerThresholdMinutes: null,
                        communitySpoilerFlags:
                            CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD,
                    }),
                ],
                "viewer-1",
            );

            expect(result.viewerShouldBlur).toBe(true);
        });
    });

    describe("visibility enforcement", () => {
        it("hides a private capture from a non-owner", async () => {
            repositories.capture.findOne.mockResolvedValue(
                captureMock({ visibility: CaptureVisibility.PRIVATE }),
            );

            await expect(
                service.findOneById("capture-1", "viewer-1"),
            ).rejects.toBeInstanceOf(NotFoundException);
        });

        it("shows a followers-only capture to a follower", async () => {
            repositories.capture.findOne.mockResolvedValue(
                captureMock({ visibility: CaptureVisibility.FOLLOWERS }),
            );
            repositories.follow.findOne.mockResolvedValue({ id: 1 });
            repositories.profile.find.mockResolvedValue([
                profileMock("author-1"),
            ]);

            const result = await service.findOneById("capture-1", "viewer-1");

            expect(result.id).toBe("capture-1");
            expect(repositories.follow.findOne).toHaveBeenCalledWith({
                where: {
                    followerUserId: "viewer-1",
                    followedUserId: "author-1",
                },
            });
        });

        it("hides a followers-only capture from a non-follower", async () => {
            repositories.capture.findOne.mockResolvedValue(
                captureMock({ visibility: CaptureVisibility.FOLLOWERS }),
            );
            repositories.follow.findOne.mockResolvedValue(null);

            await expect(
                service.findOneById("capture-1", "viewer-1"),
            ).rejects.toBeInstanceOf(NotFoundException);
        });

        it("hides processing and failed captures from the detail read", async () => {
            repositories.capture.findOne.mockResolvedValue(
                captureMock({
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                }),
            );

            await expect(
                service.findOneById("capture-1", "author-1"),
            ).rejects.toBeInstanceOf(NotFoundException);

            repositories.capture.findOne.mockResolvedValue(
                captureMock({
                    processingStatus: CaptureProcessingStatus.FAILED,
                }),
            );

            await expect(
                service.findOneById("capture-1", "author-1"),
            ).rejects.toBeInstanceOf(NotFoundException);
        });

        it("filters processing captures out of every profile gallery query", async () => {
            const builder = queryBuilderMock();
            builder.getRawAndEntities.mockResolvedValue({
                entities: [],
                raw: [],
            });
            repositories.capture.createQueryBuilder.mockReturnValue(builder);

            await service.findAllForUser(
                "author-1",
                {} as FindUserCapturesQueryDto,
                "author-1",
            );

            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.processingStatus = :captureReady",
                { captureReady: CaptureProcessingStatus.READY },
            );
        });

        it("filters the profile gallery to public captures for anonymous viewers", async () => {
            const builder = queryBuilderMock();
            builder.getRawAndEntities.mockResolvedValue({
                entities: [],
                raw: [],
            });
            repositories.capture.createQueryBuilder.mockReturnValue(builder);

            const result = await service.findAllForUser(
                "author-1",
                {} as FindUserCapturesQueryDto,
            );

            expect(result.data).toEqual([]);
            expect(result.nextCursor).toBeNull();
            expect(result.hasNextPage).toBe(false);
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.visibility IN (:...visibilityLevels)",
                {
                    visibilityLevels: [CaptureVisibility.PUBLIC],
                },
            );
        });

        it("enforces album visibility and ownership when filtering a profile gallery by albumId", async () => {
            const anonBuilder = queryBuilderMock();
            anonBuilder.getRawAndEntities.mockResolvedValue({
                entities: [],
                raw: [],
            });
            repositories.capture.createQueryBuilder.mockReturnValueOnce(
                anonBuilder,
            );

            await service.findAllForUser("author-1", {
                albumId: "album-private",
            } as FindUserCapturesQueryDto);

            expect(anonBuilder.innerJoin).toHaveBeenCalledWith(
                CaptureAlbum,
                "album",
                "album.id = albumItem.albumId AND album.profileUserId = :targetUserId AND album.visibility IN (:...albumVisibilityLevels)",
                {
                    targetUserId: "author-1",
                    albumVisibilityLevels: [CaptureVisibility.PUBLIC],
                },
            );

            const followerBuilder = queryBuilderMock();
            followerBuilder.getRawAndEntities.mockResolvedValue({
                entities: [],
                raw: [],
            });
            repositories.follow.findOne.mockResolvedValueOnce({ id: 1 });
            repositories.capture.createQueryBuilder.mockReturnValueOnce(
                followerBuilder,
            );

            await service.findAllForUser(
                "author-1",
                { albumId: "album-followers" } as FindUserCapturesQueryDto,
                "follower-1",
            );

            expect(followerBuilder.innerJoin).toHaveBeenCalledWith(
                CaptureAlbum,
                "album",
                "album.id = albumItem.albumId AND album.profileUserId = :targetUserId AND album.visibility IN (:...albumVisibilityLevels)",
                {
                    targetUserId: "author-1",
                    albumVisibilityLevels: [
                        CaptureVisibility.PUBLIC,
                        CaptureVisibility.FOLLOWERS,
                    ],
                },
            );

            const ownerBuilder = queryBuilderMock();
            ownerBuilder.getRawAndEntities.mockResolvedValue({
                entities: [],
                raw: [],
            });
            repositories.capture.createQueryBuilder.mockReturnValueOnce(
                ownerBuilder,
            );

            await service.findAllForUser(
                "author-1",
                { albumId: "album-private" } as FindUserCapturesQueryDto,
                "author-1",
            );

            expect(ownerBuilder.innerJoin).toHaveBeenCalledWith(
                CaptureAlbum,
                "album",
                "album.id = albumItem.albumId AND album.profileUserId = :targetUserId",
                { targetUserId: "author-1" },
            );
        });

        it("excludes captures of a visible album for the album picker", async () => {
            const anonBuilder = queryBuilderMock();
            anonBuilder.getRawAndEntities.mockResolvedValue({
                entities: [],
                raw: [],
            });
            repositories.capture.createQueryBuilder.mockReturnValueOnce(
                anonBuilder,
            );

            await service.findAllForUser("author-1", {
                excludeAlbumId: "album-private",
            } as FindUserCapturesQueryDto);

            expect(anonBuilder.andWhere).toHaveBeenCalledWith(
                expect.stringContaining(
                    "excludedAlbum.visibility IN (:...excludedAlbumVisibilityLevels)",
                ),
                {
                    targetUserId: "author-1",
                    excludeAlbumId: "album-private",
                    excludedAlbumVisibilityLevels: [CaptureVisibility.PUBLIC],
                },
            );

            const ownerBuilder = queryBuilderMock();
            ownerBuilder.getRawAndEntities.mockResolvedValue({
                entities: [],
                raw: [],
            });
            repositories.capture.createQueryBuilder.mockReturnValueOnce(
                ownerBuilder,
            );

            await service.findAllForUser(
                "author-1",
                { excludeAlbumId: "album-private" } as FindUserCapturesQueryDto,
                "author-1",
            );

            expect(ownerBuilder.andWhere).toHaveBeenCalledWith(
                "NOT EXISTS (SELECT 1 FROM capture_album_item excludedItem INNER JOIN capture_album excludedAlbum ON excludedAlbum.id = excludedItem.albumId AND excludedAlbum.profileUserId = :targetUserId WHERE excludedItem.albumId = :excludeAlbumId AND excludedItem.captureId = capture.id)",
                { targetUserId: "author-1", excludeAlbumId: "album-private" },
            );
        });

        it("pages the profile gallery with a keyset cursor", async () => {
            const createdAt = "2026-01-01 12:00:00.123456";
            const lastCreatedAt = "2026-01-01 11:59:59.999999";
            const cursor = Buffer.from(
                `newest|0|${createdAt}|00000000-0000-4000-8000-000000000001`,
                "utf8",
            ).toString("base64url");
            const builder = queryBuilderMock();
            builder.getRawAndEntities.mockResolvedValue({
                entities: [
                    captureMock({ id: "capture-1" }),
                    captureMock({ id: "capture-2" }),
                ],
                raw: [
                    { createdAtCursor: createdAt },
                    { createdAtCursor: lastCreatedAt },
                ],
            });
            repositories.capture.createQueryBuilder.mockReturnValue(builder);

            const result = await service.findAllForUser("author-1", {
                cursor,
                limit: 1,
            } as FindUserCapturesQueryDto);

            expect(result.hasNextPage).toBe(true);
            expect(result.data.map((capture) => capture.id)).toEqual([
                "capture-1",
            ]);
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.createdAt <= :cursorCreatedAt AND (capture.createdAt < :cursorCreatedAt OR capture.id < :cursorId)",
                {
                    cursorCreatedAt: createdAt,
                    cursorId: "00000000-0000-4000-8000-000000000001",
                },
            );
            expect(builder.offset).toHaveBeenCalledWith(0);
            expect(builder.limit).toHaveBeenCalledWith(2);
            expect(
                Buffer.from(result.nextCursor!, "base64url").toString("utf8"),
            ).toBe(`newest|0|${createdAt}|capture-1`);
        });

        it("rejects a profile gallery cursor issued for another sort", async () => {
            const cursor = Buffer.from(
                "oldest|0|2026-01-01 12:00:00.123456|00000000-0000-4000-8000-000000000001",
                "utf8",
            ).toString("base64url");
            repositories.capture.createQueryBuilder.mockReturnValue(
                queryBuilderMock(),
            );

            await expect(
                service.findAllForUser("author-1", {
                    cursor,
                    sort: CaptureSort.NEWEST,
                } as FindUserCapturesQueryDto),
            ).rejects.toBeInstanceOf(BadRequestException);
        });

        it("scopes the journal listing to the game and the viewer's visibility levels", async () => {
            const builder = queryBuilderMock();
            builder.getMany.mockResolvedValue([]);
            repositories.capture.createQueryBuilder.mockReturnValue(builder);

            const result = await service.findAllForJournal("author-1", 7);

            expect(result).toEqual([]);
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.visibility IN (:...visibilityLevels)",
                {
                    visibilityLevels: [CaptureVisibility.PUBLIC],
                },
            );
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.gameId = :gameId",
                { gameId: 7 },
            );
            expect(builder.orderBy).toHaveBeenCalledWith(
                "COALESCE(capture.capturedAt, capture.createdAt)",
                "DESC",
            );
            expect(builder.limit).toHaveBeenCalledWith(
                CAPTURE_JOURNAL_MAX_ITEMS,
            );
        });
    });

    describe("game captures gallery", () => {
        const gameCursor = (
            sort: string,
            likesCount: number,
            createdAt: string,
            id: string,
        ) =>
            Buffer.from(
                `${sort}|${likesCount}|${createdAt}|${id}`,
                "utf8",
            ).toString("base64url");

        const pageBuilder = () => {
            const builder = queryBuilderMock();
            builder.getRawAndEntities.mockResolvedValue({
                entities: [],
                raw: [],
            });
            repositories.capture.createQueryBuilder.mockReturnValue(builder);
            return builder;
        };

        it("lists only public, ready captures of the requested game", async () => {
            const builder = pageBuilder();

            const result = await service.findAllForGame(
                77,
                {} as FindGameCapturesQueryDto,
            );

            expect(result).toEqual({
                data: [],
                nextCursor: null,
                hasNextPage: false,
            });
            expect(builder.where).toHaveBeenCalledWith(
                "capture.gameId = :gameId",
                { gameId: 77 },
            );
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.visibility = :publicVisibility",
                { publicVisibility: CaptureVisibility.PUBLIC },
            );
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.processingStatus = :captureReady",
                { captureReady: CaptureProcessingStatus.READY },
            );
            // Public captures are viewer-independent: no follow/profile reads are needed.
            expect(repositories.follow.findOne).not.toHaveBeenCalled();
        });

        it("filters the game gallery by moment", async () => {
            const builder = pageBuilder();

            await service.findAllForGame(77, {
                moment: CaptureMoment.BOSS,
            } as FindGameCapturesQueryDto);

            expect(builder.andWhere).toHaveBeenCalledWith(
                "JSON_CONTAINS(capture.moments, :momentJson)",
                { momentJson: JSON.stringify(CaptureMoment.BOSS) },
            );
        });

        it("pages the default trending sort by engagement-weighted recency with an offset", async () => {
            const createdAt = "2026-01-01 11:59:59.999999";
            const builder = pageBuilder();
            builder.getRawAndEntities.mockResolvedValue({
                entities: [
                    captureMock({ id: "capture-1" }),
                    captureMock({ id: "capture-2" }),
                ],
                raw: [
                    { createdAtCursor: createdAt },
                    { createdAtCursor: createdAt },
                ],
            });

            const result = await service.findAllForGame(77, {
                limit: 1,
                offset: 5,
            } as FindGameCapturesQueryDto);

            expect(builder.orderBy).toHaveBeenCalledWith(
                expect.stringContaining("TIMESTAMPDIFF"),
                "DESC",
            );
            expect(builder.offset).toHaveBeenCalledWith(5);
            expect(builder.limit).toHaveBeenCalledWith(2);
            expect(result.hasNextPage).toBe(true);
            expect(result.data.map((capture) => capture.id)).toEqual([
                "capture-1",
            ]);
            // Trending has no stable keyset; the client pages it with `offset`.
            expect(result.nextCursor).toBeNull();
        });

        it("pages the newest sort with a keyset cursor", async () => {
            const cursorCreatedAt = "2026-01-01 12:00:00.123456";
            const lastCreatedAt = "2026-01-01 11:59:59.999999";
            const builder = pageBuilder();
            builder.getRawAndEntities.mockResolvedValue({
                entities: [
                    captureMock({ id: "capture-1" }),
                    captureMock({ id: "capture-2" }),
                ],
                raw: [
                    { createdAtCursor: cursorCreatedAt },
                    { createdAtCursor: lastCreatedAt },
                ],
            });

            const result = await service.findAllForGame(77, {
                sort: GameCaptureSort.NEWEST,
                cursor: gameCursor(
                    "newest",
                    0,
                    cursorCreatedAt,
                    "00000000-0000-4000-8000-000000000001",
                ),
                limit: 1,
            } as FindGameCapturesQueryDto);

            expect(builder.orderBy).toHaveBeenCalledWith(
                "capture.createdAt",
                "DESC",
            );
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.createdAt <= :cursorCreatedAt AND (capture.createdAt < :cursorCreatedAt OR capture.id < :cursorId)",
                {
                    cursorCreatedAt,
                    cursorId: "00000000-0000-4000-8000-000000000001",
                },
            );
            expect(builder.offset).toHaveBeenCalledWith(0);
            expect(builder.limit).toHaveBeenCalledWith(2);
            expect(
                Buffer.from(result.nextCursor!, "base64url").toString("utf8"),
            ).toBe(`newest|0|${cursorCreatedAt}|capture-1`);
        });

        it("pages the most liked sort with its likes keyset", async () => {
            const cursorCreatedAt = "2026-01-01 12:00:00.123456";
            const lastCreatedAt = "2026-01-01 11:59:59.999999";
            const builder = pageBuilder();
            builder.getRawAndEntities.mockResolvedValue({
                entities: [
                    captureMock({ id: "capture-1", likesCount: 9 }),
                    captureMock({ id: "capture-2", likesCount: 9 }),
                ],
                raw: [
                    { createdAtCursor: cursorCreatedAt },
                    { createdAtCursor: lastCreatedAt },
                ],
            });

            const result = await service.findAllForGame(77, {
                sort: GameCaptureSort.MOST_LIKED,
                cursor: gameCursor(
                    "most_liked",
                    9,
                    cursorCreatedAt,
                    "00000000-0000-4000-8000-000000000001",
                ),
                limit: 1,
            } as FindGameCapturesQueryDto);

            expect(builder.orderBy).toHaveBeenCalledWith(
                "capture.likesCount",
                "DESC",
            );
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.likesCount <= :cursorLikes AND (capture.likesCount < :cursorLikes OR (capture.createdAt <= :cursorCreatedAt AND (capture.createdAt < :cursorCreatedAt OR capture.id < :cursorId)))",
                {
                    cursorLikes: 9,
                    cursorCreatedAt,
                    cursorId: "00000000-0000-4000-8000-000000000001",
                },
            );
            expect(
                Buffer.from(result.nextCursor!, "base64url").toString("utf8"),
            ).toBe(`most_liked|9|${cursorCreatedAt}|capture-1`);
        });

        it("rejects a cursor on the trending sort", async () => {
            pageBuilder();

            await expect(
                service.findAllForGame(77, {
                    sort: GameCaptureSort.TRENDING,
                    cursor: gameCursor(
                        "newest",
                        0,
                        "2026-01-01 12:00:00.123456",
                        "00000000-0000-4000-8000-000000000001",
                    ),
                } as FindGameCapturesQueryDto),
            ).rejects.toBeInstanceOf(BadRequestException);
        });

        it("rejects a game cursor issued for another sort", async () => {
            pageBuilder();

            await expect(
                service.findAllForGame(77, {
                    sort: GameCaptureSort.NEWEST,
                    cursor: gameCursor(
                        "most_liked",
                        4,
                        "2026-01-01 12:00:00.123456",
                        "00000000-0000-4000-8000-000000000001",
                    ),
                } as FindGameCapturesQueryDto),
            ).rejects.toBeInstanceOf(BadRequestException);
        });

        it.each([0, -3, 1.5, Number.NaN])(
            "rejects the invalid gameId %p",
            async (gameId) => {
                await expect(
                    service.findAllForGame(
                        gameId,
                        {} as FindGameCapturesQueryDto,
                    ),
                ).rejects.toBeInstanceOf(BadRequestException);
                await expect(
                    service.getGameSummary(gameId),
                ).rejects.toBeInstanceOf(BadRequestException);
            },
        );

        it("summarizes visible captures, blurred count, playtime and moments for a viewer", async () => {
            const builder = queryBuilderMock();
            builder.getRawOne.mockResolvedValue({
                total: "42",
                spoilerHiddenCount: "7",
            });
            repositories.capture.createQueryBuilder.mockReturnValue(builder);
            repositories.capture.query.mockResolvedValue([
                { moment: CaptureMoment.FUNNY, count: "3" },
                { moment: CaptureMoment.BOSS, count: "12" },
                { moment: CaptureMoment.LANDSCAPE, count: "0" },
            ]);
            repositories.playtime.find.mockResolvedValue([
                { gameId: 77, totalPlaytimeSeconds: 6000 },
            ]);

            const result = await service.getGameSummary(77, "viewer-1");

            expect(result).toEqual({
                total: 42,
                spoilerHiddenCount: 7,
                viewerPlaytimeMinutes: 100,
                moments: [
                    { moment: CaptureMoment.BOSS, count: 12 },
                    { moment: CaptureMoment.FUNNY, count: 3 },
                ],
            });
            expect(builder.where).toHaveBeenCalledWith(
                "capture.gameId = :gameId",
                { gameId: 77 },
            );
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.visibility = :publicVisibility",
                { publicVisibility: CaptureVisibility.PUBLIC },
            );
            expect(builder.setParameters).toHaveBeenCalledWith({
                viewerUserId: "viewer-1",
                viewerPlaytimeMinutes: 100,
                spoilerFlagThreshold: CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD,
            });
            // Moments come from the same visible set as the listing.
            expect(repositories.capture.query).toHaveBeenCalledWith(
                expect.stringContaining("JSON_TABLE"),
                [77, CaptureVisibility.PUBLIC, CaptureProcessingStatus.READY],
            );
        });

        it("counts an anonymous viewer's blurred captures without loading playtime", async () => {
            const builder = queryBuilderMock();
            builder.getRawOne.mockResolvedValue({
                total: "9",
                spoilerHiddenCount: "2",
            });
            repositories.capture.createQueryBuilder.mockReturnValue(builder);

            const result = await service.getGameSummary(77);

            expect(result).toEqual({
                total: 9,
                spoilerHiddenCount: 2,
                viewerPlaytimeMinutes: null,
                moments: [],
            });
            expect(repositories.playtime.find).not.toHaveBeenCalled();
            expect(builder.setParameters).toHaveBeenCalledWith({
                viewerUserId: null,
                viewerPlaytimeMinutes: null,
                spoilerFlagThreshold: CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD,
            });
        });
    });

    describe("feed grouping", () => {
        const formatCursorTs = (date: Date) =>
            `${date.toISOString().replace("T", " ").replace("Z", "")}000`;

        const mockKeysetFeed = (allRows: Capture[]) => {
            repositories.capture.createQueryBuilder.mockImplementation(() => {
                const qb = queryBuilderMock();
                let currentLimit = 64;
                let cursor: { createdAt: string; id: string } | null = null;
                qb.limit.mockImplementation((value: number) => {
                    currentLimit = value;
                    return qb;
                });
                qb.andWhere.mockImplementation(
                    (
                        clause: unknown,
                        params?: {
                            cursorCreatedAt?: string;
                            cursorId?: string;
                        },
                    ) => {
                        if (
                            typeof clause === "string" &&
                            clause.includes(
                                "capture.createdAt <= :cursorCreatedAt",
                            ) &&
                            params?.cursorCreatedAt &&
                            params?.cursorId
                        ) {
                            cursor = {
                                createdAt: params.cursorCreatedAt,
                                id: params.cursorId,
                            };
                        }
                        return qb;
                    },
                );
                qb.getRawMany.mockImplementation(async () => {
                    const filtered = cursor
                        ? allRows.filter((row) => {
                              const ts = formatCursorTs(row.createdAt);
                              return (
                                  ts < cursor!.createdAt ||
                                  (ts === cursor!.createdAt &&
                                      row.id < cursor!.id)
                              );
                          })
                        : allRows;
                    return filtered.slice(0, currentLimit).map((row) => ({
                        id: row.id,
                        profileUserId: row.profileUserId,
                        gameId: row.gameId,
                        capturedAt: row.capturedAt,
                        createdAt: row.createdAt,
                        createdAtCursor: formatCursorTs(row.createdAt),
                    }));
                });
                return qb;
            });
            repositories.capture.find.mockImplementation(
                async (options?: { where?: { id?: { value?: string[] } } }) => {
                    const ids = new Set(options?.where?.id?.value ?? []);
                    return allRows.filter((row) => ids.has(row.id));
                },
            );
        };

        it("groups consecutive captures from the same author and game within two hours", async () => {
            const author = profileMock("author-1");
            const first = captureMock({
                id: "capture-1",
                createdAt: new Date("2026-01-01T15:00:00.000Z"),
            });
            const second = captureMock({
                id: "capture-2",
                createdAt: new Date("2026-01-01T14:30:00.000Z"),
            });
            const earlier = captureMock({
                id: "capture-3",
                createdAt: new Date("2026-01-01T11:00:00.000Z"),
            });

            mockKeysetFeed([first, second, earlier]);
            repositories.profile.find.mockResolvedValue([author]);

            const result = await service.getFeed({
                criteria: "all",
                limit: 10,
            } as CaptureFeedQueryDto);

            expect(result.data).toHaveLength(2);
            expect(result.hasNextPage).toBe(false);
            expect(result.nextCursor).toBeNull();
            expect(result.data[0].captures.map((item) => item.id)).toEqual([
                "capture-2",
                "capture-1",
            ]);
            expect(result.data[0].id).toMatch(/:capture-1$/);
            expect(result.data[0].createdAt).toEqual(first.createdAt);
            expect(result.data[1].captures).toHaveLength(1);
            expect(result.data[0].author.userId).toBe("author-1");
        });

        it("paginates by feed groups using keyset cursors without splitting bursts or duplicating across pages", async () => {
            const authorA = profileMock("author-a");
            const authorB = profileMock("author-b");
            const post1 = Array.from({ length: 5 }, (_, i) =>
                captureMock({
                    id: `p1-${i}`,
                    profileUserId: "author-a",
                    gameId: 100,
                    createdAt: new Date(
                        Date.parse("2026-01-03T12:00:00.000Z") - i * 60_000,
                    ),
                }),
            );
            const post2 = Array.from({ length: 4 }, (_, i) =>
                captureMock({
                    id: `p2-${i}`,
                    profileUserId: "author-b",
                    gameId: 200,
                    createdAt: new Date(
                        Date.parse("2026-01-02T12:00:00.000Z") - i * 60_000,
                    ),
                }),
            );
            const post3 = Array.from({ length: 2 }, (_, i) =>
                captureMock({
                    id: `p3-${i}`,
                    profileUserId: "author-a",
                    gameId: 300,
                    createdAt: new Date(
                        Date.parse("2026-01-01T12:00:00.000Z") - i * 60_000,
                    ),
                }),
            );
            mockKeysetFeed([...post1, ...post2, ...post3]);
            repositories.profile.find.mockResolvedValue([authorA, authorB]);

            const page1 = await service.getFeed({
                criteria: "all",
                limit: 2,
            } as CaptureFeedQueryDto);

            expect(page1.data).toHaveLength(2);
            expect(page1.data[0].captures).toHaveLength(5);
            expect(page1.data[1].captures).toHaveLength(4);
            expect(page1.hasNextPage).toBe(true);
            expect(page1.nextCursor).toEqual(expect.any(String));

            const page2 = await service.getFeed({
                criteria: "all",
                cursor: page1.nextCursor!,
                limit: 2,
            } as CaptureFeedQueryDto);

            expect(page2.data).toHaveLength(1);
            expect(page2.data[0].captures.map((c) => c.id)).toEqual([
                "p3-1",
                "p3-0",
            ]);
            expect(page2.hasNextPage).toBe(false);
            expect(page2.nextCursor).toBeNull();
        });

        it("scans across multiple keyset chunks when a single burst exceeds one batch", async () => {
            const authorA = profileMock("author-a");
            const authorB = profileMock("author-b");
            const giantBurst = Array.from({ length: 75 }, (_, i) =>
                captureMock({
                    id: `burst-${String(i).padStart(3, "0")}`,
                    profileUserId: "author-a",
                    gameId: 100,
                    createdAt: new Date(
                        Date.parse("2026-01-03T12:00:00.000Z") - i * 30_000,
                    ),
                }),
            );
            const secondPost = captureMock({
                id: "next-post",
                profileUserId: "author-b",
                gameId: 200,
                createdAt: new Date("2026-01-02T12:00:00.000Z"),
            });
            mockKeysetFeed([...giantBurst, secondPost]);
            repositories.profile.find.mockResolvedValue([authorA, authorB]);

            const page = await service.getFeed({
                criteria: "all",
                limit: 2,
            } as CaptureFeedQueryDto);

            // A card holds at most CAPTURE_FEED_MAX_GROUP_SIZE captures; the rest starts a new card.
            expect(page.data).toHaveLength(2);
            expect(
                page.data.map((group) => group.captures.map((c) => c.id)),
            ).toEqual([
                giantBurst.slice(0, 50).map((c) => c.id).reverse(),
                giantBurst.slice(50).map((c) => c.id).reverse(),
            ]);
            expect(page.hasNextPage).toBe(true);

            const last = await service.getFeed({
                criteria: "all",
                limit: 2,
                cursor: page.nextCursor,
            } as CaptureFeedQueryDto);
            expect(last.data.map((group) => group.captures.map((c) => c.id))).toEqual(
                [["next-post"]],
            );
            expect(last.hasNextPage).toBe(false);
            expect(last.nextCursor).toBeNull();
        });

        it.each([
            "not-a-valid-cursor",
            Buffer.from("2026-02-30 12:00:00.000000|cap-1", "utf8").toString(
                "base64url",
            ),
            Buffer.from("2025-02-29 12:00:00.000000|cap-1", "utf8").toString(
                "base64url",
            ),
        ])(
            "rejects malformed feed cursor %s with 400 BadRequestException",
            async (cursor) => {
                await expect(
                    service.getFeed({
                        criteria: "all",
                        cursor,
                    } as CaptureFeedQueryDto),
                ).rejects.toBeInstanceOf(BadRequestException);
            },
        );
    });

    describe("saved captures list", () => {
        const formatSavedAt = (date: Date) =>
            `${date.toISOString().replace("T", " ").replace("Z", "")}000`;

        const mockSavedList = (
            saves: { capture: Capture; savedAt: Date }[],
        ) => {
            const builder = queryBuilderMock();
            let currentLimit = 25;
            let cursor: { savedAt: string; captureId: string } | null = null;

            builder.limit.mockImplementation((value: number) => {
                currentLimit = value;
                return builder;
            });
            builder.andWhere.mockImplementation(
                (
                    clause: unknown,
                    params?: {
                        cursorSavedAt?: string;
                        cursorCaptureId?: string;
                    },
                ) => {
                    if (
                        typeof clause === "string" &&
                        clause.includes("save.createdAt <= :cursorSavedAt") &&
                        params?.cursorSavedAt &&
                        params.cursorCaptureId
                    ) {
                        cursor = {
                            savedAt: params.cursorSavedAt,
                            captureId: params.cursorCaptureId,
                        };
                    }
                    return builder;
                },
            );
            builder.getRawMany.mockImplementation(async () =>
                saves
                    .map(({ capture, savedAt }) => ({
                        captureId: capture.id,
                        savedAtCursor: formatSavedAt(savedAt),
                    }))
                    .sort(
                        (a, b) =>
                            b.savedAtCursor.localeCompare(a.savedAtCursor) ||
                            b.captureId.localeCompare(a.captureId),
                    )
                    .filter(
                        (row) =>
                            !cursor ||
                            row.savedAtCursor < cursor.savedAt ||
                            (row.savedAtCursor === cursor.savedAt &&
                                row.captureId < cursor.captureId),
                    )
                    .slice(0, currentLimit),
            );
            repositories.save.createQueryBuilder.mockReturnValue(builder);
            // Deliberately unrelated order: the service must restore save order.
            repositories.capture.find.mockResolvedValue(
                saves
                    .map(({ capture }) => capture)
                    .sort((a, b) => b.id.localeCompare(a.id)),
            );
            return builder;
        };

        it("scopes the list to the viewer's saves and filters visibility in SQL", async () => {
            const builder = mockSavedList([]);

            const result = await service.findSaved("viewer-1", {});

            expect(result).toEqual({
                data: [],
                nextCursor: null,
                hasNextPage: false,
            });
            expect(builder.innerJoin).toHaveBeenCalledWith(
                Capture,
                "capture",
                "capture.id = save.captureId",
            );
            expect(builder.where).toHaveBeenCalledWith(
                "save.profileUserId = :viewerUserId",
                { viewerUserId: "viewer-1" },
            );
            expect(builder.andWhere).toHaveBeenCalledWith(
                "capture.profileUserId <> :viewerUserId",
            );
            expect(builder.andWhere).toHaveBeenCalledWith(
                expect.stringContaining("EXISTS (SELECT 1 FROM user_follow"),
                {
                    publicVisibility: CaptureVisibility.PUBLIC,
                    followersVisibility: CaptureVisibility.FOLLOWERS,
                },
            );
            expect(builder.orderBy).toHaveBeenCalledWith(
                "save.createdAt",
                "DESC",
            );
            expect(builder.addOrderBy).toHaveBeenCalledWith(
                "save.captureId",
                "DESC",
            );
            expect(builder.limit).toHaveBeenCalledWith(25);
        });

        it("orders by save time and pages with the keyset cursor", async () => {
            const older = captureMock({
                id: "capture-a",
                createdAt: new Date("2026-01-05T12:00:00.000Z"),
            });
            const middle = captureMock({
                id: "capture-b",
                createdAt: new Date("2026-01-04T12:00:00.000Z"),
            });
            const newestSave = captureMock({
                id: "capture-c",
                createdAt: new Date("2026-01-03T12:00:00.000Z"),
            });
            mockSavedList([
                {
                    capture: older,
                    savedAt: new Date("2026-01-01T10:00:00.000Z"),
                },
                {
                    capture: middle,
                    savedAt: new Date("2026-01-02T10:00:00.000Z"),
                },
                {
                    capture: newestSave,
                    savedAt: new Date("2026-01-03T10:00:00.000Z"),
                },
            ]);
            repositories.profile.find.mockResolvedValue([
                profileMock("author-1"),
            ]);

            const firstPage = await service.findSaved("viewer-1", {
                limit: 2,
            });

            expect(firstPage.data.map((capture) => capture.id)).toEqual([
                "capture-c",
                "capture-b",
            ]);
            expect(firstPage.hasNextPage).toBe(true);
            expect(firstPage.nextCursor).toEqual(expect.any(String));

            const secondPage = await service.findSaved("viewer-1", {
                limit: 2,
                cursor: firstPage.nextCursor!,
            });

            expect(secondPage.data.map((capture) => capture.id)).toEqual([
                "capture-a",
            ]);
            expect(secondPage.hasNextPage).toBe(false);
            expect(secondPage.nextCursor).toBeNull();
        });

        it("rejects malformed saved cursors with 400 BadRequestException", async () => {
            await expect(
                service.findSaved("viewer-1", { cursor: "not-a-valid-cursor" }),
            ).rejects.toBeInstanceOf(BadRequestException);

            await expect(
                service.findSaved("viewer-1", {
                    cursor: Buffer.from("nope|capture-a").toString("base64url"),
                }),
            ).rejects.toBeInstanceOf(BadRequestException);
        });
    });

    describe("savesCount visibility", () => {
        it("returns savesCount only to the capture's owner", async () => {
            repositories.capture.findOne.mockResolvedValue(
                captureMock({ savesCount: 3 }),
            );
            repositories.profile.find.mockResolvedValue([
                profileMock("author-1"),
            ]);

            const visitorView = await service.findOneById(
                "capture-1",
                "viewer-1",
            );
            expect(visitorView.savesCount).toBeNull();

            const ownerView = await service.findOneById(
                "capture-1",
                "author-1",
            );
            expect(ownerView.savesCount).toBe(3);
        });
    });

    describe("social actions", () => {
        beforeEach(() => {
            repositories.capture.findOne.mockResolvedValue(captureMock());
        });

        it("likes idempotently and recomputes the counter", async () => {
            repositories.like.count.mockResolvedValue(4);

            const liked = await service.like("viewer-1", "capture-1");
            expect(repositories.like.insert).toHaveBeenCalledWith({
                captureId: "capture-1",
                profileUserId: "viewer-1",
            });
            expect(repositories.outbox.insert).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: "content.liked",
                    recipientUserId: "author-1",
                    actorUserId: "viewer-1",
                    payload: {
                        subjectType: "capture",
                        subjectId: "capture-1",
                        rootType: "capture",
                        rootId: "capture-1",
                    },
                }),
            );
            expect(liked).toEqual({
                likesCount: 4,
                isLikedByViewer: true,
            });
            expect(repositories.capture.update).toHaveBeenCalledWith(
                { id: "capture-1" },
                { likesCount: 4 },
            );
        });

        it("unlikes idempotently and recomputes the counter", async () => {
            repositories.like.count.mockResolvedValue(3);

            const unliked = await service.unlike("viewer-1", "capture-1");
            expect(repositories.like.delete).toHaveBeenCalledWith({
                captureId: "capture-1",
                profileUserId: "viewer-1",
            });
            expect(unliked).toEqual({
                likesCount: 3,
                isLikedByViewer: false,
            });
        });

        it("saves idempotently and recomputes the counter", async () => {
            repositories.save.count.mockResolvedValue(2);

            const saved = await service.save("viewer-1", "capture-1");
            expect(saved).toEqual({ isSavedByViewer: true });
            expect(repositories.save.upsert).toHaveBeenCalledWith(
                { captureId: "capture-1", profileUserId: "viewer-1" },
                ["captureId", "profileUserId"],
            );
            expect(repositories.capture.update).toHaveBeenCalledWith(
                { id: "capture-1" },
                { savesCount: 2 },
            );
        });

        it("rejects saving the viewer's own capture", async () => {
            await expect(service.save("author-1", "capture-1")).rejects.toThrow(
                "You cannot save your own capture.",
            );
            expect(repositories.save.upsert).not.toHaveBeenCalled();
            expect(repositories.capture.update).not.toHaveBeenCalled();
        });

        it("still unsaves a legacy self-save and recomputes the counter", async () => {
            repositories.save.count.mockResolvedValue(0);

            const unsaved = await service.unsave("author-1", "capture-1");
            expect(unsaved).toEqual({ isSavedByViewer: false });
            expect(repositories.save.delete).toHaveBeenCalledWith({
                captureId: "capture-1",
                profileUserId: "author-1",
            });
            expect(repositories.capture.update).toHaveBeenCalledWith(
                { id: "capture-1" },
                { savesCount: 0 },
            );
        });

        it("adds a comment with a hydrated author and updates the counter", async () => {
            const comment = {
                id: "comment-1",
                captureId: "capture-1",
                profileUserId: "viewer-1",
                content: "Great shot!",
                createdAt: NOW,
                updatedAt: NOW,
            } as CaptureComment;
            repositories.comment.save.mockResolvedValue(comment);
            repositories.comment.count.mockResolvedValue(1);
            repositories.profile.find.mockResolvedValue([
                profileMock("viewer-1", "viewer"),
            ]);

            const result = await service.addComment("viewer-1", "capture-1", {
                content: "Great shot!",
            });

            expect(result.author?.username).toBe("viewer");
            expect(repositories.capture.update).toHaveBeenCalledWith(
                { id: "capture-1" },
                { commentsCount: 1 },
            );
            expect(contentTranslationQueue.enqueue).toHaveBeenCalledWith(
                ContentTranslationSourceType.CAPTURE_COMMENT,
                "comment-1",
            );
            expect(repositories.outbox.insert).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventType: "comment.created",
                    recipientUserId: "author-1",
                    actorUserId: "viewer-1",
                    payload: {
                        commentId: "comment-1",
                        rootType: "capture",
                        rootId: "capture-1",
                    },
                }),
            );
        });
    });

    describe("bulk actions", () => {
        it("pins captures into the showcase up to the slot cap", async () => {
            const records = [
                captureMock({ id: "capture-1" }),
                captureMock({ id: "capture-2" }),
            ];
            repositories.capture.find.mockResolvedValue(records);

            const result = await service.bulkAction("user-1", {
                captureIds: ["capture-1", "capture-2"],
                action: CaptureBulkAction.PIN_TO_SHOWCASE,
            } as BulkCaptureActionDto);

            expect(result.affectedCount).toBe(2);
            const saved = repositories.showcase.save.mock
                .calls[0][0] as CaptureShowcase;
            expect(saved.slots.map((slot) => slot.captureId)).toEqual([
                "capture-1",
                "capture-2",
            ]);
        });

        it("deletes owned captures, their objects and their showcase slots", async () => {
            const record = captureMock({ id: "capture-1" });
            repositories.capture.find.mockResolvedValue([record]);
            repositories.showcase.findOne.mockResolvedValue({
                profileUserId: "user-1",
                slots: [{ captureId: "capture-1" }],
                coverCaptureId: "capture-1",
            });

            const result = await service.bulkAction("user-1", {
                captureIds: ["capture-1"],
                action: CaptureBulkAction.DELETE,
            } as BulkCaptureActionDto);

            expect(result.affectedCount).toBe(1);
            expect(uploadService.delete).toHaveBeenCalledWith("file.webp");
            expect(repositories.capture.delete).toHaveBeenCalledWith({
                id: expect.anything(),
                profileUserId: "user-1",
            });
            const saved = repositories.showcase.save.mock
                .calls[0][0] as CaptureShowcase;
            expect(saved.slots).toEqual([]);
            expect(saved.coverCaptureId).toBeNull();
        });

        it("adds captures to an owned album only once", async () => {
            const records = [captureMock({ id: "capture-1" })];
            repositories.capture.find.mockResolvedValue(records);
            repositories.album.findOne.mockResolvedValue({
                id: "album-1",
                profileUserId: "user-1",
            } as CaptureAlbum);
            repositories.albumItem.find.mockResolvedValue([
                { captureId: "capture-1" } as CaptureAlbumItem,
            ]);

            const result = await service.bulkAction("user-1", {
                captureIds: ["capture-1"],
                action: CaptureBulkAction.ADD_TO_ALBUM,
                albumId: "album-1",
            } as BulkCaptureActionDto);

            expect(result.affectedCount).toBe(0);
            expect(repositories.albumItem.save).not.toHaveBeenCalled();
        });
    });

    describe("remove", () => {
        it("locks the row and deletes the keys that were actually removed", async () => {
            repositories.capture.findOne.mockResolvedValue(
                captureMock({
                    storageKey: "published.webp",
                    previewStorageKey: "preview.jpg",
                    stagingStorageKey: "staged.png",
                }),
            );

            await service.remove("author-1", "capture-1");

            expect(repositories.capture.findOne).toHaveBeenCalledWith({
                where: { id: "capture-1" },
                lock: { mode: "pessimistic_write" },
            });
            expect(repositories.capture.delete).toHaveBeenCalledWith({
                id: "capture-1",
            });
            expect(uploadService.delete).toHaveBeenCalledWith("published.webp");
            expect(uploadService.delete).toHaveBeenCalledWith("preview.jpg");
            expect(uploadService.delete).toHaveBeenCalledWith("staged.png");
        });

        it("logs a showcase cleanup failure instead of throwing after the delete", async () => {
            repositories.capture.findOne.mockResolvedValue(captureMock());
            repositories.showcase.findOne.mockResolvedValue({
                profileUserId: "author-1",
                slots: [{ captureId: "capture-1" }],
                coverCaptureId: null,
            });
            repositories.showcase.save.mockRejectedValue(
                new Error("showcase down"),
            );

            await expect(
                service.remove("author-1", "capture-1"),
            ).resolves.toBeUndefined();
            expect(repositories.capture.delete).toHaveBeenCalledWith({
                id: "capture-1",
            });
        });
    });

    describe("steam import preview", () => {
        const steamFile = (overrides: Record<string, unknown> = {}) => ({
            publishedfileid: "123456789",
            consumer_appid: 367520,
            file_url: "https://images.steamusercontent.com/ugc/123/ABC/",
            preview_url:
                "https://images.steamusercontent.com/ugc/123/ABC/?imw=512",
            time_created: Date.UTC(2023, 7, 19, 14, 22, 1) / 1000,
            title: "  Hollow Knight  ",
            visibility: 0,
            image_width: 2560,
            image_height: 1440,
            file_size: "524288",
            spoiler_tag: false,
            ...overrides,
        });

        const connectSteam = () =>
            repositories.connection.findOne.mockResolvedValue({
                type: "steam",
                sourceUsername: "rook",
                sourceUserId: "7656119",
            });

        it("reports a missing Steam connection", async () => {
            repositories.connection.findOne.mockResolvedValue(null);

            const result = await service.getSteamImportPreview("user-1", {
                page: 1,
            });

            expect(result).toMatchObject({
                connected: false,
                steamUsername: null,
                items: [],
                page: 1,
                totalCount: 0,
                hasNextPage: false,
            });
            expect(
                steamSyncService.getPublicScreenshots,
            ).not.toHaveBeenCalled();
        });

        it("maps, filters and dedupes a page of public screenshots", async () => {
            connectSteam();
            steamSyncService.getPublicScreenshots.mockResolvedValue({
                total: 137,
                items: [
                    steamFile(),
                    steamFile({ publishedfileid: "private", visibility: 1 }),
                    steamFile({
                        publishedfileid: "evil-host",
                        file_url: "https://evil.example.com/shot.jpg",
                    }),
                    steamFile({
                        publishedfileid: "insecure",
                        file_url: "http://images.steamusercontent.com/x.jpg",
                    }),
                ],
            });
            repositories.gameExternalGame.find.mockResolvedValue([
                { uid: "367520", gameId: 1029 },
            ]);
            repositories.game.find.mockResolvedValue([
                {
                    id: 1029,
                    name: "Hollow Knight",
                    cover: {
                        id: 1,
                        url: "//images.igdb.com/igdb/image/upload/t_thumb/co1.jpg",
                    },
                },
            ]);
            repositories.playtime.find.mockResolvedValue([
                {
                    gameId: 1029,
                    totalPlaytimeSeconds: 3600,
                    profileUserId: "user-1",
                },
            ]);
            repositories.capture.find.mockResolvedValue([
                { externalId: "123456789" },
            ]);
            imageService.parseFilenameMetadata.mockReturnValue({
                titleQuery: null,
                capturedAt: null,
                platformLabel: null,
                detectionMethod: "unrecognized",
            });

            const result = await service.getSteamImportPreview("user-1", {
                page: 1,
            });

            expect(steamSyncService.getPublicScreenshots).toHaveBeenCalledWith(
                "7656119",
                1,
                CAPTURE_STEAM_IMPORT_PAGE_SIZE,
            );
            expect(result).toMatchObject({
                connected: true,
                steamUsername: "rook",
                page: 1,
                totalCount: 137,
                hasNextPage: true,
                message: null,
            });
            expect(result.items).toHaveLength(1);
            expect(result.items[0]).toMatchObject({
                filename: "367520_20230819142201_1.jpg",
                publishedFileId: "123456789",
                steamAppId: 367520,
                imageUrl: "https://images.steamusercontent.com/ugc/123/ABC/",
                thumbnailUrl:
                    "https://images.steamusercontent.com/ugc/123/ABC/?imw=512",
                width: 2560,
                height: 1440,
                sizeBytes: 524288,
                caption: "Hollow Knight",
                isSpoiler: false,
                alreadyImported: true,
                gameId: 1029,
                gameName: "Hollow Knight",
                gameCoverUrl:
                    "https://images.igdb.com/igdb/image/upload/t_cover_big/co1.jpg",
                capturedAt: new Date("2023-08-19T14:22:01.000Z"),
                playtimeMinutes: 60,
                achievementName: null,
            });
            expect(repositories.capture.find).toHaveBeenCalledWith({
                select: { externalId: true },
                where: {
                    profileUserId: "user-1",
                    source: CaptureSource.STEAM_PUBLIC,
                    externalId: In(["123456789"]),
                },
            });
        });

        it("round-trips the synthesized filename through the upload detector", () => {
            const parsed = new CapturesImageService().parseFilenameMetadata(
                "367520_20230819142201_1.jpg",
            );

            expect(parsed).toMatchObject({
                steamAppId: 367520,
                platformLabel: "PC · Steam",
                capturedAt: new Date("2023-08-19T14:22:01.000Z"),
                detectionMethod: "steam_filename",
            });
        });

        it("explains the public-only caveat when a page has no items", async () => {
            connectSteam();
            steamSyncService.getPublicScreenshots.mockResolvedValue({
                total: 0,
                items: [],
            });

            const result = await service.getSteamImportPreview("user-1", {
                page: 1,
            });

            expect(result.items).toEqual([]);
            expect(result.hasNextPage).toBe(false);
            expect(result.message).toContain("set to Public");
            expect(result.message).toContain("Steam screenshots folder");
        });

        it("maps a Steam failure to a 503", async () => {
            connectSteam();
            steamSyncService.getPublicScreenshots.mockRejectedValue(
                new Error("steam down"),
            );

            const error = await service
                .getSteamImportPreview("user-1", { page: 1 })
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(ServiceUnavailableException);
            expect((error as HttpException).getStatus()).toBe(503);
        });
    });

    describe("import upload dedupe", () => {
        it("rejects an externalId on a non-Steam source before touching storage", async () => {
            const error = await service
                .upload("user-1", uploadedFile(), {
                    externalId: "123456789",
                } as UploadCaptureBodyDto)
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(BadRequestException);
            expect((error as HttpException).getStatus()).toBe(400);
            expect(repositories.capture.findOne).not.toHaveBeenCalled();
            expect(imageService.processUpload).not.toHaveBeenCalled();
        });

        it("returns 409 before quota or transcoding when the item was imported", async () => {
            repositories.capture.findOne.mockResolvedValue(
                captureMock({ externalId: "123456789" }),
            );

            const error = await service
                .upload("user-1", uploadedFile(), {
                    externalId: "123456789",
                    source: CaptureSource.STEAM_PUBLIC,
                } as UploadCaptureBodyDto)
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getStatus()).toBe(409);
            expect((error as HttpException).getResponse()).toMatchObject({
                statusCode: 409,
                code: "CAPTURE_ALREADY_IMPORTED",
            });
            expect(repositories.capture.findOne).toHaveBeenCalledWith({
                where: {
                    profileUserId: "user-1",
                    source: CaptureSource.STEAM_PUBLIC,
                    externalId: "123456789",
                },
            });
            expect(imageService.processUpload).not.toHaveBeenCalled();
            expect(uploadService.saveBuffer).not.toHaveBeenCalled();
        });

        it("deletes the staged object and returns 409 on a concurrent duplicate insert", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();
            repositories.capture.save.mockRejectedValueOnce(
                new QueryFailedError("INSERT", [], {
                    code: "ER_DUP_ENTRY",
                } as unknown as Error),
            );

            const error = await service
                .upload("user-1", uploadedFile(), {
                    externalId: "123456789",
                    source: CaptureSource.STEAM_PUBLIC,
                } as UploadCaptureBodyDto)
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getStatus()).toBe(409);
            expect((error as HttpException).getResponse()).toMatchObject({
                code: "CAPTURE_ALREADY_IMPORTED",
            });
            expect(uploadService.delete).toHaveBeenCalledWith("staged.png");
            expect(captureProcessingQueue.enqueue).not.toHaveBeenCalled();
        });

        it("stores the externalId on a successful Steam import", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const result = await service.upload("user-1", uploadedFile(), {
                externalId: "123456789",
                source: CaptureSource.STEAM_PUBLIC,
            } as UploadCaptureBodyDto);

            expect(repositories.capture.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    externalId: "123456789",
                    source: CaptureSource.STEAM_PUBLIC,
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                }),
            );
            expect(result.id).toBe("capture-1");
        });
    });

    describe("async upload", () => {
        it("reserves the original size and enqueues the processing job under the user lock", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const result = await service.upload(
                "user-1",
                uploadedFile({ size: 2048 }),
                {} as UploadCaptureBodyDto,
            );

            expect(repositories.capture.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    profileUserId: "user-1",
                    storageKey: null,
                    stagingStorageKey: "staged.png",
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                    sizeBytes: 2048,
                    width: 1920,
                    height: 1080,
                    originalFormat: "PNG",
                    mimeType: "image/png",
                    palette: [],
                }),
            );
            expect(queryRunner.query).toHaveBeenCalledWith(
                "SELECT GET_LOCK(?, ?) AS acquired",
                ["capture-upload:user-1", 10],
            );
            expect(queryRunner.query).toHaveBeenCalledWith(
                "SELECT RELEASE_LOCK(?)",
                ["capture-upload:user-1"],
            );
            expect(captureProcessingQueue.enqueue).toHaveBeenCalledWith(
                "capture-1",
                false,
            );
            expect(result).toEqual({
                id: "capture-1",
                processingStatus: "processing",
                originalFilename: "HollowKnight_20260101120000.png",
                sizeBytes: 2048,
            });
        });

        it("keeps an upload made for a post private, even when the client asks for public", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            await service.upload("user-1", uploadedFile(), {
                forPost: true,
                visibility: CaptureVisibility.PUBLIC,
            } as UploadCaptureBodyDto);

            expect(repositories.capture.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    visibility: CaptureVisibility.PRIVATE,
                    visibilityOutsidePost: CaptureVisibility.PRIVATE,
                }),
            );
        });

        it("truncates an overlong filename with path components and keeps its extension", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();
            const longName = `C:\\Users\\Camera/DCFIM\\100CANON/${"a".repeat(300)}.png`;

            const result = await service.upload(
                "user-1",
                uploadedFile({ originalname: longName }),
                {} as UploadCaptureBodyDto,
            );

            const expectedFilename = `${"a".repeat(251)}.png`;
            expect(repositories.capture.create).toHaveBeenCalledWith(
                expect.objectContaining({ originalFilename: expectedFilename }),
            );
            expect(result.originalFilename).toBe(expectedFilename);
            expect(uploadService.delete).not.toHaveBeenCalledWith("staged.png");
        });

        it("does not split surrogate pairs when truncating an overlong filename", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const result = await service.upload(
                "user-1",
                uploadedFile({
                    originalname: `${"😀".repeat(300)}.png`,
                }),
                {} as UploadCaptureBodyDto,
            );

            expect(result.originalFilename).toBe(`${"😀".repeat(125)}.png`);
        });

        it("stores null for a path-only filename", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const result = await service.upload(
                "user-1",
                uploadedFile({ originalname: "C:\\Users\\camera\\" }),
                {} as UploadCaptureBodyDto,
            );

            expect(result.originalFilename).toBeNull();
        });

        it("truncates an overlong filename with a very long dot suffix", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const result = await service.upload(
                "user-1",
                uploadedFile({
                    originalname: `${"c".repeat(300)}.verylongextension`,
                }),
                {} as UploadCaptureBodyDto,
            );

            expect(result.originalFilename).toBe("c".repeat(255));
        });

        it("strips path prefixes from a normal filename", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const result = await service.upload(
                "user-1",
                uploadedFile({
                    originalname:
                        "C:\\Users\\rook\\Pictures\\HollowKnight_20260101120000.png",
                }),
                {} as UploadCaptureBodyDto,
            );

            expect(result.originalFilename).toBe(
                "HollowKnight_20260101120000.png",
            );
        });

        it("truncates an overlong filename without an extension", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const result = await service.upload(
                "user-1",
                uploadedFile({ originalname: "b".repeat(400) }),
                {} as UploadCaptureBodyDto,
            );

            expect(result.originalFilename).toBe("b".repeat(255));
        });

        it("trims whitespace around the basename and treats whitespace-only names as empty", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const padded = await service.upload(
                "user-1",
                uploadedFile({
                    originalname: "  C:\\Users\\camera\\  my shot.png  ",
                }),
                {} as UploadCaptureBodyDto,
            );
            expect(padded.originalFilename).toBe("my shot.png");
            expect(repositories.capture.create).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    originalFilename: "my shot.png",
                }),
            );

            const blank = await service.upload(
                "user-1",
                uploadedFile({ originalname: "   " }),
                {} as UploadCaptureBodyDto,
            );
            expect(blank.originalFilename).toBeNull();
            expect(repositories.capture.create).toHaveBeenLastCalledWith(
                expect.objectContaining({ originalFilename: null }),
            );
        });

        it.each([
            ["null", null],
            ["undefined", undefined],
            ["empty", ""],
        ])("stores null when originalname is %s", async (_label, value) => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const result = await service.upload(
                "user-1",
                uploadedFile({
                    originalname: value as unknown as string,
                }),
                {} as UploadCaptureBodyDto,
            );

            expect(result.originalFilename).toBeNull();
            expect(repositories.capture.create).toHaveBeenCalledWith(
                expect.objectContaining({ originalFilename: null }),
            );
        });

        it("preserves a filename exactly at the 255-character limit", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();
            const exact = `${"d".repeat(251)}.png`;

            const result = await service.upload(
                "user-1",
                uploadedFile({ originalname: exact }),
                {} as UploadCaptureBodyDto,
            );

            expect(exact).toHaveLength(255);
            expect(result.originalFilename).toBe(exact);
        });

        it("truncates 256-character names with and without an extension to 255", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const withExtension = `${"e".repeat(252)}.png`;
            expect(withExtension).toHaveLength(256);
            const truncatedWithExtension = await service.upload(
                "user-1",
                uploadedFile({ originalname: withExtension }),
                {} as UploadCaptureBodyDto,
            );
            expect(truncatedWithExtension.originalFilename).toBe(
                `${"e".repeat(251)}.png`,
            );

            const withoutExtension = "f".repeat(256);
            const truncatedWithoutExtension = await service.upload(
                "user-1",
                uploadedFile({ originalname: withoutExtension }),
                {} as UploadCaptureBodyDto,
            );
            expect(truncatedWithoutExtension.originalFilename).toBe(
                "f".repeat(255),
            );
        });

        it("preserves a 16-character extension and ignores a 17-character suffix", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            const extension16 = ".123456789012345";
            expect(extension16).toHaveLength(16);
            const kept = await service.upload(
                "user-1",
                uploadedFile({
                    originalname: `${"g".repeat(300)}${extension16}`,
                }),
                {} as UploadCaptureBodyDto,
            );
            expect(kept.originalFilename).toBe(
                `${"g".repeat(239)}${extension16}`,
            );

            const suffix17 = ".1234567890123456";
            expect(suffix17).toHaveLength(17);
            const dropped = await service.upload(
                "user-1",
                uploadedFile({
                    originalname: `${"h".repeat(300)}${suffix17}`,
                }),
                {} as UploadCaptureBodyDto,
            );
            expect(dropped.originalFilename).toBe("h".repeat(255));
        });

        it("passes pinToShowcase to the worker instead of pinning inline", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            await service.upload("user-1", uploadedFile(), {
                pinToShowcase: true,
            } as UploadCaptureBodyDto);

            expect(repositories.capture.create).toHaveBeenCalledWith(
                expect.objectContaining({ pinToShowcase: true }),
            );
            expect(captureProcessingQueue.enqueue).toHaveBeenCalledWith(
                "capture-1",
                true,
            );
            expect(repositories.showcase.save).not.toHaveBeenCalled();
        });

        it("reuses the lock connection for every locked query", async () => {
            const lockedCapture = repositoryMock();
            lockedCapture.createQueryBuilder.mockReturnValue(quotaQuery(0, 0));
            lockedCapture.count.mockResolvedValue(0);
            lockedCapture.create.mockImplementation((value: unknown) => value);
            lockedCapture.save.mockImplementation(async (value: any) => ({
                ...value,
                id: "capture-1",
            }));
            for (let index = 0; index < 4; index++) {
                manager.getRepository.mockImplementationOnce(
                    (entity: unknown) => {
                        if (entity === Capture) return lockedCapture;
                        throw new Error("Unexpected repository in test");
                    },
                );
            }
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();

            await service.upload("user-1", uploadedFile(), {
                pinToShowcase: false,
            } as UploadCaptureBodyDto);

            expect(lockedCapture.createQueryBuilder).toHaveBeenCalledTimes(1);
            expect(lockedCapture.count).toHaveBeenCalledTimes(2);
            expect(lockedCapture.save).toHaveBeenCalledTimes(1);
            expect(repositories.capture.save).not.toHaveBeenCalled();
        });

        it("accepts the committed upload when dispatch fails and leaves the row recoverable", async () => {
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaQuery(0, 0),
            );
            stagedUpload();
            captureProcessingQueue.enqueue.mockRejectedValueOnce(
                new Error("redis down"),
            );

            const result = await service.upload(
                "user-1",
                uploadedFile(),
                {} as UploadCaptureBodyDto,
            );

            expect(result.id).toBe("capture-1");
            expect(uploadService.delete).not.toHaveBeenCalledWith("staged.png");
        });

        it("releases the lock and drops the staged object when the locked quota check fails", async () => {
            const quotaBuilder = quotaQuery(0, 0);
            quotaBuilder.getRawOne
                .mockResolvedValueOnce({ usedBytes: "0", totalCaptures: "0" })
                .mockResolvedValueOnce({
                    usedBytes: String(CAPTURE_FREE_QUOTA_BYTES),
                    totalCaptures: "1",
                });
            repositories.capture.createQueryBuilder.mockReturnValue(
                quotaBuilder,
            );
            stagedUpload();

            const error = await service
                .upload(
                    "user-1",
                    uploadedFile({ size: 100 }),
                    {} as UploadCaptureBodyDto,
                )
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(HttpException);
            expect((error as HttpException).getResponse()).toMatchObject({
                code: "CAPTURE_QUOTA_EXCEEDED",
            });
            expect(queryRunner.query).toHaveBeenCalledWith(
                "SELECT RELEASE_LOCK(?)",
                ["capture-upload:user-1"],
            );
            expect(uploadService.delete).toHaveBeenCalledWith("staged.png");
            expect(repositories.capture.save).not.toHaveBeenCalled();
        });
    });

    describe("capture processing", () => {
        const processingCapture = (overrides: Partial<Capture> = {}) =>
            captureMock({
                id: "capture-1",
                processingStatus: CaptureProcessingStatus.PROCESSING,
                processingError: null,
                storageKey: null,
                previewStorageKey: null,
                stagingStorageKey: "staged.png",
                mimeType: "image/png",
                sizeBytes: 2048,
                palette: [],
                caption: "Uma legenda",
                gameId: 1,
                ...overrides,
            });
        const processedWithPreview = () => ({
            ...processedImage(),
            previewBuffer: Buffer.from("preview"),
        });
        const job = (attemptsMade = 0) => ({
            attemptsMade,
            opts: { attempts: 3 },
        });
        const updateBuilder = () => {
            const builder = queryBuilderMock();
            builder.execute.mockResolvedValue({ affected: 1 });
            repositories.capture.createQueryBuilder.mockReturnValue(builder);
            return builder;
        };

        it("publishes the rendition and runs the deferred side effects", async () => {
            repositories.capture.findOne.mockResolvedValue(
                processingCapture({ pinToShowcase: true }),
            );
            repositories.playtime.find.mockResolvedValue([
                { totalPlaytimeSeconds: 3600, source: "steam" },
            ]);
            imageService.processUpload.mockResolvedValue(
                processedWithPreview(),
            );
            uploadService.saveBuffer
                .mockResolvedValueOnce({
                    fileNameWithExtension: "rendition.webp",
                    fileName: "rendition",
                    fileExt: "webp",
                })
                .mockResolvedValueOnce({
                    fileNameWithExtension: "preview.jpg",
                    fileName: "preview",
                    fileExt: "jpg",
                });
            const builder = updateBuilder();

            await service.processCaptureJob(
                { captureId: "capture-1", pinToShowcase: true },
                job(),
            );

            expect(imageService.processUpload).toHaveBeenCalledWith(
                Buffer.from("original"),
                "image/png",
                false,
            );
            expect(builder.set).toHaveBeenCalledWith(
                expect.objectContaining({
                    processingStatus: CaptureProcessingStatus.READY,
                    processingError: null,
                    storageKey: "rendition.webp",
                    previewStorageKey: "preview.jpg",
                    stagingStorageKey: null,
                    sizeBytes: 1024,
                    originalFormat: "PNG",
                    playtimeMinutesAtCapture: 60,
                    playtimeSource: "steam",
                }),
            );
            expect(builder.where).toHaveBeenCalledWith(
                "id = :id AND processingStatus = :processingStatus",
                {
                    id: "capture-1",
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                },
            );
            expect(uploadService.delete).toHaveBeenCalledWith("staged.png");
            expect(contentTranslationQueue.enqueue).toHaveBeenCalledWith(
                ContentTranslationSourceType.CAPTURE_CAPTION,
                "capture-1",
            );
            expect(repositories.showcase.save).toHaveBeenCalled();
        });

        it("deletes both uploaded renditions when the row was deleted meanwhile", async () => {
            repositories.capture.findOne.mockResolvedValue(processingCapture());
            repositories.playtime.find.mockResolvedValue([]);
            imageService.processUpload.mockResolvedValue(
                processedWithPreview(),
            );
            uploadService.saveBuffer
                .mockResolvedValueOnce({
                    fileNameWithExtension: "rendition.webp",
                    fileName: "rendition",
                    fileExt: "webp",
                })
                .mockResolvedValueOnce({
                    fileNameWithExtension: "preview.jpg",
                    fileName: "preview",
                    fileExt: "jpg",
                });
            const builder = updateBuilder();
            builder.execute.mockResolvedValue({ affected: 0 });

            await service.processCaptureJob(
                { captureId: "capture-1", pinToShowcase: false },
                job(),
            );

            expect(uploadService.delete).toHaveBeenCalledWith("rendition.webp");
            expect(uploadService.delete).toHaveBeenCalledWith("preview.jpg");
            expect(uploadService.delete).not.toHaveBeenCalledWith("staged.png");
            expect(contentTranslationQueue.enqueue).not.toHaveBeenCalled();
            expect(repositories.capture.update).not.toHaveBeenCalled();
        });

        it("marks an undecodable image failed and does not retry it", async () => {
            repositories.capture.findOne.mockResolvedValue(processingCapture());
            imageService.processUpload.mockRejectedValue(
                new BadRequestException("Could not read the image."),
            );
            repositories.capture.update.mockResolvedValue({ affected: 1 });

            const error = await service
                .processCaptureJob(
                    { captureId: "capture-1", pinToShowcase: false },
                    job(),
                )
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(UnrecoverableError);
            expect(repositories.capture.update).toHaveBeenCalledWith(
                {
                    id: "capture-1",
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                },
                {
                    processingStatus: CaptureProcessingStatus.FAILED,
                    processingError: "invalid_image",
                    sizeBytes: 0,
                },
            );
            expect(uploadService.delete).toHaveBeenCalledWith("staged.png");
            expect(repositories.capture.update).toHaveBeenCalledWith(
                {
                    id: "capture-1",
                    stagingStorageKey: "staged.png",
                },
                { stagingStorageKey: null },
            );
        });

        it("keeps the staging key when the failed row's object cannot be deleted", async () => {
            repositories.capture.findOne.mockResolvedValue(processingCapture());
            imageService.processUpload.mockRejectedValue(
                new BadRequestException("Could not read the image."),
            );
            repositories.capture.update.mockResolvedValue({ affected: 1 });
            uploadService.delete.mockRejectedValueOnce(new Error("s3 down"));

            await expect(
                service.processCaptureJob(
                    { captureId: "capture-1", pinToShowcase: false },
                    job(),
                ),
            ).rejects.toBeInstanceOf(UnrecoverableError);
            expect(repositories.capture.update).not.toHaveBeenCalledWith(
                expect.any(Object),
                { stagingStorageKey: null },
            );
        });

        it("marks a retryable failure failed on the last attempt only", async () => {
            repositories.capture.findOne.mockResolvedValue(processingCapture());
            repositories.playtime.find.mockResolvedValue([]);
            imageService.processUpload.mockRejectedValue(new Error("s3 down"));
            repositories.capture.update.mockResolvedValue({ affected: 1 });

            await expect(
                service.processCaptureJob(
                    { captureId: "capture-1", pinToShowcase: false },
                    job(1),
                ),
            ).rejects.toThrow("s3 down");
            expect(repositories.capture.update).not.toHaveBeenCalled();

            const error = await service
                .processCaptureJob(
                    { captureId: "capture-1", pinToShowcase: false },
                    job(2),
                )
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(Error);
            expect(repositories.capture.update).toHaveBeenCalledWith(
                expect.any(Object),
                expect.objectContaining({
                    processingStatus: CaptureProcessingStatus.FAILED,
                    processingError: "processing_failed",
                }),
            );
        });

        it("fails the row by id when the final lookup itself rejects", async () => {
            repositories.capture.findOne.mockRejectedValue(
                new Error("db down"),
            );
            repositories.capture.update.mockResolvedValue({ affected: 1 });

            await expect(
                service.processCaptureJob(
                    { captureId: "capture-1", pinToShowcase: false },
                    job(2),
                ),
            ).rejects.toThrow("db down");

            expect(repositories.capture.update).toHaveBeenCalledWith(
                {
                    id: "capture-1",
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                },
                {
                    processingStatus: CaptureProcessingStatus.FAILED,
                    processingError: "processing_failed",
                    sizeBytes: 0,
                },
            );
        });

        it("deletes renditions when a later step fails before publication", async () => {
            repositories.capture.findOne.mockResolvedValue(processingCapture());
            imageService.processUpload.mockResolvedValue(
                processedWithPreview(),
            );
            uploadService.saveBuffer
                .mockResolvedValueOnce({
                    fileNameWithExtension: "rendition.webp",
                    fileName: "rendition",
                    fileExt: "webp",
                })
                .mockResolvedValueOnce({
                    fileNameWithExtension: "preview.jpg",
                    fileName: "preview",
                    fileExt: "jpg",
                });
            repositories.playtime.find.mockRejectedValue(
                new Error("playtime db down"),
            );

            await expect(
                service.processCaptureJob(
                    { captureId: "capture-1", pinToShowcase: false },
                    job(),
                ),
            ).rejects.toThrow("playtime db down");

            expect(uploadService.delete).toHaveBeenCalledWith("rendition.webp");
            expect(uploadService.delete).toHaveBeenCalledWith("preview.jpg");
        });

        it("finishes a deferred showcase pin when retrying a ready row", async () => {
            repositories.capture.findOne.mockResolvedValue(
                processingCapture({
                    processingStatus: CaptureProcessingStatus.READY,
                    pinToShowcase: true,
                }),
            );

            await service.processCaptureJob(
                { captureId: "capture-1", pinToShowcase: false },
                job(),
            );

            expect(imageService.processUpload).not.toHaveBeenCalled();
            expect(repositories.showcase.save).toHaveBeenCalled();
            expect(repositories.capture.update).toHaveBeenCalledWith(
                { id: "capture-1", pinToShowcase: true },
                { pinToShowcase: false },
            );
        });

        it("returns the processing panel shape with capped lists and true totals", async () => {
            const processing = processingCapture({ id: "processing-1" });
            const failed = processingCapture({
                id: "failed-1",
                processingStatus: CaptureProcessingStatus.FAILED,
                processingError: "processing_failed",
                stagingStorageKey: null,
            });
            repositories.capture.find.mockImplementation(
                async (options?: {
                    where?: { processingStatus?: CaptureProcessingStatus };
                }) =>
                    options?.where?.processingStatus ===
                    CaptureProcessingStatus.PROCESSING
                        ? [processing]
                        : [failed],
            );
            mockCounts({ processing: 1, failed: 2 });

            const result = await service.getProcessingStatus("user-1");

            expect(result).toEqual({
                processing: [
                    {
                        id: "processing-1",
                        originalFilename: "file.png",
                        gameId: 1,
                        processingStatus: "processing",
                        processingError: null,
                        createdAt: NOW,
                    },
                ],
                failed: [
                    {
                        id: "failed-1",
                        originalFilename: "file.png",
                        gameId: 1,
                        processingStatus: "failed",
                        processingError: "processing_failed",
                        createdAt: NOW,
                    },
                ],
                processingCount: 1,
                failedCount: 2,
                maxProcessing: 30,
            });
            expect(repositories.capture.find).toHaveBeenCalledWith(
                expect.objectContaining({
                    order: { createdAt: "DESC" },
                    take: 200,
                }),
            );
        });

        it("sweeper re-enqueues stale jobs, fails stuck rows and purges cleanup references", async () => {
            const stale = processingCapture({
                id: "stale",
                createdAt: new Date(Date.now() - 20 * 60 * 1000),
            });
            const stuck = processingCapture({
                id: "stuck",
                createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
            });
            const expired = processingCapture({
                id: "expired",
                processingStatus: CaptureProcessingStatus.FAILED,
                processingError: "processing_failed",
                createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
                stagingStorageKey: "failed.png",
            });
            repositories.capture.find.mockImplementation(
                async (options?: {
                    where?: { processingStatus?: CaptureProcessingStatus };
                }) =>
                    options?.where?.processingStatus ===
                    CaptureProcessingStatus.FAILED
                        ? [expired]
                        : [stuck, stale],
            );
            repositories.capture.update.mockResolvedValue({ affected: 1 });
            captureProcessingQueue.hasLiveJob.mockResolvedValue(false);

            await service.sweepCaptureProcessing();

            expect(captureProcessingQueue.enqueue).toHaveBeenCalledWith(
                "stale",
                false,
            );
            expect(captureProcessingQueue.enqueue).not.toHaveBeenCalledWith(
                "stuck",
                false,
            );
            expect(repositories.capture.update).toHaveBeenCalledWith(
                {
                    id: "stuck",
                    processingStatus: CaptureProcessingStatus.PROCESSING,
                },
                expect.objectContaining({
                    processingStatus: CaptureProcessingStatus.FAILED,
                    processingError: "processing_failed",
                }),
            );
            expect(uploadService.delete).toHaveBeenCalledWith("failed.png");
            expect(repositories.capture.delete).toHaveBeenCalledWith({
                id: In(["expired"]),
            });
        });

        it("keeps an expired failed row until its staging object is deleted", async () => {
            const expired = processingCapture({
                id: "expired",
                processingStatus: CaptureProcessingStatus.FAILED,
                processingError: "processing_failed",
                createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
                stagingStorageKey: "failed.png",
            });
            repositories.capture.find.mockImplementation(
                async (options?: {
                    where?: { processingStatus?: CaptureProcessingStatus };
                }) =>
                    options?.where?.processingStatus ===
                    CaptureProcessingStatus.FAILED
                        ? [expired]
                        : [],
            );
            uploadService.delete.mockRejectedValueOnce(new Error("s3 down"));

            await service.sweepCaptureProcessing();

            expect(repositories.capture.delete).not.toHaveBeenCalled();
        });
    });

    describe("translation enqueue", () => {
        it("enqueues an edited caption and skips clearing or repeating it", async () => {
            let stored = { caption: "Antiga" as string | null };
            repositories.capture.findOne.mockImplementation(async () =>
                captureMock(stored),
            );
            repositories.capture.update.mockImplementation(
                async (_where: unknown, changes: typeof stored) => {
                    stored = { ...stored, ...changes };
                    return { affected: 1 };
                },
            );
            repositories.profile.find.mockResolvedValue([
                profileMock("author-1"),
            ]);

            await service.update("author-1", "capture-1", {
                caption: "Nova",
            });
            expect(contentTranslationQueue.enqueue).toHaveBeenCalledWith(
                ContentTranslationSourceType.CAPTURE_CAPTION,
                "capture-1",
            );

            contentTranslationQueue.enqueue.mockClear();
            stored = { caption: "Antiga" };
            await service.update("author-1", "capture-1", {
                caption: "Antiga",
            });
            expect(contentTranslationQueue.enqueue).not.toHaveBeenCalled();

            contentTranslationQueue.enqueue.mockClear();
            await service.update("author-1", "capture-1", { caption: "  " });
            expect(contentTranslationQueue.enqueue).not.toHaveBeenCalled();
        });
    });

    describe("batched visibility for translations", () => {
        it("keeps public and owned captures and followers-only ones for followers", async () => {
            repositories.capture.find.mockResolvedValue([
                captureMock({
                    id: "public",
                    profileUserId: "owner",
                    visibility: CaptureVisibility.PUBLIC,
                }),
                captureMock({
                    id: "followers",
                    profileUserId: "owner",
                    visibility: CaptureVisibility.FOLLOWERS,
                }),
                captureMock({
                    id: "private",
                    profileUserId: "owner",
                    visibility: CaptureVisibility.PRIVATE,
                }),
                captureMock({
                    id: "owned",
                    profileUserId: "viewer",
                    visibility: CaptureVisibility.PRIVATE,
                }),
            ]);
            const ids = ["public", "followers", "private", "owned"];

            await expect(
                service.filterVisibleCaptureIds("viewer", ids),
            ).resolves.toEqual(["public", "owned"]);
            await expect(
                service.filterVisibleCaptureIds(undefined, ids),
            ).resolves.toEqual(["public"]);

            repositories.follow.find.mockResolvedValue([
                { followedUserId: "owner" },
            ]);
            await expect(
                service.filterVisibleCaptureIds("viewer", ids),
            ).resolves.toEqual(["public", "followers", "owned"]);
        });

        it("derives comment visibility from the comment's capture", async () => {
            const builder = queryBuilderMock();
            builder.getRawMany.mockResolvedValue([
                { id: "public", profileUserId: "owner", visibility: "public" },
                {
                    id: "followers",
                    profileUserId: "owner",
                    visibility: "followers",
                },
                {
                    id: "private",
                    profileUserId: "owner",
                    visibility: "private",
                },
            ]);
            repositories.comment.createQueryBuilder.mockReturnValue(builder);
            const ids = ["public", "followers", "private"];

            await expect(
                service.filterVisibleCommentIds("viewer", ids),
            ).resolves.toEqual(["public"]);

            repositories.follow.find.mockResolvedValue([
                { followedUserId: "owner" },
            ]);
            await expect(
                service.filterVisibleCommentIds("viewer", ids),
            ).resolves.toEqual(["public", "followers"]);
        });
    });
});
