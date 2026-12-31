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
import { toProfileSlug } from "../profile/profile-slug";
import { ProfileService } from "../profile/profile.service";
import { PostsService } from "../posts/posts.service";
import { Post } from "../posts/entity/post.entity";
import { ReviewsService } from "../reviews/reviews.service";
import { Review } from "../reviews/entities/review.entity";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import { ReportProfileField, ReportSourceType } from "./report.constants";
import { buildReportTargetHandlers } from "./report-target.handlers";

describe("report target handlers", () => {
    let source: DataSource;
    let handlers: ReturnType<typeof buildReportTargetHandlers>;

    const profileUpload = { delete: jest.fn() };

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
            queue as any,
            enqueue as any,
            {} as any,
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
            profileUpload as any,
            enqueue as any,
            lifecycle,
        );

        handlers = buildReportTargetHandlers({
            dataSource: source,
            reviewsService: reviews,
            postsService: posts,
            commentService: comments,
            capturesService: captures,
            profileService: profiles,
        });
    });

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
    });

    async function createProfile(options?: {
        bio?: string;
        avatarKey?: string;
        bannerKey?: string;
    }) {
        const userId = randomUUID();
        await source.query(
            "INSERT INTO profile (userId, username, bio) VALUES (?, ?, ?)",
            [userId, `user_${userId.slice(0, 8)}`, options?.bio ?? null],
        );
        for (const [column, table, key] of [
            ["avatarId", "profile_avatar", options?.avatarKey],
            ["bannerId", "profile_banner", options?.bannerKey],
        ] as const) {
            if (!key) continue;
            const [filename, extension] = key.split(".");
            const result = await source.query(
                `INSERT INTO ${table} (mimetype, extension, size, filename, encoding) VALUES ('image/webp', ?, 1, ?, '7bit')`,
                [extension, filename],
            );
            await source.query(
                `UPDATE profile SET ${column} = ? WHERE userId = ?`,
                [result.insertId, userId],
            );
        }
        return userId;
    }

    async function createPost(authorId: string, content: string) {
        const id = randomUUID();
        await source.query(
            "INSERT INTO post (id, profileUserId, gameId, content) VALUES (?, ?, 1, ?)",
            [id, authorId, content],
        );
        return id;
    }

    async function createReview(authorId: string, content: string) {
        const id = randomUUID();
        const entryId = randomUUID();
        await source.query("INSERT INTO library (userId) VALUES (?)", [
            authorId,
        ]);
        await source.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, 1, ?, 'playing')",
            [entryId, authorId],
        );
        await source.query(
            "INSERT INTO review (id, content, rating, gameId, profileUserId, collectionEntryId) VALUES (?, ?, 4, 1, ?, ?)",
            [id, content, authorId, entryId],
        );
        return id;
    }

    async function createActivityWithPost(postId: string, authorId: string) {
        const id = randomUUID();
        await source.query(
            "INSERT INTO activity (id, type, profileUserId, postId) VALUES (?, 'POST', ?, ?)",
            [id, authorId, postId],
        );
        return id;
    }

    async function createComment(
        kind: "review" | "post" | "activity",
        rootId: string,
        authorId: string,
        content: string,
    ) {
        const id = randomUUID();
        await source.query(
            `INSERT INTO ${kind}_comment (id, profileUserId, ${kind}Id, content) VALUES (?, ?, ?, ?)`,
            [id, authorId, rootId, content],
        );
        return id;
    }

    async function createCapture(
        authorId: string,
        options?: { visibility?: CaptureVisibility },
    ) {
        const id = randomUUID();
        await source.getRepository(Capture).save(
            source.getRepository(Capture).create({
                id,
                profileUserId: authorId,
                gameId: 1,
                storageKey: `handler-${id}.webp`,
                originalFormat: "PNG",
                mimeType: "image/webp",
                sizeBytes: 1024,
                width: 1920,
                height: 1080,
                caption: "Reported shot",
                moments: [],
                palette: ["#112233"],
                visibility: options?.visibility ?? CaptureVisibility.PUBLIC,
            }),
        );
        return id;
    }

    it("returns the review author and snapshot", async () => {
        const authorId = await createProfile();
        const reviewId = await createReview(authorId, "<p>Review text</p>");

        const target = await handlers.review.find(reviewId);

        expect(target).toMatchObject({
            authorId,
            snapshot: { text: "<p>Review text</p>", gameId: 1 },
        });
        expect(typeof target?.snapshot.gameId).toBe("number");
    });

    it("returns the post author and snapshot", async () => {
        const authorId = await createProfile();
        const postId = await createPost(authorId, "<p>Post text</p>");

        expect(await handlers.post.find(postId)).toMatchObject({
            authorId,
            snapshot: { text: "<p>Post text</p>", gameId: 1 },
        });
    });

    it("treats a soft-deleted post as missing", async () => {
        const authorId = await createProfile();
        const postId = await createPost(authorId, "Deleted later");
        await source.query("UPDATE post SET deletedAt = NOW(3) WHERE id = ?", [
            postId,
        ]);

        expect(await handlers.post.find(postId)).toBeNull();
    });

    it("returns the profile username, bio and stored image keys", async () => {
        const userId = await createProfile({
            bio: "Profile bio",
            avatarKey: "avatar-file.webp",
            bannerKey: "banner-file.webp",
        });

        expect(await handlers.profile.find(userId)).toEqual({
            authorId: userId,
            snapshot: {
                text: "Profile bio",
                username: `user_${userId.slice(0, 8)}`,
                images: ["avatar-file.webp", "banner-file.webp"],
            },
        });
    });

    it("returns the capture owner, caption, stored key and game", async () => {
        const authorId = await createProfile();
        const captureId = await createCapture(authorId);

        expect(await handlers.capture.find(captureId)).toMatchObject({
            authorId,
            snapshot: {
                text: "Reported shot",
                images: [`handler-${captureId}.webp`],
                gameId: 1,
            },
        });
    });

    it("hides a capture from a viewer who cannot see it", async () => {
        const authorId = await createProfile();
        const viewerId = await createProfile();
        const captureId = await createCapture(authorId, {
            visibility: CaptureVisibility.PRIVATE,
        });

        expect(await handlers.capture.find(captureId, viewerId)).toBeNull();
        expect(await handlers.capture.find(captureId)).not.toBeNull();
    });

    it("returns capture comment text, root capture and game", async () => {
        const authorId = await createProfile();
        const captureId = await createCapture(authorId);
        const captureCommentId = randomUUID();
        await source.query(
            "INSERT INTO capture_comment (id, profileUserId, captureId, content) VALUES (?, ?, ?, ?)",
            [captureCommentId, authorId, captureId, "Capture comment"],
        );

        expect(await handlers.capture_comment.find(captureCommentId)).toEqual({
            authorId,
            snapshot: {
                text: "Capture comment",
                rootId: captureId,
                gameId: 1,
            },
        });
    });

    it("hides a capture comment with its capture from another viewer", async () => {
        const authorId = await createProfile();
        const viewerId = await createProfile();
        const captureId = await createCapture(authorId, {
            visibility: CaptureVisibility.PRIVATE,
        });
        const commentId = randomUUID();
        await source.query(
            "INSERT INTO capture_comment (id, profileUserId, captureId, content) VALUES (?, ?, ?, 'hidden')",
            [commentId, authorId, captureId],
        );

        expect(
            await handlers.capture_comment.find(commentId, viewerId),
        ).toBeNull();
        expect(await handlers.capture_comment.find(commentId)).not.toBeNull();
    });

    it("returns review comment text, root review and game", async () => {
        const authorId = await createProfile();
        const reviewId = await createReview(authorId, "Root review");
        const commentId = await createComment(
            "review",
            reviewId,
            authorId,
            "Review comment",
        );

        expect(await handlers.review_comment.find(commentId)).toEqual({
            authorId,
            snapshot: {
                text: "Review comment",
                rootId: reviewId,
                gameId: 1,
            },
        });
    });

    it("returns post comment text, root post and game", async () => {
        const authorId = await createProfile();
        const postId = await createPost(authorId, "Root post");
        const commentId = await createComment(
            "post",
            postId,
            authorId,
            "Post comment",
        );

        expect(await handlers.post_comment.find(commentId)).toEqual({
            authorId,
            snapshot: {
                text: "Post comment",
                rootId: postId,
                gameId: 1,
            },
        });
    });

    it("finds an activity comment on hidden content without a viewer", async () => {
        const authorId = await createProfile();
        const postId = await createPost(authorId, "Activity root");
        const activityId = await createActivityWithPost(postId, authorId);
        const commentId = await createComment(
            "activity",
            activityId,
            authorId,
            "Activity comment",
        );
        await source.query("UPDATE post SET deletedAt = NOW(3) WHERE id = ?", [
            postId,
        ]);

        expect(await handlers.activity_comment.find(commentId)).toEqual({
            authorId,
            snapshot: {
                text: "Activity comment",
                rootId: activityId,
                gameId: null,
            },
        });
        expect(
            await handlers.activity_comment.find(commentId, randomUUID()),
        ).toBeNull();
    });

    it.each(Object.values(ReportSourceType))(
        "returns null for a missing %s target",
        async (type) => {
            expect(await handlers[type].find(randomUUID())).toBeNull();
        },
    );

    it("clears only the chosen profile parts and deletes their files after commit", async () => {
        const userId = await createProfile({
            bio: "Profile bio",
            avatarKey: "clear-avatar.webp",
            bannerKey: "clear-banner.webp",
        });
        await source.query(
            "INSERT INTO profile_video (profileUserId, type, filename, status) VALUES (?, 'avatar', 'clear-video', 'ready'), (?, 'banner', 'keep-video', 'ready')",
            [userId, userId],
        );

        const cleanup = await source.transaction((manager) =>
            handlers.profile.remove(manager, userId, userId, [
                ReportProfileField.BIO,
                ReportProfileField.AVATAR,
            ]),
        );

        expect(profileUpload.delete).not.toHaveBeenCalled();
        const profile = await source.getRepository(Profile).findOneOrFail({
            where: { userId },
            relations: { avatar: true, banner: true },
        });
        expect(profile).toMatchObject({
            bio: null,
            avatar: null,
            banner: { filename: "clear-banner" },
            username: `user_${userId.slice(0, 8)}`,
        });
        expect(
            await source.getRepository(ProfileVideo).findBy({
                profileUserId: userId,
            }),
        ).toMatchObject([{ type: "banner" }]);
        expect(
            await source.query(
                "SELECT id FROM profile_avatar WHERE filename = 'clear-avatar'",
            ),
        ).toHaveLength(0);

        await cleanup?.();
        expect(profileUpload.delete.mock.calls).toEqual([
            ["clear-avatar.webp"],
            ["clear-video.mp4"],
        ]);
    });

    it("replaces a cleared username and lets the user pick another at once", async () => {
        const userId = await createProfile({ bio: "Kept bio" });
        await source.query(
            "UPDATE profile SET usernameLastUpdatedAt = NOW() WHERE userId = ?",
            [userId],
        );

        await source.transaction((manager) =>
            handlers.profile.remove(manager, userId, userId, [
                ReportProfileField.USERNAME,
            ]),
        );

        const profile = await source
            .getRepository(Profile)
            .findOneByOrFail({ userId });
        expect(profile.username).not.toBe(`user_${userId.slice(0, 8)}`);
        expect(profile.slug).toBe(toProfileSlug(profile.username));
        expect(profile.usernameLastUpdatedAt).toBeNull();
        expect(profile.bio).toBe("Kept bio");
    });
});
