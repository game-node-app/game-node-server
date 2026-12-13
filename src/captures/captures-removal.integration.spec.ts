import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { BillingService } from "../billing/billing.service";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Profile } from "../profile/entities/profile.entity";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import { ShowcaseLayout } from "./captures.constants";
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

const OWNER = "25400000-0000-4000-8000-000000000001";
const COMMENT_AUTHOR = "25400000-0000-4000-8000-000000000002";
const OTHER_AUTHOR = "25400000-0000-4000-8000-000000000003";
const STORED_KEY = "removal-stored.webp";
const PREVIEW_KEY = "removal-preview.jpg";

describe("CapturesService removal inside a caller's transaction", () => {
    let source: DataSource;
    let service: CapturesService;
    let upload: { delete: jest.Mock };

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        upload = { delete: jest.fn(async () => undefined) };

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
            upload as unknown as UploadService,
            new CapturesImageService(),
            {
                getPublicScreenshots: async () => ({ total: 0, items: [] }),
            } as unknown as SteamSyncService,
            {
                isSupporter: async () => false,
                findSupporterUserIdsIn: async () => new Set<string>(),
            } as unknown as BillingService,
            {
                enqueue: async () => undefined,
            } as unknown as ContentTranslationQueueService,
            {} as never,
        );

        for (const [userId, username] of [
            [OWNER, "removal-owner"],
            [COMMENT_AUTHOR, "removal-author"],
            [OTHER_AUTHOR, "removal-other"],
        ]) {
            await source.query(
                "INSERT IGNORE INTO profile (userId, username) VALUES (?, ?)",
                [userId, username],
            );
        }
    });

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
    });

    beforeEach(() => {
        upload.delete.mockClear();
    });

    async function seedCapture(commentsCount = 0): Promise<Capture> {
        return source.getRepository(Capture).save(
            source.getRepository(Capture).create({
                id: randomUUID(),
                profileUserId: OWNER,
                storageKey: STORED_KEY,
                previewStorageKey: PREVIEW_KEY,
                originalFormat: "PNG",
                mimeType: "image/webp",
                sizeBytes: 1024,
                width: 1920,
                height: 1080,
                caption: "Reported shot",
                moments: [],
                palette: ["#112233"],
                commentsCount,
            }),
        );
    }

    async function seedComment(
        captureId: string,
        profileUserId: string,
        content: string,
    ): Promise<CaptureComment> {
        return source.getRepository(CaptureComment).save(
            source.getRepository(CaptureComment).create({
                id: randomUUID(),
                captureId,
                profileUserId,
                content,
            }),
        );
    }

    it("keeps the row and its storage when the caller's transaction rolls back", async () => {
        const capture = await seedCapture();

        await expect(
            source.transaction(async (manager) => {
                await service.removeCaptureRow(manager, OWNER, capture.id);
                throw new Error("outer rollback");
            }),
        ).rejects.toThrow("outer rollback");

        expect(
            await source.getRepository(Capture).findOneBy({ id: capture.id }),
        ).not.toBeNull();
        expect(upload.delete).not.toHaveBeenCalled();
    });

    it("deletes the storage once and clears the showcase after commit", async () => {
        const capture = await seedCapture();
        await source.query(
            "INSERT INTO capture_showcase (profileUserId, layout, slots, coverCaptureId) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE layout = VALUES(layout), slots = VALUES(slots), coverCaptureId = VALUES(coverCaptureId)",
            [
                OWNER,
                ShowcaseLayout.MOSAIC,
                JSON.stringify([{ captureId: capture.id }]),
                capture.id,
            ],
        );

        const cleanup = await source.transaction((manager) =>
            service.removeCaptureRow(manager, OWNER, capture.id),
        );
        expect(
            await source.getRepository(Capture).findOneBy({ id: capture.id }),
        ).toBeNull();
        expect(upload.delete).not.toHaveBeenCalled();

        await cleanup();

        expect(upload.delete.mock.calls).toEqual([[STORED_KEY], [PREVIEW_KEY]]);
        const showcase = await source
            .getRepository(CaptureShowcase)
            .findOneBy({ profileUserId: OWNER });
        expect(showcase?.slots).toEqual([]);
        expect(showcase?.coverCaptureId).toBeNull();
    });

    it("recomputes commentsCount in the caller's transaction", async () => {
        const capture = await seedCapture(2);
        const comment = await seedComment(capture.id, COMMENT_AUTHOR, "first");
        await seedComment(capture.id, OTHER_AUTHOR, "second");

        await source.transaction(async (manager) => {
            const result = await service.deleteComment(
                COMMENT_AUTHOR,
                capture.id,
                comment.id,
                manager,
            );
            expect(result.commentsCount).toBe(1);
        });

        const stored = await source
            .getRepository(Capture)
            .findOneBy({ id: capture.id });
        expect(stored?.commentsCount).toBe(1);
        expect(
            await source
                .getRepository(CaptureComment)
                .findOneBy({ id: comment.id }),
        ).toBeNull();
    });

    it("rolls the comment and its counter back with the transaction", async () => {
        const capture = await seedCapture(2);
        const comment = await seedComment(capture.id, COMMENT_AUTHOR, "first");
        await seedComment(capture.id, OTHER_AUTHOR, "second");

        await expect(
            source.transaction(async (manager) => {
                await service.deleteComment(
                    COMMENT_AUTHOR,
                    capture.id,
                    comment.id,
                    manager,
                );
                throw new Error("outer rollback");
            }),
        ).rejects.toThrow("outer rollback");

        expect(
            await source
                .getRepository(CaptureComment)
                .findOneBy({ id: comment.id }),
        ).not.toBeNull();
        const stored = await source
            .getRepository(Capture)
            .findOneBy({ id: capture.id });
        expect(stored?.commentsCount).toBe(2);
    });

    it("removes a reported comment through the staff path without the author", async () => {
        const capture = await seedCapture(1);
        const comment = await seedComment(
            capture.id,
            COMMENT_AUTHOR,
            "reported",
        );

        await source.transaction((manager) =>
            service.removeCommentOnManager(manager, comment.id),
        );

        expect(
            await source
                .getRepository(CaptureComment)
                .findOneBy({ id: comment.id }),
        ).toBeNull();
        const stored = await source
            .getRepository(Capture)
            .findOneBy({ id: capture.id });
        expect(stored?.commentsCount).toBe(0);
    });
});
