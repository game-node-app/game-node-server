import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { ValidationPipe, VersioningType } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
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
import { NotificationOutbox } from "../notifications/entity/notification-outbox.entity";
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
import { HandleReportRequestDto } from "./dto/handle-report-request.dto";
import { Report } from "./entity/report.entity";
import {
    ReportCategory,
    ReportContentAction,
    ReportProfileField,
    ReportSourceType,
    ReportUserAction,
} from "./report.constants";
import type { ReportTargetSnapshot } from "./report.constants";
import { ReportService, SUSPENSION_DURATION_MS } from "./report.service";
import { ReportController } from "./report.controller";
import * as outboxModule from "../notifications/notifications-outbox.service";

describe("ReportService", () => {
    let source: DataSource;
    let service: ReportService;
    let reviews: ReviewsService;
    let posts: PostsService;
    let comments: CommentService;
    let upload: { delete: jest.Mock };
    let auth: { getUserRoles: jest.Mock; lockOut: jest.Mock };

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
        const entryId = randomUUID();
        const fixtureUser = randomUUID();
        await source.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [fixtureUser, `fixture_${fixtureUser.slice(0, 8)}`],
        );
        await source.query("INSERT INTO library (userId) VALUES (?)", [
            fixtureUser,
        ]);
        await source.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, 1, ?, 'planned')",
            [entryId, fixtureUser],
        );

        reviews = new ReviewsService(
            source.getRepository(Review),
            queue as any,
            {
                findOneByUserIdAndGameIdOrFail: async () => ({ id: entryId }),
            } as any,
            queue as any,
            { registerLevelExpIncreaseActivity: jest.fn() } as any,
            enqueue as any,
            lifecycle,
            queue as any,
        );
        posts = new PostsService(
            source.getRepository(Post) as any,
            queue as any,
            enqueue as any,
            {} as any,
            lifecycle,
        );
        comments = new CommentService(
            source,
            createLibraryAccessService(source),
            enqueue as any,
            lifecycle,
        );
        upload = { delete: jest.fn(async () => undefined) };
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
            upload as unknown as UploadService,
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
        auth = {
            getUserRoles: jest.fn(async () => ["user", "mod"]),
            lockOut: jest.fn(async () => undefined),
        };

        service = new ReportService(
            source.getRepository(Report),
            reviews,
            posts,
            comments,
            captures,
            profiles,
            source,
            auth as unknown as AuthService,
        );
    });

    beforeEach(async () => {
        auth.getUserRoles.mockClear();
        auth.getUserRoles.mockResolvedValue(["user", "mod"]);
        auth.lockOut.mockClear();
        upload.delete.mockClear();
        await source.query("DELETE FROM report");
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
        return posts.create(authorId, {
            content: "Reported post body",
            gameId: 1,
        });
    }

    async function createCapture(authorId: string, caption = "Reported shot") {
        return source.getRepository(Capture).save(
            source.getRepository(Capture).create({
                id: randomUUID(),
                profileUserId: authorId,
                storageKey: `report-${randomUUID()}.webp`,
                originalFormat: "PNG",
                mimeType: "image/webp",
                sizeBytes: 1024,
                width: 1920,
                height: 1080,
                caption,
                moments: [],
                palette: ["#112233"],
                visibility: CaptureVisibility.PUBLIC,
            }),
        );
    }

    async function createReport(options: {
        reporterId: string;
        authorId: string;
        sourceType: ReportSourceType;
        targetId: string;
        snapshot?: ReportTargetSnapshot | null;
        category?: ReportCategory;
        reason?: string;
        isClosed?: boolean;
        createdAt?: Date;
    }) {
        return source.getRepository(Report).save(
            source.getRepository(Report).create({
                profileUserId: options.reporterId,
                targetProfileUserId: options.authorId,
                sourceType: options.sourceType,
                targetId: options.targetId,
                targetSnapshot:
                    options.snapshot === undefined
                        ? { text: "Reported content" }
                        : options.snapshot,
                category: options.category ?? ReportCategory.Spam,
                reason: options.reason ?? "reported",
                isClosed: options.isClosed ?? false,
                createdAt: options.createdAt,
            }),
        );
    }

    async function createInbox(subjectId: string) {
        const recipientUserId = randomUUID();
        await source.query(
            `INSERT INTO notification_inbox
             (recipientUserId, groupKey, type, subjectType, subjectId, rootType, rootId, actorIds, lastEventAt, isVisible)
             VALUES (?, ?, 'test', 'post', ?, 'post', ?, '[]', NOW(3), 1)`,
            [recipientUserId, subjectId, subjectId, subjectId],
        );
        const [row] = await source.query(
            "SELECT id FROM notification_inbox WHERE recipientUserId = ?",
            [recipientUserId],
        );
        return Number(row.id);
    }

    async function isStatisticsActive(targetId: number) {
        const [row] = await source.query(
            "SELECT isActive FROM statistics_target WHERE id = ?",
            [targetId],
        );
        return Boolean(Number(row.isActive));
    }

    async function isInboxVisible(inboxId: number) {
        const [row] = await source.query(
            "SELECT isVisible FROM notification_inbox WHERE id = ?",
            [inboxId],
        );
        return Boolean(Number(row.isVisible));
    }

    async function moderationNotifications(recipientUserId: string) {
        return source.getRepository(NotificationOutbox).find({
            where: { recipientUserId, eventType: "moderation.applied" },
        });
    }

    async function storedReport(id: number) {
        return source.getRepository(Report).findOneByOrFail({ id });
    }

    describe("staff queue", () => {
        it("returns one entry per target with its report count", async () => {
            const authorId = await createProfile();
            const post = await createPost(authorId);
            const [first, second, third] = await Promise.all([
                createProfile(),
                createProfile(),
                createProfile(),
            ]);
            for (const reporterId of [first, second, third]) {
                await createReport({
                    reporterId,
                    authorId,
                    sourceType: ReportSourceType.POST,
                    targetId: post.id,
                    snapshot: { text: post.content, gameId: 1 },
                });
            }

            const [entries, total] = await service.findAllByLatest({});

            expect(total).toBe(1);
            expect(entries).toHaveLength(1);
            expect(entries[0]).toMatchObject({
                targetId: post.id,
                sourceType: ReportSourceType.POST,
                targetProfileUserId: authorId,
                reportCount: 3,
                isClosed: false,
                targetSnapshot: { text: "Reported post body", gameId: 1 },
            });
        });

        it("orders entries by their newest report date, not by id", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const [older, middle, newest] = await Promise.all([
                createPost(authorId),
                createPost(authorId),
                createPost(authorId),
            ]);
            const newestEntry = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: newest.id,
                createdAt: new Date("2024-03-01T00:00:00Z"),
            });
            const oldestEntry = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: older.id,
                createdAt: new Date("2024-01-01T00:00:00Z"),
            });
            const representative = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: middle.id,
                createdAt: new Date("2024-02-01T00:00:00Z"),
            });
            // Higher id, older date: MAX(id) would pick it, createdAt must not.
            await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: middle.id,
                createdAt: new Date("2023-12-01T00:00:00Z"),
            });

            const [entries] = await service.findAllByLatest({});

            expect(entries.map((entry) => entry.targetId)).toEqual([
                newest.id,
                middle.id,
                older.id,
            ]);
            expect(entries.map((entry) => entry.id)).toEqual([
                newestEntry.id,
                representative.id,
                oldestEntry.id,
            ]);
            expect(entries[1].reportCount).toBe(2);
        });

        it("separates open and closed entries of the same target", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const post = await createPost(authorId);
            await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
                createdAt: new Date("2024-01-01T00:00:00Z"),
            });
            await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
                isClosed: true,
                createdAt: new Date("2024-02-01T00:00:00Z"),
            });

            const [openOnly] = await service.findAllByLatest({});
            expect(openOnly).toHaveLength(1);
            expect(openOnly[0]).toMatchObject({
                targetId: post.id,
                isClosed: false,
                reportCount: 1,
            });

            const [both, total] = await service.findAllByLatest({
                includeClosed: true,
            });
            expect(total).toBe(2);
            expect(
                both.map((entry) => [entry.targetId, entry.isClosed]),
            ).toEqual([
                [post.id, true],
                [post.id, false],
            ]);
        });

        it("counts entries, not reports, in pagination totals and keeps pages stable", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const targets = await Promise.all(
                [0, 1, 2, 3].map(() => createPost(authorId)),
            );
            for (const targetId of [
                targets[0].id,
                targets[0].id,
                targets[0].id,
                targets[1].id,
                targets[2].id,
                targets[3].id,
            ]) {
                await createReport({
                    reporterId,
                    authorId,
                    sourceType: ReportSourceType.POST,
                    targetId,
                });
            }

            const [firstPage, total] = await service.findAllByLatest({
                limit: 2,
                offset: 0,
            });
            const [secondPage] = await service.findAllByLatest({
                limit: 2,
                offset: 2,
            });

            expect(total).toBe(4);
            expect(firstPage).toHaveLength(2);
            expect(secondPage).toHaveLength(2);
            expect(
                new Set(
                    [...firstPage, ...secondPage].map(
                        (entry) => entry.targetId,
                    ),
                ).size,
            ).toBe(4);
        });
    });

    describe("staff detail", () => {
        it("shows the snapshot, sibling reports and the decision", async () => {
            const authorId = await createProfile();
            const moderator = await createProfile();
            const reporters = await Promise.all([
                createProfile(),
                createProfile(),
                createProfile(),
            ]);
            const post = await createPost(authorId);
            const stored = [];
            for (const [index, reporterId] of reporters.entries()) {
                stored.push(
                    await createReport({
                        reporterId,
                        authorId,
                        sourceType: ReportSourceType.POST,
                        targetId: post.id,
                        snapshot: { text: post.content, gameId: 1 },
                        category:
                            index === 0
                                ? ReportCategory.Spam
                                : ReportCategory.Spoiler,
                        reason: `reason ${index}`,
                        createdAt: new Date(`2024-01-0${index + 1}T00:00:00Z`),
                    }),
                );
            }

            const open = await service.findDetailById(stored[1].id);

            expect(open).toMatchObject({
                id: stored[1].id,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
                targetProfileUserId: authorId,
                targetSnapshot: { text: "Reported post body", gameId: 1 },
                contentExists: true,
                isClosed: false,
                contentAction: null,
                userAction: null,
                closeProfileUserId: null,
                decidedAt: null,
            });
            expect(open.reports.map((entry) => entry.id)).toEqual(
                stored.map((entry) => entry.id),
            );
            expect(open.reports.map((entry) => entry.profileUserId)).toEqual(
                reporters,
            );
            expect(open.reports[0]).toMatchObject({
                category: ReportCategory.Spam,
                reason: "reason 0",
                createdAt: new Date("2024-01-01T00:00:00Z"),
            });

            await service.handle(moderator, stored[1].id, {
                contentAction: ReportContentAction.KEEP,
                userAction: ReportUserAction.NONE,
            });

            const closed = await service.findDetailById(stored[1].id);
            expect(closed).toMatchObject({
                isClosed: true,
                contentAction: ReportContentAction.KEEP,
                userAction: ReportUserAction.NONE,
                closeProfileUserId: moderator,
            });
            expect(closed.decidedAt).toBeInstanceOf(Date);
            expect(closed.reports).toHaveLength(3);
        });

        it("works for a migrated report with no snapshot and a lost target", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const migrated = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.REVIEW,
                targetId: `lost-${Date.now()}`,
                snapshot: null,
                isClosed: true,
            });
            await source.query(
                "UPDATE report SET contentAction = NULL, userAction = NULL WHERE id = ?",
                [migrated.id],
            );

            const detail = await service.findDetailById(migrated.id);

            expect(detail).toMatchObject({
                targetSnapshot: null,
                contentExists: false,
                isClosed: true,
                contentAction: null,
                userAction: null,
                closeProfileUserId: null,
            });
            expect(detail.decidedAt).toBeInstanceOf(Date);
            expect(detail.reports.map((entry) => entry.id)).toEqual([
                migrated.id,
            ]);
        });

        it("returns 404 for an unknown report", async () => {
            await expect(
                service.findDetailById(99999999),
            ).rejects.toMatchObject({ status: 404 });
        });
    });

    describe("decisions", () => {
        it("removes a post like its author would and notifies content_removed", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const post = await createPost(authorId);
            const inboxId = await createInbox(post.id);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
            });

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.NONE,
            });

            const [row] = await source.query(
                "SELECT deletedAt FROM post WHERE id = ?",
                [post.id],
            );
            expect(row.deletedAt).not.toBeNull();
            expect(
                await isStatisticsActive(Number(post.statisticsTargetId)),
            ).toBe(false);
            expect(await isInboxVisible(inboxId)).toBe(false);
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.NONE,
                closeProfileUserId: moderator,
            });
            const [notification] = await moderationNotifications(authorId);
            expect(notification.actorUserId).toBeNull();
            expect(notification.payload).toEqual({
                reportId: report.id,
                action: "content_removed",
                contentRemoved: true,
            });
            expect(auth.lockOut).not.toHaveBeenCalled();
        });

        it("suspends without removing the content", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const post = await createPost(authorId);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
            });

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.KEEP,
                userAction: ReportUserAction.SUSPEND,
            });

            expect(auth.lockOut).toHaveBeenCalledWith(authorId, {
                reason: `Report ${report.id}`,
                expiresIn: SUSPENSION_DURATION_MS,
            });
            const [row] = await source.query(
                "SELECT deletedAt FROM post WHERE id = ?",
                [post.id],
            );
            expect(row.deletedAt).toBeNull();
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
                contentAction: ReportContentAction.KEEP,
                userAction: ReportUserAction.SUSPEND,
            });
            const [notification] = await moderationNotifications(authorId);
            expect(notification.payload).toMatchObject({
                action: "suspension",
                contentRemoved: false,
            });
        });

        it("dismisses every open report on the target without notifying", async () => {
            const authorId = await createProfile();
            const moderator = await createProfile();
            const post = await createPost(authorId);
            const reporters = await Promise.all([
                createProfile(),
                createProfile(),
                createProfile(),
            ]);
            const stored = [];
            for (const reporterId of reporters) {
                stored.push(
                    await createReport({
                        reporterId,
                        authorId,
                        sourceType: ReportSourceType.POST,
                        targetId: post.id,
                    }),
                );
            }

            await service.handle(moderator, stored[0].id, {
                contentAction: ReportContentAction.KEEP,
                userAction: ReportUserAction.NONE,
            });

            const rows = await source
                .getRepository(Report)
                .findBy({ targetId: post.id });
            expect(rows).toHaveLength(3);
            for (const row of rows) {
                expect(row).toMatchObject({
                    isClosed: true,
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.NONE,
                    closeProfileUserId: moderator,
                });
            }
            expect(
                new Set(rows.map((row) => row.updatedAt.getTime())).size,
            ).toBe(1);
            expect(await moderationNotifications(authorId)).toHaveLength(0);
            expect(auth.lockOut).not.toHaveBeenCalled();
        });

        it("alerts while keeping the content", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const post = await createPost(authorId);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
            });

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.KEEP,
                userAction: ReportUserAction.ALERT,
            });

            const [notification] = await moderationNotifications(authorId);
            expect(notification.payload).toMatchObject({
                action: "alert",
                contentRemoved: false,
            });
            expect(Object.keys(notification.payload as object).sort()).toEqual([
                "action",
                "contentRemoved",
                "reportId",
            ]);
        });

        it("alerts while removing the content", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const post = await createPost(authorId);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
            });

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.ALERT,
            });

            const [row] = await source.query(
                "SELECT deletedAt FROM post WHERE id = ?",
                [post.id],
            );
            expect(row.deletedAt).not.toBeNull();
            const [notification] = await moderationNotifications(authorId);
            expect(notification.payload).toMatchObject({
                action: "alert",
                contentRemoved: true,
            });
        });

        it("rejects removing a whole reported profile before the lockout", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.PROFILE,
                targetId: authorId,
            });

            await expect(
                service.handle(moderator, report.id, {
                    contentAction: ReportContentAction.REMOVE,
                    userAction: ReportUserAction.BAN,
                }),
            ).rejects.toMatchObject({ status: 400 });

            expect(auth.lockOut).not.toHaveBeenCalled();
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: false,
            });
            expect(await moderationNotifications(authorId)).toHaveLength(0);
        });

        it("clears a reported bio and passes the staff message to its author", async () => {
            const authorId = await createProfile();
            await source.query("UPDATE profile SET bio = ? WHERE userId = ?", [
                "Offensive bio",
                authorId,
            ]);
            const report = await createReport({
                reporterId: await createProfile(),
                authorId,
                sourceType: ReportSourceType.PROFILE,
                targetId: authorId,
            });

            await service.handle(await createProfile(), report.id, {
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.ALERT,
                profileFields: [ReportProfileField.BIO],
                authorMessage: "Your bio broke the rules.",
            });

            const [row] = await source.query(
                "SELECT bio FROM profile WHERE userId = ?",
                [authorId],
            );
            expect(row.bio).toBeNull();
            const [notification] = await moderationNotifications(authorId);
            expect(notification.payload).toMatchObject({
                action: "alert",
                contentRemoved: true,
                safeReason: "Your bio broke the rules.",
            });
        });

        it.each([
            {
                name: "profile fields while keeping the content",
                sourceType: ReportSourceType.PROFILE,
                dto: {
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.SUSPEND,
                    profileFields: [ReportProfileField.BIO],
                },
            },
            {
                name: "profile fields for another content type",
                sourceType: ReportSourceType.POST,
                dto: {
                    contentAction: ReportContentAction.REMOVE,
                    userAction: ReportUserAction.SUSPEND,
                    profileFields: [ReportProfileField.BIO],
                },
            },
            {
                name: "a message on a dismissal",
                sourceType: ReportSourceType.PROFILE,
                dto: {
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.NONE,
                    authorMessage: "Never delivered",
                },
            },
        ])("rejects $name", async ({ sourceType, dto }) => {
            const authorId = await createProfile();
            const report = await createReport({
                reporterId: await createProfile(),
                authorId,
                sourceType,
                targetId: authorId,
            });

            await expect(
                service.handle(await createProfile(), report.id, dto),
            ).rejects.toMatchObject({ status: 400 });
            expect(auth.lockOut).not.toHaveBeenCalled();
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: false,
            });
        });

        it("rejects a ban by a mod, keeps the report open and sanctions nobody", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.PROFILE,
                targetId: authorId,
            });

            await expect(
                service.handle(moderator, report.id, {
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.BAN,
                }),
            ).rejects.toMatchObject({ status: 400 });

            expect(auth.getUserRoles).toHaveBeenCalledWith(moderator);
            expect(auth.lockOut).not.toHaveBeenCalled();
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: false,
            });
        });

        it("bans permanently when an admin decides", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const admin = await createProfile();
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.PROFILE,
                targetId: authorId,
            });
            auth.getUserRoles.mockResolvedValueOnce(["user", "admin"]);

            await service.handle(admin, report.id, {
                contentAction: ReportContentAction.KEEP,
                userAction: ReportUserAction.BAN,
            });

            expect(auth.lockOut).toHaveBeenCalledWith(authorId, {
                reason: `Report ${report.id}`,
                expiresIn: undefined,
            });
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
                userAction: ReportUserAction.BAN,
            });
            const [notification] = await moderationNotifications(authorId);
            expect(notification.payload).toMatchObject({
                action: "ban",
                contentRemoved: false,
            });
        });

        it("rejects handling an already closed report", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const post = await createPost(authorId);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
                isClosed: true,
            });

            await expect(
                service.handle(moderator, report.id, {
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.ALERT,
                }),
            ).rejects.toMatchObject({ status: 400 });
            expect(await moderationNotifications(authorId)).toHaveLength(0);
        });

        it("returns 404 for an unknown report", async () => {
            const moderator = await createProfile();

            await expect(
                service.handle(moderator, 99999999, {
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.NONE,
                }),
            ).rejects.toMatchObject({ status: 404 });
        });

        it("records one decision when two moderators act at the same time", async () => {
            const authorId = await createProfile();
            const post = await createPost(authorId);
            const [firstReporter, secondReporter, otherReporter] =
                await Promise.all([
                    createProfile(),
                    createProfile(),
                    createProfile(),
                ]);
            const [firstModerator, secondModerator] = await Promise.all([
                createProfile(),
                createProfile(),
            ]);
            const first = await createReport({
                reporterId: firstReporter,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
                createdAt: new Date("2024-01-01T00:00:00Z"),
            });
            const second = await createReport({
                reporterId: secondReporter,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
                createdAt: new Date("2024-01-02T00:00:00Z"),
            });
            await createReport({
                reporterId: otherReporter,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
                createdAt: new Date("2024-01-03T00:00:00Z"),
            });

            const results = await Promise.allSettled([
                service.handle(firstModerator, first.id, {
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.ALERT,
                }),
                service.handle(secondModerator, second.id, {
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.ALERT,
                }),
            ]);

            const fulfilled = results.filter(
                (result) => result.status === "fulfilled",
            );
            const rejected = results.filter(
                (result) => result.status === "rejected",
            );
            expect(fulfilled).toHaveLength(1);
            expect(rejected).toHaveLength(1);
            expect((rejected[0] as PromiseRejectedResult).reason.status).toBe(
                400,
            );
            const rows = await source
                .getRepository(Report)
                .findBy({ targetId: post.id });
            expect(rows.every((row) => row.isClosed)).toBe(true);
            expect(await moderationNotifications(authorId)).toHaveLength(1);
        });

        it("rejects a decision missing one of the two choices", async () => {
            const noChoices = await validate(
                plainToInstance(HandleReportRequestDto, {}),
            );
            const noUserAction = await validate(
                plainToInstance(HandleReportRequestDto, {
                    contentAction: ReportContentAction.KEEP,
                }),
            );
            const noContentAction = await validate(
                plainToInstance(HandleReportRequestDto, {
                    userAction: ReportUserAction.NONE,
                }),
            );

            expect(noChoices.map((error) => error.property).sort()).toEqual([
                "contentAction",
                "userAction",
            ]);
            expect(noUserAction.map((error) => error.property)).toEqual([
                "userAction",
            ]);
            expect(noContentAction.map((error) => error.property)).toEqual([
                "contentAction",
            ]);
        });
    });

    describe("removal effects and failures", () => {
        it("rolls back removal, closure and notification together and succeeds on retry", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const post = await createPost(authorId);
            const inboxId = await createInbox(post.id);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
            });
            const failure = jest
                .spyOn(outboxModule, "appendNotificationIntent")
                .mockRejectedValueOnce(new Error("outbox unavailable"));
            try {
                await expect(
                    service.handle(moderator, report.id, {
                        contentAction: ReportContentAction.REMOVE,
                        userAction: ReportUserAction.NONE,
                    }),
                ).rejects.toThrow("outbox unavailable");
            } finally {
                failure.mockRestore();
            }

            const [rolledBack] = await source.query(
                "SELECT deletedAt FROM post WHERE id = ?",
                [post.id],
            );
            expect(rolledBack.deletedAt).toBeNull();
            expect(
                await isStatisticsActive(Number(post.statisticsTargetId)),
            ).toBe(true);
            expect(await isInboxVisible(inboxId)).toBe(true);
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: false,
            });
            expect(await moderationNotifications(authorId)).toHaveLength(0);

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.NONE,
            });

            const [removed] = await source.query(
                "SELECT deletedAt FROM post WHERE id = ?",
                [post.id],
            );
            expect(removed.deletedAt).not.toBeNull();
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
            });
            expect(await moderationNotifications(authorId)).toHaveLength(1);
        });

        it("removes a review and its statistics and inbox references", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            await reviews.createOrUpdate(authorId, {
                gameId: 1,
                rating: 4,
                content: "Reported review",
            } as any);
            const review = await source
                .getRepository(Review)
                .findOneByOrFail({ profileUserId: authorId });
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.REVIEW,
                targetId: review.id,
            });

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.NONE,
            });

            expect(
                await source.getRepository(Review).countBy({ id: review.id }),
            ).toBe(0);
            expect(
                await isStatisticsActive(Number(review.statisticsTargetId)),
            ).toBe(false);
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
                contentAction: ReportContentAction.REMOVE,
            });
        });

        it("deletes a removed capture's storage after commit", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const capture = await createCapture(authorId);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.CAPTURE,
                targetId: capture.id,
            });

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.NONE,
            });

            expect(
                await source.getRepository(Capture).countBy({ id: capture.id }),
            ).toBe(0);
            expect(upload.delete).toHaveBeenCalledWith(capture.storageKey);
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
                contentAction: ReportContentAction.REMOVE,
            });
        });

        it("keeps the capture and its storage when the transaction rolls back, then deletes them on retry", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const capture = await createCapture(authorId);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.CAPTURE,
                targetId: capture.id,
            });
            const failure = jest
                .spyOn(outboxModule, "appendNotificationIntent")
                .mockRejectedValueOnce(new Error("outbox unavailable"));
            try {
                await expect(
                    service.handle(moderator, report.id, {
                        contentAction: ReportContentAction.REMOVE,
                        userAction: ReportUserAction.NONE,
                    }),
                ).rejects.toThrow("outbox unavailable");
            } finally {
                failure.mockRestore();
            }

            expect(
                await source.getRepository(Capture).countBy({ id: capture.id }),
            ).toBe(1);
            expect(upload.delete).not.toHaveBeenCalled();
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: false,
            });

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.NONE,
            });

            expect(
                await source.getRepository(Capture).countBy({ id: capture.id }),
            ).toBe(0);
            expect(upload.delete).toHaveBeenCalledWith(capture.storageKey);
        });

        it("does not fail the request when storage cleanup fails after commit", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const capture = await createCapture(authorId);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.CAPTURE,
                targetId: capture.id,
            });
            upload.delete.mockRejectedValueOnce(
                new Error("storage unavailable"),
            );

            await expect(
                service.handle(moderator, report.id, {
                    contentAction: ReportContentAction.REMOVE,
                    userAction: ReportUserAction.NONE,
                }),
            ).resolves.toBeUndefined();

            expect(
                await source.getRepository(Capture).countBy({ id: capture.id }),
            ).toBe(0);
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
            });
        });

        it("closes the report of an already deleted post with that decision", async () => {
            const authorId = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const post = await createPost(authorId);
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
            });
            await source.query(
                "UPDATE post SET deletedAt = NOW(3) WHERE id = ?",
                [post.id],
            );

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.NONE,
            });

            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.NONE,
            });
            const [notification] = await moderationNotifications(authorId);
            expect(notification.payload).toMatchObject({
                action: "content_removed",
                contentRemoved: true,
            });
        });

        it("removes a capture comment and updates the capture's counter", async () => {
            const authorId = await createProfile();
            const commentAuthor = await createProfile();
            const reporterId = await createProfile();
            const moderator = await createProfile();
            const capture = await createCapture(authorId);
            await source.query(
                "UPDATE capture SET commentsCount = 1 WHERE id = ?",
                [capture.id],
            );
            const commentId = randomUUID();
            await source.query(
                "INSERT INTO capture_comment (id, profileUserId, captureId, content) VALUES (?, ?, ?, 'Reported comment')",
                [commentId, commentAuthor, capture.id],
            );
            const report = await createReport({
                reporterId,
                authorId: commentAuthor,
                sourceType: ReportSourceType.CAPTURE_COMMENT,
                targetId: commentId,
            });

            await service.handle(moderator, report.id, {
                contentAction: ReportContentAction.REMOVE,
                userAction: ReportUserAction.NONE,
            });

            expect(
                await source.query(
                    "SELECT id FROM capture_comment WHERE id = ?",
                    [commentId],
                ),
            ).toHaveLength(0);
            const [updated] = await source.query(
                "SELECT commentsCount FROM capture WHERE id = ?",
                [capture.id],
            );
            expect(Number(updated.commentsCount)).toBe(0);
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
            });
        });
    });

    describe("staff-only routes", () => {
        let app: Awaited<ReturnType<typeof buildApp>>;
        let currentUserId: string;
        let currentRole: string;

        async function buildApp() {
            const moduleRef = await Test.createTestingModule({
                controllers: [ReportController],
                providers: [
                    { provide: ReportService, useValue: service },
                    {
                        provide: AuthService,
                        useValue: {
                            getSession: async () => ({
                                user: { id: currentUserId, role: currentRole },
                            }),
                        },
                    },
                ],
            }).compile();
            const application = moduleRef.createNestApplication();
            application.enableVersioning({
                type: VersioningType.URI,
                defaultVersion: "1",
            });
            application.useGlobalPipes(
                new ValidationPipe({
                    transform: true,
                    transformOptions: { enableImplicitConversion: true },
                }),
            );
            await application.init();
            return application;
        }

        beforeAll(async () => {
            app = await buildApp();
        });

        afterAll(async () => {
            if (app) await app.close();
        });

        it("rejects every staff route for a regular user", async () => {
            currentUserId = await createProfile();
            currentRole = "user";

            for (const response of await Promise.all([
                request(app.getHttpServer()).get("/v1/report"),
                request(app.getHttpServer()).get("/v1/report/1"),
                request(app.getHttpServer()).post("/v1/report/1/handle").send({
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.NONE,
                }),
            ])) {
                expect(response.status).toBe(403);
                expect(response.body.data).toBeUndefined();
            }
        });

        it("serves the queue and detail to staff and closes through the route", async () => {
            const authorId = await createProfile();
            currentUserId = await createProfile();
            currentRole = "user,mod";
            const post = await createPost(authorId);
            const reporterId = await createProfile();
            const report = await createReport({
                reporterId,
                authorId,
                sourceType: ReportSourceType.POST,
                targetId: post.id,
            });

            const queue = await request(app.getHttpServer()).get(
                "/v1/report?includeClosed=true",
            );
            expect(queue.status).toBe(200);
            expect(queue.body.pagination.totalItems).toBe(1);
            expect(queue.body.data[0]).toMatchObject({
                id: report.id,
                targetId: post.id,
                reportCount: 1,
            });

            const detail = await request(app.getHttpServer()).get(
                `/v1/report/${report.id}`,
            );
            expect(detail.status).toBe(200);
            expect(detail.body).toMatchObject({
                id: report.id,
                contentExists: true,
                isClosed: false,
                reports: [{ id: report.id, profileUserId: reporterId }],
            });

            const handled = await request(app.getHttpServer())
                .post(`/v1/report/${report.id}/handle`)
                .send({
                    contentAction: ReportContentAction.KEEP,
                    userAction: ReportUserAction.NONE,
                });
            expect(handled.status).toBe(201);
            expect(await storedReport(report.id)).toMatchObject({
                isClosed: true,
            });

            const missing = await request(app.getHttpServer()).get(
                "/v1/report/99999999",
            );
            expect(missing.status).toBe(404);
        });
    });
});
