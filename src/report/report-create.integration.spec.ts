import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import {
    createLibraryAccessService,
    createNotificationTestDataSource,
} from "../../test/notifications/notification-test-harness";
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
import { ReportCategory, ReportSourceType } from "./report.constants";
import { Report } from "./entity/report.entity";
import { ReportService } from "./report.service";

describe("ReportService.create", () => {
    let source: DataSource;
    let service: ReportService;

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
    });

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
    });

    async function createProfile() {
        const userId = randomUUID();
        await source.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [userId, `user_${userId.slice(0, 8)}`],
        );
        return userId;
    }

    async function createPost(authorId: string) {
        const id = randomUUID();
        await source.query(
            "INSERT INTO post (id, profileUserId, gameId, content) VALUES (?, ?, 1, 'Post body')",
            [id, authorId],
        );
        return id;
    }

    async function createCapture(
        authorId: string,
        visibility = CaptureVisibility.PUBLIC,
    ) {
        const id = randomUUID();
        await source.getRepository(Capture).save(
            source.getRepository(Capture).create({
                id,
                profileUserId: authorId,
                storageKey: `create-${id}.webp`,
                originalFormat: "PNG",
                mimeType: "image/webp",
                sizeBytes: 1024,
                width: 1920,
                height: 1080,
                caption: "Shot",
                moments: [],
                palette: ["#112233"],
                visibility,
            }),
        );
        return id;
    }

    const report = (userId: string, sourceType: ReportSourceType, id: string) =>
        service.create(userId, {
            sourceType,
            sourceId: id,
            category: ReportCategory.Spam,
            reason: "reported",
        });

    it.each(Object.values(ReportSourceType))(
        "returns 404 for a missing %s target",
        async (sourceType) => {
            const reporterId = await createProfile();

            await expect(
                report(reporterId, sourceType, randomUUID()),
            ).rejects.toMatchObject({ status: 404 });
            expect(
                await source.getRepository(Report).countBy({
                    profileUserId: reporterId,
                }),
            ).toBe(0);
        },
    );

    it("returns 404 for a capture the reporter cannot see", async () => {
        const authorId = await createProfile();
        const reporterId = await createProfile();
        const captureId = await createCapture(
            authorId,
            CaptureVisibility.PRIVATE,
        );

        await expect(
            report(reporterId, ReportSourceType.CAPTURE, captureId),
        ).rejects.toMatchObject({ status: 404 });
        expect(
            await source.getRepository(Report).countBy({
                profileUserId: reporterId,
            }),
        ).toBe(0);
    });

    it("returns 400 for the reporter's own content", async () => {
        const authorId = await createProfile();
        const postId = await createPost(authorId);

        await expect(
            report(authorId, ReportSourceType.POST, postId),
        ).rejects.toMatchObject({ status: 400 });
        await expect(
            report(authorId, ReportSourceType.PROFILE, authorId),
        ).rejects.toMatchObject({ status: 400 });
        expect(
            await source.getRepository(Report).countBy({
                profileUserId: authorId,
            }),
        ).toBe(0);
    });

    it("returns 400 for an unknown source type", async () => {
        const reporterId = await createProfile();

        await expect(
            service.create(reporterId, {
                sourceType: "unknown" as ReportSourceType,
                sourceId: randomUUID(),
                category: ReportCategory.Spam,
            }),
        ).rejects.toMatchObject({ status: 400 });
    });

    it("stores the target id, author and snapshot", async () => {
        const authorId = await createProfile();
        const reporterId = await createProfile();
        const postId = await createPost(authorId);

        await report(reporterId, ReportSourceType.POST, postId);

        const stored = await source
            .getRepository(Report)
            .findOneByOrFail({ profileUserId: reporterId });
        expect(stored).toMatchObject({
            sourceType: ReportSourceType.POST,
            targetId: postId,
            targetProfileUserId: authorId,
            targetSnapshot: { text: "Post body", gameId: 1 },
            category: ReportCategory.Spam,
            reason: "reported",
            isClosed: false,
        });
    });

    it("stores one open report per user and target, and allows a new one after a decision", async () => {
        const authorId = await createProfile();
        const reporterId = await createProfile();
        const postId = await createPost(authorId);

        await report(reporterId, ReportSourceType.POST, postId);
        await report(reporterId, ReportSourceType.POST, postId);

        const reports = source.getRepository(Report);
        const first = await reports.findBy({
            profileUserId: reporterId,
            targetId: postId,
        });
        expect(first).toHaveLength(1);

        await reports.update({ id: first[0].id }, { isClosed: true });
        await report(reporterId, ReportSourceType.POST, postId);

        expect(
            await reports.countBy({
                profileUserId: reporterId,
                targetId: postId,
                isClosed: false,
            }),
        ).toBe(1);
        expect(
            await reports.countBy({
                profileUserId: reporterId,
                targetId: postId,
            }),
        ).toBe(2);
    });
});
