import { DataSource } from "typeorm";
import {
    createLibraryAccessService,
    createNotificationTestDataSource,
} from "../../test/notifications/notification-test-harness";
import { CommentService } from "./comment.service";
import { CommentSourceType } from "./comment.constants";
import { NotificationOutbox } from "../notifications/entity/notification-outbox.entity";
import { PostComment } from "./entity/post-comment.entity";
import { randomUUID } from "crypto";
import * as outboxModule from "../notifications/notifications-outbox.service";
import { LibraryVisibility } from "../libraries/library-visibility.constants";
import { ActivityComment } from "./entity/activity-comment.entity";
import { ContentTranslationSourceType } from "../translation/translation.registry";

describe("CommentService integration (Task 5.1)", () => {
    let dataSource: DataSource;
    let service: CommentService;
    let enqueue: jest.Mock;

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        enqueue = jest.fn(async () => undefined);
        service = new CommentService(
            dataSource,
            createLibraryAccessService(dataSource),
            { enqueue } as any,
        );
    });

    afterAll(async () => {
        if (dataSource && dataSource.isInitialized) {
            await dataSource.destroy();
        }
    });

    async function createMockProfile(userId: string) {
        await dataSource.query(
            `INSERT INTO profile (userId, username) VALUES (?, ?) ON DUPLICATE KEY UPDATE userId = userId`,
            [userId, `user_${userId.slice(0, 8)}`],
        );
    }

    it("verifies top-level comment recipient and outbox intent", async () => {
        const owner = randomUUID();
        const commenter = randomUUID();
        const postId = randomUUID();

        await createMockProfile(owner);
        await createMockProfile(commenter);

        await dataSource.query(
            `INSERT INTO post (id, profileUserId, gameId, content, createdAt, updatedAt)
             VALUES (?, ?, 1, 'Post for comment test', NOW(), NOW())`,
            [postId, owner],
        );

        const comment = await service.create(commenter, {
            sourceType: CommentSourceType.POST,
            sourceId: postId,
            content: "Hello from commenter!",
        });

        expect(comment.id).toBeDefined();
        expect(enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.POST_COMMENT,
            comment.id,
        );

        const outbox = await dataSource
            .getRepository(NotificationOutbox)
            .findOne({
                where: { actorUserId: commenter },
                order: { createdAt: "DESC" },
            });

        expect(outbox).not.toBeNull();
        expect(outbox?.eventType).toBe("comment.created");
        expect(outbox?.recipientUserId).toBe(owner);
        expect(outbox?.payload?.commentId).toBe(comment.id);
        expect(outbox?.payload?.rootType).toBe("post");
        expect(outbox?.payload?.rootId).toBe(postId);
    });

    it("verifies reply recipient targets parent comment owner, not root owner", async () => {
        const rootOwner = randomUUID();
        const parentAuthor = randomUUID();
        const replyAuthor = randomUUID();
        const postId = randomUUID();

        await createMockProfile(rootOwner);
        await createMockProfile(parentAuthor);
        await createMockProfile(replyAuthor);

        await dataSource.query(
            `INSERT INTO post (id, profileUserId, gameId, content, createdAt, updatedAt)
             VALUES (?, ?, 1, 'Post for reply test', NOW(), NOW())`,
            [postId, rootOwner],
        );

        // Parent comment by parentAuthor
        const parent = await service.create(parentAuthor, {
            sourceType: CommentSourceType.POST,
            sourceId: postId,
            content: "Top level comment",
        });

        // Reply by replyAuthor
        const reply = await service.create(replyAuthor, {
            sourceType: CommentSourceType.POST,
            sourceId: postId,
            childOf: parent.id,
            content: "Reply to top level",
        });

        const outbox = await dataSource
            .getRepository(NotificationOutbox)
            .findOne({
                where: { actorUserId: replyAuthor },
                order: { createdAt: "DESC" },
            });

        expect(outbox).not.toBeNull();
        expect(outbox?.eventType).toBe("comment.replied");
        expect(outbox?.recipientUserId).toBe(parentAuthor); // NOT rootOwner!
        expect(outbox?.payload?.commentId).toBe(reply.id);
        expect(outbox?.payload?.parentCommentId).toBe(parent.id);
        expect(outbox?.payload?.rootType).toBe("post");
        expect(outbox?.payload?.rootId).toBe(postId);
    });

    it("suppresses self-action notifications without failing comment creation", async () => {
        const owner = randomUUID();
        const postId = randomUUID();

        await createMockProfile(owner);

        await dataSource.query(
            `INSERT INTO post (id, profileUserId, gameId, content, createdAt, updatedAt)
             VALUES (?, ?, 1, 'Self comment test', NOW(), NOW())`,
            [postId, owner],
        );

        // Owner comments on own post
        const comment = await service.create(owner, {
            sourceType: CommentSourceType.POST,
            sourceId: postId,
            content: "My own comment",
        });

        expect(comment.id).toBeDefined();

        // No outbox event for self-comment
        const outbox = await dataSource
            .getRepository(NotificationOutbox)
            .findOne({
                where: { actorUserId: owner, eventType: "comment.created" },
            });
        expect(outbox).toBeNull();

        // Owner replies to own comment
        const reply = await service.create(owner, {
            sourceType: CommentSourceType.POST,
            sourceId: postId,
            childOf: comment.id,
            content: "My reply to myself",
        });
        expect(reply.id).toBeDefined();

        const replyOutbox = await dataSource
            .getRepository(NotificationOutbox)
            .findOne({
                where: { actorUserId: owner, eventType: "comment.replied" },
            });
        expect(replyOutbox).toBeNull();
    });

    it("rejects mismatched roots with 400 Bad Request", async () => {
        const user1 = randomUUID();
        const user2 = randomUUID();
        const post1 = randomUUID();
        const post2 = randomUUID();

        await createMockProfile(user1);
        await createMockProfile(user2);

        await dataSource.query(
            `INSERT INTO post (id, profileUserId, gameId, content, createdAt, updatedAt)
             VALUES (?, ?, 1, 'Post 1', NOW(), NOW()), (?, ?, 1, 'Post 2', NOW(), NOW())`,
            [post1, user1, post2, user2],
        );

        // Comment on post1
        const commentPost1 = await service.create(user2, {
            sourceType: CommentSourceType.POST,
            sourceId: post1,
            content: "Comment on post1",
        });

        // Attempt to reply on post2 targeting comment on post1
        await expect(
            service.create(user1, {
                sourceType: CommentSourceType.POST,
                sourceId: post2,
                childOf: commentPost1.id,
                content: "Illegal cross-post reply",
            }),
        ).rejects.toThrow("Parent comment belongs to a different root");
    });

    it("rolls back the transaction if intent append fails", async () => {
        const owner = randomUUID();
        const commenter = randomUUID();
        const postId = randomUUID();

        await createMockProfile(owner);
        await createMockProfile(commenter);

        await dataSource.query(
            `INSERT INTO post (id, profileUserId, gameId, content, createdAt, updatedAt)
             VALUES (?, ?, 1, 'Post for rollback test', NOW(), NOW())`,
            [postId, owner],
        );

        const spy = jest
            .spyOn(outboxModule, "appendNotificationIntent")
            .mockRejectedValueOnce(new Error("Simulated append failure"));

        try {
            await expect(
                service.create(commenter, {
                    sourceType: CommentSourceType.POST,
                    sourceId: postId,
                    content: "This comment will fail to commit",
                }),
            ).rejects.toThrow("Simulated append failure");

            // Verify no comment was saved!
            const count = await dataSource.getRepository(PostComment).count({
                where: { postId, profileUserId: commenter },
            });
            expect(count).toBe(0);
        } finally {
            spy.mockRestore();
        }
    });

    it("rejects comments on an activity the commenter cannot see and allows followers", async () => {
        const owner = randomUUID();
        const actor = randomUUID();
        const follower = randomUUID();
        const activityEnqueue = jest.fn(async () => undefined);
        const usedService = new CommentService(
            dataSource,
            createLibraryAccessService(dataSource),
            { enqueue: activityEnqueue } as any,
        );
        for (const userId of [owner, actor, follower]) {
            await createMockProfile(userId);
        }
        await dataSource.query(
            "INSERT IGNORE INTO library (userId) VALUES (?)",
            [owner],
        );
        const entryId = randomUUID();
        await dataSource.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, visibility) VALUES (?, 1, ?, ?)",
            [entryId, owner, LibraryVisibility.Followers],
        );
        const activityId = randomUUID();
        await dataSource.query(
            "INSERT INTO activity (id, profileUserId, type, collectionEntryId) VALUES (?, ?, 'collection_entry', ?)",
            [activityId, owner, entryId],
        );
        await dataSource.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
            [follower, owner],
        );

        await expect(
            usedService.create(actor, {
                sourceType: CommentSourceType.ACTIVITY,
                sourceId: activityId,
                content: "Comment on hidden activity",
            }),
        ).rejects.toThrow("Target activity not found");
        expect(
            await dataSource.getRepository(ActivityComment).countBy({
                activityId,
            }),
        ).toBe(0);
        expect(
            await dataSource.getRepository(NotificationOutbox).countBy({
                actorUserId: actor,
            }),
        ).toBe(0);

        const comment = await usedService.create(follower, {
            sourceType: CommentSourceType.ACTIVITY,
            sourceId: activityId,
            content: "Follower comment",
        });
        expect(comment.id).toBeDefined();
        expect(activityEnqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.ACTIVITY_COMMENT,
            comment.id,
        );
        expect(
            await dataSource.getRepository(NotificationOutbox).findOneBy({
                actorUserId: follower,
                eventType: "comment.created",
                recipientUserId: owner,
            }),
        ).not.toBeNull();
    });

    it("evaluates the author's comments_written achievements after commenting", async () => {
        const owner = randomUUID();
        const commenter = randomUUID();
        const postId = randomUUID();
        await createMockProfile(owner);
        await createMockProfile(commenter);
        await dataSource.query(
            `INSERT INTO post (id, profileUserId, gameId, content) VALUES (?, ?, 1, 'Post')`,
            [postId, owner],
        );
        const achievements = { addTrackingJob: jest.fn() };

        await new CommentService(
            dataSource,
            createLibraryAccessService(dataSource),
            { enqueue: jest.fn() } as any,
            undefined,
            achievements as any,
        ).create(commenter, {
            sourceType: CommentSourceType.POST,
            sourceId: postId,
            content: "Nice",
        });

        expect(achievements.addTrackingJob).toHaveBeenCalledWith({
            userId: commenter,
            metric: "comments_written",
        });
    });

    it("enqueues review comment translations", async () => {
        const owner = randomUUID();
        const commenter = randomUUID();
        await createMockProfile(owner);
        await createMockProfile(commenter);
        await dataSource.query(
            "INSERT IGNORE INTO library (userId) VALUES (?)",
            [owner],
        );
        const entryId = randomUUID();
        await dataSource.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId) VALUES (?, 1, ?)",
            [entryId, owner],
        );
        const reviewId = randomUUID();
        await dataSource.query(
            `INSERT INTO review (id, profileUserId, gameId, content, rating, collectionEntryId)
             VALUES (?, ?, 1, 'Review', 4, ?)`,
            [reviewId, owner, entryId],
        );

        const comment = await service.create(commenter, {
            sourceType: CommentSourceType.REVIEW,
            sourceId: reviewId,
            content: "Review comment",
        });

        expect(enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.REVIEW_COMMENT,
            comment.id,
        );
    });

    it("enqueues an edit only when the author's comment changed", async () => {
        const owner = randomUUID();
        const commenter = randomUUID();
        const postId = randomUUID();
        await createMockProfile(owner);
        await createMockProfile(commenter);
        await dataSource.query(
            `INSERT INTO post (id, profileUserId, gameId, content, createdAt, updatedAt)
             VALUES (?, ?, 1, 'Post', NOW(), NOW())`,
            [postId, owner],
        );
        const comment = await service.create(commenter, {
            sourceType: CommentSourceType.POST,
            sourceId: postId,
            content: "Original",
        });
        enqueue.mockClear();

        await service.update(owner, comment.id, {
            sourceType: CommentSourceType.POST,
            content: "Hijacked",
        });
        expect(enqueue).not.toHaveBeenCalled();

        await service.update(commenter, comment.id, {
            sourceType: CommentSourceType.POST,
            content: "Edited",
        });
        expect(enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.POST_COMMENT,
            comment.id,
        );
    });

    it("notifies both the answered person and the thread's author, once each", async () => {
        const [owner, threadAuthor, answered, writer] = Array.from(
            { length: 4 },
            () => randomUUID(),
        );
        for (const id of [owner, threadAuthor, answered, writer])
            await createMockProfile(id);
        const postId = randomUUID();
        await dataSource.query(
            `INSERT INTO post (id, profileUserId, gameId, content, createdAt, updatedAt)
             VALUES (?, ?, 1, 'Post', NOW(), NOW())`,
            [postId, owner],
        );
        const base = { sourceType: CommentSourceType.POST, sourceId: postId };
        const thread = await service.create(threadAuthor, {
            ...base,
            content: "Thread",
        });
        const first = await service.create(answered, {
            ...base,
            content: "First reply",
            childOf: thread.id,
        });
        await service.create(writer, {
            ...base,
            content: "@answered hi",
            childOf: thread.id,
            replyToId: first.id,
        });

        const intents = await dataSource
            .getRepository(NotificationOutbox)
            .find({
                where: { actorUserId: writer },
            });
        expect(
            intents.map((intent) => [
                intent.recipientUserId,
                intent.payload.repliedCommentId,
            ]),
        ).toEqual(
            expect.arrayContaining([
                [answered, first.id],
                [threadAuthor, undefined],
            ]),
        );
        expect(intents).toHaveLength(2);

        const otherThread = await service.create(threadAuthor, {
            ...base,
            content: "Other thread",
        });
        await expect(
            service.create(writer, {
                ...base,
                content: "Wrong thread",
                childOf: otherThread.id,
                replyToId: first.id,
            }),
        ).rejects.toThrow("not part of this thread");
    });
});
