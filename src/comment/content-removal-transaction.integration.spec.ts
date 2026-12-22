import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import {
    createLibraryAccessService,
    createNotificationTestDataSource,
} from "../../test/notifications/notification-test-harness";
import { ReviewsService } from "../reviews/reviews.service";
import { Review } from "../reviews/entities/review.entity";
import { PostsService } from "../posts/posts.service";
import { Post } from "../posts/entity/post.entity";
import { CommentService } from "./comment.service";
import { CommentSourceType } from "./comment.constants";
import { NotificationsLifecycleService } from "../notifications/notifications-lifecycle.service";
import { NotificationInbox } from "../notifications/entity/notification-inbox.entity";
import { NotificationEvent } from "../notifications/entity/notification-event.entity";

describe("content removal inside the caller's transaction", () => {
    let dataSource: DataSource;
    let reviews: ReviewsService;
    let posts: PostsService;
    let comments: CommentService;

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        const queue = {
            register: jest.fn(),
            addTrackingJob: jest.fn(),
            enqueueEvaluation: jest.fn(),
        };
        const lifecycle = new NotificationsLifecycleService(
            dataSource.getRepository(NotificationInbox),
            dataSource.getRepository(NotificationEvent),
            dataSource,
        );
        const entryId = randomUUID();
        const fixtureUser = randomUUID();
        await dataSource.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [fixtureUser, `fixture_${fixtureUser.slice(0, 8)}`],
        );
        await dataSource.query("INSERT INTO library (userId) VALUES (?)", [
            fixtureUser,
        ]);
        await dataSource.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, 1, ?, 'planned')",
            [entryId, fixtureUser],
        );
        reviews = new ReviewsService(
            dataSource.getRepository(Review),
            queue as any,
            {
                findOneByUserIdAndGameIdOrFail: async () => ({ id: entryId }),
            } as any,
            queue as any,
            { registerLevelExpIncreaseActivity: jest.fn() } as any,
            { enqueue: jest.fn() } as any,
            lifecycle,
            queue as any,
        );
        posts = new PostsService(
            dataSource.getRepository(Post) as any,
            queue as any,
            { enqueue: jest.fn() } as any,
            {} as any,
            lifecycle,
        );
        comments = new CommentService(
            dataSource,
            createLibraryAccessService(dataSource),
            { enqueue: jest.fn() } as any,
            lifecycle,
        );
    });

    afterAll(async () => {
        if (dataSource?.isInitialized) await dataSource.destroy();
    });

    async function createProfile() {
        const userId = randomUUID();
        await dataSource.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [userId, `user_${userId.slice(0, 8)}`],
        );
        return userId;
    }

    async function createInbox(
        subjectType: string,
        subjectId: string,
        rootType: string,
        rootId: string,
    ) {
        const recipientUserId = randomUUID();
        await dataSource.query(
            `INSERT INTO notification_inbox
             (recipientUserId, groupKey, type, subjectType, subjectId, rootType, rootId, actorIds, lastEventAt, isVisible)
             VALUES (?, ?, 'test', ?, ?, ?, ?, '[]', NOW(3), 1)`,
            [
                recipientUserId,
                `${subjectType}:${subjectId}`,
                subjectType,
                subjectId,
                rootType,
                rootId,
            ],
        );
        const [row] = await dataSource.query(
            "SELECT id FROM notification_inbox WHERE recipientUserId = ?",
            [recipientUserId],
        );
        return Number(row.id);
    }

    async function isStatisticsActive(targetId: number | null) {
        const [row] = await dataSource.query(
            "SELECT isActive FROM statistics_target WHERE id = ?",
            [targetId],
        );
        return Boolean(Number(row.isActive));
    }

    async function isInboxVisible(inboxId: number) {
        const [row] = await dataSource.query(
            "SELECT isVisible FROM notification_inbox WHERE id = ?",
            [inboxId],
        );
        return Boolean(Number(row.isVisible));
    }

    async function rollBack(work: (manager: any) => Promise<void>) {
        await expect(
            dataSource.transaction(async (manager) => {
                await work(manager);
                throw new Error("outer rollback");
            }),
        ).rejects.toThrow("outer rollback");
    }

    it("keeps a review when the caller rolls back and removes it when the caller commits", async () => {
        const author = await createProfile();
        await reviews.createOrUpdate(author, { gameId: 1, rating: 4 } as any);
        const review = await dataSource
            .getRepository(Review)
            .findOneByOrFail({ profileUserId: author });
        const inboxId = await createInbox(
            "review",
            review.id,
            "review",
            review.id,
        );

        await rollBack((manager) => reviews.delete(author, review.id, manager));

        expect(
            await dataSource.getRepository(Review).countBy({ id: review.id }),
        ).toBe(1);
        expect(await isStatisticsActive(review.statisticsTargetId)).toBe(true);
        expect(await isInboxVisible(inboxId)).toBe(true);

        await dataSource.transaction((manager) =>
            reviews.delete(author, review.id, manager),
        );

        expect(
            await dataSource.getRepository(Review).countBy({ id: review.id }),
        ).toBe(0);
        expect(await isStatisticsActive(review.statisticsTargetId)).toBe(false);
        expect(await isInboxVisible(inboxId)).toBe(false);
    });

    it("keeps a post when the caller rolls back and soft deletes it when the caller commits", async () => {
        const author = await createProfile();
        const post = await posts.create(author, {
            content: "Transaction fixture",
            gameId: 1,
        });
        const inboxId = await createInbox("post", post.id, "post", post.id);

        await rollBack((manager) => posts.delete(author, post.id, manager));

        const [kept] = await dataSource.query(
            "SELECT deletedAt FROM post WHERE id = ?",
            [post.id],
        );
        expect(kept.deletedAt).toBeNull();
        expect(await isStatisticsActive(post.statisticsTargetId)).toBe(true);
        expect(await isInboxVisible(inboxId)).toBe(true);

        await dataSource.transaction((manager) =>
            posts.delete(author, post.id, manager),
        );

        const [removed] = await dataSource.query(
            "SELECT deletedAt FROM post WHERE id = ?",
            [post.id],
        );
        expect(removed.deletedAt).not.toBeNull();
        expect(await isStatisticsActive(post.statisticsTargetId)).toBe(false);
        expect(await isInboxVisible(inboxId)).toBe(false);
    });

    it("keeps a comment when the caller rolls back and deletes it when the caller commits", async () => {
        const author = await createProfile();
        const commenter = await createProfile();
        const post = await posts.create(author, {
            content: "Comment transaction fixture",
            gameId: 1,
        });
        const comment = await comments.create(commenter, {
            sourceType: CommentSourceType.POST,
            sourceId: post.id,
            content: "Comment fixture",
        });
        const inboxId = await createInbox(
            "comment",
            comment.id,
            "post",
            post.id,
        );
        const [stored] = await dataSource.query(
            "SELECT statisticsTargetId FROM post_comment WHERE id = ?",
            [comment.id],
        );

        await rollBack((manager) =>
            comments.delete(
                commenter,
                comment.id,
                {
                    sourceType: CommentSourceType.POST,
                },
                manager,
            ),
        );

        expect(
            await dataSource.query(
                "SELECT COUNT(*) AS count FROM post_comment WHERE id = ?",
                [comment.id],
            ),
        ).toEqual([{ count: 1 }]);
        expect(
            await isStatisticsActive(Number(stored.statisticsTargetId)),
        ).toBe(true);
        expect(await isInboxVisible(inboxId)).toBe(true);

        await dataSource.transaction((manager) =>
            comments.delete(
                commenter,
                comment.id,
                { sourceType: CommentSourceType.POST },
                manager,
            ),
        );

        expect(
            await dataSource.query(
                "SELECT COUNT(*) AS count FROM post_comment WHERE id = ?",
                [comment.id],
            ),
        ).toEqual([{ count: 0 }]);
        expect(
            await isStatisticsActive(Number(stored.statisticsTargetId)),
        ).toBe(false);
        expect(await isInboxVisible(inboxId)).toBe(false);
    });
});
