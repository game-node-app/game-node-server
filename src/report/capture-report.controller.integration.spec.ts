import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { ValidationPipe, VersioningType } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { DataSource } from "typeorm";
import {
    createLibraryAccessService,
    createNotificationTestDataSource,
} from "../../test/notifications/notification-test-harness";
import { AuthService } from "../auth/auth.service";
import { BillingService } from "../billing/billing.service";
import { CaptureVisibility } from "../captures/captures.constants";
import { CapturesImageService } from "../captures/captures-image.service";
import { CapturesService } from "../captures/captures.service";
import { CaptureAlbumItem } from "../captures/entities/capture-album-item.entity";
import { CaptureAlbum } from "../captures/entities/capture-album.entity";
import { CaptureComment } from "../captures/entities/capture-comment.entity";
import { CaptureLike } from "../captures/entities/capture-like.entity";
import { CaptureSave } from "../captures/entities/capture-save.entity";
import { CaptureShowcase } from "../captures/entities/capture-showcase.entity";
import { CaptureSpoilerVote } from "../captures/entities/capture-spoiler-vote.entity";
import { Capture } from "../captures/entities/capture.entity";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { CommentService } from "../comment/comment.service";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { NotificationEvent } from "../notifications/entity/notification-event.entity";
import { NotificationInbox } from "../notifications/entity/notification-inbox.entity";
import { NotificationsLifecycleService } from "../notifications/notifications-lifecycle.service";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Profile } from "../profile/entities/profile.entity";
import { ProfileVideo } from "../profile/entities/profile-video.entity";
import { ProfileService } from "../profile/profile.service";
import { PostsService } from "../posts/posts.service";
import { Post } from "../posts/entity/post.entity";
import { ReviewsService } from "../reviews/reviews.service";
import { Review } from "../reviews/entities/review.entity";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import { CaptureReportController } from "./capture-report.controller";
import { Report } from "./entity/report.entity";
import { ReportSourceType } from "./report.constants";
import { ReportService } from "./report.service";
import type { INestApplication } from "@nestjs/common";

describe("POST /v1/captures/:id/report", () => {
    let source: DataSource;
    let service: ReportService;
    let app: INestApplication;
    let userId: string;

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        const queue = {
            register: jest.fn(),
            addTrackingJob: jest.fn(),
            enqueueEvaluation: jest.fn(),
        };
        const enqueue = { enqueue: jest.fn() };
        const lifecycle = new NotificationsLifecycleService(
            source.getRepository(NotificationInbox),
            source.getRepository(NotificationEvent),
            source,
        );
        const reviews = new ReviewsService(
            source.getRepository(Review),
            queue as any,
            { findOneByUserIdAndGameIdOrFail: async () => null } as any,
            queue as any,
            { registerLevelExpIncreaseActivity: jest.fn() } as any,
            enqueue as any,
            lifecycle,
            queue as any,
        );
        const posts = new PostsService(
            source.getRepository(Post) as any,
            {} as any,
            queue as any,
            enqueue as any,
            lifecycle,
        );
        const comments = new CommentService(
            source,
            createLibraryAccessService(source),
            enqueue as any,
            lifecycle,
        );
        const captures = new CapturesService(
            source.getRepository(Capture),
            source.getRepository(CaptureLike),
            source.getRepository(CaptureSave),
            source.getRepository(CaptureComment),
            source.getRepository(CaptureSpoilerVote),
            source.getRepository(CaptureShowcase),
            source.getRepository(CaptureAlbum),
            source.getRepository(CaptureAlbumItem),
            source.getRepository(Profile),
            source.getRepository(Game),
            source.getRepository(GameExternalGame),
            source.getRepository(UserPlaytime),
            source.getRepository(UserFollow),
            source.getRepository(CollectionEntry),
            source.getRepository(UserConnection),
            source,
            { delete: jest.fn() } as unknown as UploadService,
            new CapturesImageService(),
            {
                getPublicScreenshots: async () => ({ total: 0, items: [] }),
            } as unknown as SteamSyncService,
            {
                isSupporter: async () => false,
                findSupporterUserIdsIn: async () => new Set<string>(),
            } as unknown as BillingService,
            enqueue as unknown as ContentTranslationQueueService,
            {} as never,
        );
        const profiles = new ProfileService(
            source.getRepository(Profile),
            source.getRepository(ProfileVideo),
            {} as any,
            {} as any,
            enqueue as any,
            lifecycle,
        );

        service = new ReportService(
            source.getRepository(Report),
            reviews,
            posts,
            comments,
            captures,
            profiles,
            source,
            {} as any,
        );

        userId = randomUUID();
        await source.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [userId, `reporter_${userId.slice(0, 8)}`],
        );

        const moduleRef = await Test.createTestingModule({
            controllers: [CaptureReportController],
            providers: [
                { provide: ReportService, useValue: service },
                {
                    provide: AuthService,
                    useValue: {
                        getSession: async () => ({
                            user: { id: userId, role: "user" },
                        }),
                    },
                },
            ],
        }).compile();
        app = moduleRef.createNestApplication();
        app.enableVersioning({
            type: VersioningType.URI,
            defaultVersion: "1",
        });
        app.useGlobalPipes(
            new ValidationPipe({
                transform: true,
                transformOptions: { enableImplicitConversion: true },
            }),
        );
        await app.init();
    });

    afterAll(async () => {
        if (app) await app.close();
        if (source?.isInitialized) await source.destroy();
    });

    async function createCapture(authorId: string, isOwn: boolean) {
        const id = randomUUID();
        await source.getRepository(Capture).save(
            source.getRepository(Capture).create({
                id,
                profileUserId: isOwn ? userId : authorId,
                storageKey: `report-route-${id}.webp`,
                originalFormat: "PNG",
                mimeType: "image/webp",
                sizeBytes: 1024,
                width: 1920,
                height: 1080,
                caption: "Route shot",
                moments: [],
                palette: ["#112233"],
                visibility: CaptureVisibility.PUBLIC,
            }),
        );
        return id;
    }

    it("keeps the path, body and response, and files the report into the queue", async () => {
        const authorId = randomUUID();
        await source.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [authorId, `author_${authorId.slice(0, 8)}`],
        );
        const captureId = await createCapture(authorId, false);

        const response = await request(app.getHttpServer())
            .post(`/v1/captures/${captureId}/report`)
            .send({ category: "sensitive", reason: "  Shocking  " });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ reported: true });
        const stored = await source
            .getRepository(Report)
            .findOneByOrFail({ targetId: captureId });
        expect(stored).toMatchObject({
            sourceType: ReportSourceType.CAPTURE,
            targetProfileUserId: authorId,
            profileUserId: userId,
            reason: "Shocking",
            isClosed: false,
            targetSnapshot: {
                text: "Route shot",
                images: [`report-route-${captureId}.webp`],
                gameId: null,
            },
        });

        const [queue] = await service.findAllByLatest({} as any);
        expect(queue.map((entry) => entry.targetId)).toContain(captureId);
    });

    it("keeps the own-capture refusal", async () => {
        const captureId = await createCapture(userId, true);

        const response = await request(app.getHttpServer())
            .post(`/v1/captures/${captureId}/report`)
            .send({ category: "sensitive" });

        expect(response.status).toBe(400);
    });

    it("continues to validate the body", async () => {
        const authorId = randomUUID();
        await source.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [authorId, `author_${authorId.slice(0, 8)}`],
        );
        const captureId = await createCapture(authorId, false);

        const response = await request(app.getHttpServer())
            .post(`/v1/captures/${captureId}/report`)
            .send({ category: "not-a-category" });

        expect(response.status).toBe(400);
    });
});
