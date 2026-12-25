import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import {
    createLibraryAccessService,
    createNotificationTestDataSource,
} from "../../test/notifications/notification-test-harness";
import { BillingService } from "../billing/billing.service";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { NotificationInbox } from "../notifications/entity/notification-inbox.entity";
import { NotificationOutbox } from "../notifications/entity/notification-outbox.entity";
import { NotificationEvent } from "../notifications/entity/notification-event.entity";
import { NotificationsLifecycleService } from "../notifications/notifications-lifecycle.service";
import { NotificationsProjectorService } from "../notifications/notifications-projector.service";
import { NotificationsRelayService } from "../notifications/notifications-relay.service";
import { NotificationsService } from "../notifications/notifications.service";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Profile } from "../profile/entities/profile.entity";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import { CapturesImageService } from "./captures-image.service";
import { CapturesService } from "./captures.service";
import { CaptureAlbumItem } from "./entities/capture-album-item.entity";
import { CaptureAlbum } from "./entities/capture-album.entity";
import { CaptureComment } from "./entities/capture-comment.entity";
import { CaptureLike } from "./entities/capture-like.entity";
import { CaptureSave } from "./entities/capture-save.entity";
import { CaptureShowcase } from "./entities/capture-showcase.entity";
import { CaptureSpoilerVote } from "./entities/capture-spoiler-vote.entity";
import { Capture } from "./entities/capture.entity";

describe("Capture like and comment notifications", () => {
    let source: DataSource;
    let service: CapturesService;
    let projector: NotificationsProjectorService;
    let notifications: NotificationsService;
    let relay: NotificationsRelayService;
    let lifecycle: NotificationsLifecycleService;
    let owner: string;
    let actor: string;
    let otherActor: string;
    let captureId: string;

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        lifecycle = new NotificationsLifecycleService(
            source.getRepository(NotificationInbox),
            source.getRepository(NotificationEvent),
            source,
        );
        relay = new NotificationsRelayService(
            source,
            source.getRepository(NotificationOutbox),
            { add: jest.fn() } as any,
        );
        projector = new NotificationsProjectorService(
            source,
            relay,
            createLibraryAccessService(source),
        );
        notifications = new NotificationsService(
            source.getRepository(NotificationInbox),
            source.getRepository(Profile),
            source,
        );
        service = new CapturesService(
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
            { delete: jest.fn(async () => true) } as unknown as UploadService,
            new CapturesImageService(),
            {
                getPublicScreenshots: async () => ({ total: 0, items: [] }),
            } as any,
            {
                isSupporter: async () => false,
                findSupporterUserIdsIn: async () => new Set<string>(),
            } as unknown as BillingService,
            {
                enqueue: async () => undefined,
            } as unknown as ContentTranslationQueueService,
            {} as never,
            undefined,
            lifecycle,
        );
    });

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
    });

    beforeEach(async () => {
        owner = randomUUID();
        actor = randomUUID();
        otherActor = randomUUID();
        for (const userId of [owner, actor, otherActor]) {
            const username = `cap_${userId.slice(0, 8)}`;
            await source.query(
                `INSERT INTO profile (userId, username, createdAt, updatedAt)
                 VALUES (?, ?, NOW(), NOW())
                 ON DUPLICATE KEY UPDATE username = VALUES(username)`,
                [userId, username],
            );
        }
        const capture = await source.getRepository(Capture).save(
            source.getRepository(Capture).create({
                id: randomUUID(),
                profileUserId: owner,
                originalFormat: "PNG",
                mimeType: "image/webp",
                sizeBytes: 1024,
                width: 1920,
                height: 1080,
                caption: "Sunset",
                moments: [],
                palette: ["#112233"],
            }),
        );
        captureId = capture.id;
    });

    async function projectPending(recipient: string) {
        const repo = source.getRepository(NotificationOutbox);
        const rows = await repo.find({
            where: { recipientUserId: recipient, state: "pending" },
            order: { createdAt: "ASC" },
        });
        for (const row of rows) {
            const token = `token-${row.id}`;
            await repo.update(row.id, {
                state: "processing",
                ownerToken: token,
                ownerExpiresAt: new Date(Date.now() + 30000),
            });
            expect(await projector.projectEvent(row.id, token)).toBe(true);
        }
        return rows;
    }

    it("notifies the owner once when someone likes a capture", async () => {
        await service.like(actor, captureId);
        await service.like(actor, captureId);

        const outbox = await source.getRepository(NotificationOutbox).find({
            where: { recipientUserId: owner },
        });
        expect(outbox).toHaveLength(1);
        expect(outbox[0]).toMatchObject({
            eventType: "content.liked",
            actorUserId: actor,
            payload: {
                subjectType: "capture",
                subjectId: captureId,
                rootType: "capture",
                rootId: captureId,
            },
        });
        expect(outbox[0].payload.likeId).toBeUndefined();

        await projectPending(owner);
        const page = await notifications.findAll(owner, { limit: 10 });
        expect(page.unreadCount).toBe(1);
        expect(page.data).toHaveLength(1);
        expect(page.data[0]).toMatchObject({
            type: "content.liked",
            preview: { text: "Liked your capture" },
            target: { type: "capture", id: captureId },
            eventCount: 1,
        });
        expect(page.data[0].actors[0].userId).toBe(actor);

        await service.like(otherActor, captureId);
        await projectPending(owner);
        const grouped = await notifications.findAll(owner, { limit: 10 });
        expect(grouped.data).toHaveLength(1);
        expect(grouped.data[0]).toMatchObject({
            eventCount: 2,
            actorCount: 2,
        });
    });

    it("notifies the owner of a capture comment and hides it when deleted", async () => {
        const comment = await service.addComment(actor, captureId, {
            content: "Great shot!",
        });
        const outbox = await source
            .getRepository(NotificationOutbox)
            .findOneByOrFail({ recipientUserId: owner });
        expect(outbox).toMatchObject({
            eventType: "comment.created",
            actorUserId: actor,
            payload: {
                commentId: comment.id,
                rootType: "capture",
                rootId: captureId,
            },
        });

        await projectPending(owner);
        const page = await notifications.findAll(owner, { limit: 10 });
        expect(page.unreadCount).toBe(1);
        expect(page.data[0]).toMatchObject({
            type: "comment.created",
            preview: { text: "Great shot!" },
            target: {
                type: "capture",
                id: captureId,
                focusId: comment.id,
            },
        });

        await service.deleteComment(actor, captureId, comment.id);
        const afterDelete = await notifications.findAll(owner, { limit: 10 });
        expect(afterDelete.data).toHaveLength(0);
        expect(afterDelete.unreadCount).toBe(0);
    });

    it("does not notify on self likes or self comments", async () => {
        await service.like(owner, captureId);
        await service.addComment(owner, captureId, { content: "Mine" });
        const outbox = await source
            .getRepository(NotificationOutbox)
            .countBy({ recipientUserId: owner });
        expect(outbox).toBe(0);
    });

    it("hides capture notifications when the capture is deleted", async () => {
        await service.like(actor, captureId);
        await projectPending(owner);
        expect(
            (await notifications.findAll(owner, { limit: 10 })).data,
        ).toHaveLength(1);

        await service.remove(owner, captureId);
        const page = await notifications.findAll(owner, { limit: 10 });
        expect(page.data).toHaveLength(0);
        expect(page.unreadCount).toBe(0);
    });

    it("notifies the answered person and the owner of a capture reply", async () => {
        const first = await service.addComment(actor, captureId, {
            content: "First",
        });
        await projectPending(owner);
        const reply = await service.addComment(otherActor, captureId, {
            content: "@first hi",
            replyToId: first.id,
        });
        await projectPending(actor);
        await projectPending(owner);

        const answered = await notifications.findAll(actor, { limit: 10 });
        expect(answered.data).toHaveLength(1);
        expect(answered.data[0]).toMatchObject({
            type: "comment.replied",
            preview: { text: "@first hi" },
            target: { type: "capture", id: captureId, focusId: reply.id },
        });
        const owners = await notifications.findAll(owner, { limit: 10 });
        expect(owners.data[0]).toMatchObject({
            type: "comment.created",
            eventCount: 2,
        });

        // The owner is the one answered: one notification, not two.
        const owned = await service.addComment(owner, captureId, {
            content: "Thanks",
        });
        await service.addComment(actor, captureId, {
            content: "@owner np",
            replyToId: owned.id,
        });
        const rows = await projectPending(owner);
        expect(rows.map((row) => row.eventType)).toEqual(["comment.replied"]);

        await expect(
            service.addComment(actor, captureId, {
                content: "x",
                replyToId: randomUUID(),
            }),
        ).rejects.toThrow("not part of this capture");
    });

    it("keeps a capture reply from someone who lost access to the capture", async () => {
        const setVisibility = (visibility: string) =>
            source.query("UPDATE capture SET visibility = ? WHERE id = ?", [
                visibility,
                captureId,
            ]);
        const read = async () =>
            (await notifications.findAll(actor, { limit: 10 })).data.length;
        const first = await service.addComment(actor, captureId, {
            content: "First",
        });
        const reply = () =>
            service.addComment(owner, captureId, {
                content: "@first secret",
                replyToId: first.id,
            });

        // Already delivered, then hidden: it follows the current access.
        await reply();
        await projectPending(actor);
        expect(await read()).toBe(1);
        await setVisibility("private");
        expect(await read()).toBe(0);
        await setVisibility("followers");
        expect(await read()).toBe(0);
        await source.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
            [actor, owner],
        );
        expect(await read()).toBe(1);

        // Written after the access was lost: never stored for the recipient.
        await setVisibility("private");
        await reply();
        await projectPending(actor);
        await setVisibility("public");
        const page = await notifications.findAll(actor, { limit: 10 });
        expect(page.data).toHaveLength(1);
        expect(page.data[0].eventCount).toBe(1);

        // The owner still hears about a private capture of their own.
        await projectPending(owner);
        await setVisibility("private");
        expect(
            (await notifications.findAll(owner, { limit: 10 })).data,
        ).toHaveLength(1);
    });
});
