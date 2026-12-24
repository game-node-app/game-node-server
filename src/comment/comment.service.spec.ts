import { BadRequestException, HttpException, HttpStatus } from "@nestjs/common";
import { DataSource } from "typeorm";
import { LibraryAccessService } from "../libraries/library-access.service";
import {
    LibraryAudience,
    LibraryVisibility,
} from "../libraries/library-visibility.constants";
import { CommentSourceType } from "./comment.constants";
import { CommentController } from "./comment.controller";
import { CommentService } from "./comment.service";
import { decodeCommentCursor } from "./comment-cursor";
import { ActivityComment } from "./entity/activity-comment.entity";
import { PostComment } from "./entity/post-comment.entity";
import { ReviewComment } from "./entity/review-comment.entity";

type ActivityVisibilityRow = {
    profileUserId: string;
    postId: string | null;
    visiblePostId: string | null;
    collectionId: string | null;
    collectionIsPublic: number | boolean | null;
    collectionLibraryUserId: string | null;
    collectionEntryId: string | null;
    entryLibraryUserId: string | null;
    entryVisibility: LibraryVisibility | null;
    obtainedGameAchievementActivityId: number | null;
    achievementGameId: number | string | null;
};

function makeActivityRow(
    overrides: Partial<ActivityVisibilityRow> = {},
): ActivityVisibilityRow {
    return {
        profileUserId: "owner-1",
        postId: null,
        visiblePostId: null,
        collectionId: null,
        collectionIsPublic: null,
        collectionLibraryUserId: null,
        collectionEntryId: null,
        entryLibraryUserId: null,
        entryVisibility: null,
        obtainedGameAchievementActivityId: null,
        achievementGameId: null,
        ...overrides,
    };
}

function makeQueryBuilder() {
    const queryBuilder: Record<string, jest.Mock> = {};
    for (const method of [
        "leftJoinAndSelect",
        "where",
        "andWhere",
        "addSelect",
        "orderBy",
        "addOrderBy",
        "limit",
    ]) {
        queryBuilder[method] = jest.fn(() => queryBuilder);
    }
    queryBuilder.getRawAndEntities = jest.fn();
    return queryBuilder;
}

function makeHarness() {
    const activityRepo = {
        findAndCount: jest.fn(),
        findOneBy: jest.fn(),
        find: jest.fn(),
        count: jest.fn(),
        createQueryBuilder: jest.fn(),
    };
    const postRepo = {
        findAndCount: jest.fn(),
        findOneBy: jest.fn(),
        find: jest.fn(),
        count: jest.fn(),
        createQueryBuilder: jest.fn(),
    };
    const reviewRepo = {
        findAndCount: jest.fn(),
        findOneBy: jest.fn(),
        find: jest.fn(),
        count: jest.fn(),
        createQueryBuilder: jest.fn(),
    };
    const query = jest.fn();
    const dataSource = {
        query,
        getRepository: jest.fn((entity: unknown) => {
            if (entity === ActivityComment) return activityRepo;
            if (entity === PostComment) return postRepo;
            if (entity === ReviewComment) return reviewRepo;
            throw new Error(`Unexpected repository: ${String(entity)}`);
        }),
    };
    const libraryAccess = {
        resolve: jest.fn(),
        hiddenGameIdsForViewer: jest.fn(),
    };
    const service = new CommentService(
        dataSource as unknown as DataSource,
        libraryAccess as unknown as LibraryAccessService,
        { enqueue: jest.fn() } as any,
    );

    return {
        service,
        query,
        activityRepo,
        postRepo,
        reviewRepo,
        libraryAccess,
    };
}

describe("CommentService read visibility", () => {
    it("returns an empty page for comments on a hidden collection-entry activity and allows followers", async () => {
        const { service, query, activityRepo, libraryAccess } = makeHarness();
        query.mockResolvedValue([
            makeActivityRow({
                collectionEntryId: "entry-1",
                entryLibraryUserId: "owner-1",
                entryVisibility: LibraryVisibility.Followers,
            }),
        ]);
        libraryAccess.resolve
            .mockResolvedValueOnce({
                audience: LibraryAudience.Everyone,
                libraryVisibility: LibraryVisibility.Public,
                canViewLibrary: true,
                visibleEntryLevels: [LibraryVisibility.Public],
            })
            .mockResolvedValueOnce({
                audience: LibraryAudience.Follower,
                libraryVisibility: LibraryVisibility.Public,
                canViewLibrary: true,
                visibleEntryLevels: [
                    LibraryVisibility.Public,
                    LibraryVisibility.Followers,
                ],
            });
        activityRepo.findAndCount.mockResolvedValue([[{ id: "c-1" }], 1]);

        await expect(
            service.findAll(
                { sourceType: CommentSourceType.ACTIVITY, sourceId: "act-1" },
                undefined,
            ),
        ).resolves.toEqual([[], 0]);
        expect(activityRepo.findAndCount).not.toHaveBeenCalled();

        await expect(
            service.findAll(
                { sourceType: CommentSourceType.ACTIVITY, sourceId: "act-1" },
                "follower-1",
            ),
        ).resolves.toEqual([[{ id: "c-1" }], 1]);
        expect(activityRepo.findAndCount).toHaveBeenCalledTimes(1);
    });

    it("hides comments on private collection activities from non-owners but allows the owner", async () => {
        const { service, query, activityRepo, libraryAccess } = makeHarness();
        query.mockResolvedValue([
            makeActivityRow({
                collectionId: "col-1",
                collectionIsPublic: 0,
                collectionLibraryUserId: "owner-1",
                collectionEntryId: "entry-1",
                entryLibraryUserId: "owner-1",
                entryVisibility: LibraryVisibility.Public,
            }),
        ]);
        libraryAccess.resolve.mockResolvedValue({
            audience: LibraryAudience.Owner,
            libraryVisibility: LibraryVisibility.Private,
            canViewLibrary: true,
            visibleEntryLevels: [
                LibraryVisibility.Public,
                LibraryVisibility.Followers,
                LibraryVisibility.Private,
            ],
        });
        activityRepo.findAndCount.mockResolvedValue([[{ id: "c-1" }], 1]);

        await expect(
            service.findAll(
                { sourceType: CommentSourceType.ACTIVITY, sourceId: "act-1" },
                "stranger-1",
            ),
        ).resolves.toEqual([[], 0]);
        expect(activityRepo.findAndCount).not.toHaveBeenCalled();

        await expect(
            service.findAll(
                { sourceType: CommentSourceType.ACTIVITY, sourceId: "act-1" },
                "owner-1",
            ),
        ).resolves.toEqual([[{ id: "c-1" }], 1]);
    });

    it("hides comments on obtained game achievement activities when the game or library is hidden", async () => {
        const { service, query, activityRepo, libraryAccess } = makeHarness();
        query.mockResolvedValue([
            makeActivityRow({
                obtainedGameAchievementActivityId: 42,
                achievementGameId: 99,
            }),
        ]);
        libraryAccess.hiddenGameIdsForViewer
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce([99])
            .mockResolvedValueOnce([12]);
        activityRepo.findAndCount.mockResolvedValue([[{ id: "c-1" }], 1]);

        await expect(
            service.findAll(
                { sourceType: CommentSourceType.ACTIVITY, sourceId: "act-1" },
                undefined,
            ),
        ).resolves.toEqual([[], 0]);
        await expect(
            service.findAll(
                { sourceType: CommentSourceType.ACTIVITY, sourceId: "act-1" },
                "stranger-1",
            ),
        ).resolves.toEqual([[], 0]);
        expect(activityRepo.findAndCount).not.toHaveBeenCalled();

        await expect(
            service.findAll(
                { sourceType: CommentSourceType.ACTIVITY, sourceId: "act-1" },
                "follower-1",
            ),
        ).resolves.toEqual([[{ id: "c-1" }], 1]);
    });

    it("returns 404 from findOneByIdOrFail when the comment's activity is hidden or its post is soft-deleted", async () => {
        const { service, query, activityRepo, postRepo, libraryAccess } =
            makeHarness();
        activityRepo.findOneBy.mockResolvedValue({
            id: "c-act",
            activityId: "act-1",
        });
        query.mockResolvedValueOnce([
            makeActivityRow({
                collectionEntryId: "entry-1",
                entryLibraryUserId: "owner-1",
                entryVisibility: LibraryVisibility.Private,
            }),
        ]);
        libraryAccess.resolve.mockResolvedValueOnce({
            audience: LibraryAudience.Everyone,
            libraryVisibility: LibraryVisibility.Public,
            canViewLibrary: true,
            visibleEntryLevels: [LibraryVisibility.Public],
        });

        await expect(
            service.findOneByIdOrFail(
                CommentSourceType.ACTIVITY,
                "c-act",
                "stranger-1",
            ),
        ).rejects.toThrow(
            new HttpException(
                "No comment found for given criteria",
                HttpStatus.NOT_FOUND,
            ),
        );

        postRepo.findOneBy.mockResolvedValue({
            id: "c-post",
            postId: "post-deleted",
        });
        query.mockResolvedValueOnce([]);

        await expect(
            service.findOneByIdOrFail(
                CommentSourceType.POST,
                "c-post",
                undefined,
            ),
        ).rejects.toThrow(
            new HttpException(
                "No comment found for given criteria",
                HttpStatus.NOT_FOUND,
            ),
        );
    });

    it("returns no children when the parent comment belongs to a hidden activity or deleted post", async () => {
        const { service, query, activityRepo, postRepo, libraryAccess } =
            makeHarness();
        activityRepo.findOneBy.mockResolvedValue({
            id: "c-parent",
            activityId: "act-1",
        });
        query.mockResolvedValueOnce([
            makeActivityRow({
                collectionEntryId: "entry-1",
                entryLibraryUserId: "owner-1",
                entryVisibility: LibraryVisibility.Private,
            }),
        ]);
        libraryAccess.resolve.mockResolvedValueOnce({
            audience: LibraryAudience.Everyone,
            libraryVisibility: LibraryVisibility.Public,
            canViewLibrary: true,
            visibleEntryLevels: [LibraryVisibility.Public],
        });

        await expect(
            service.findAllChildrenById(
                CommentSourceType.ACTIVITY,
                "c-parent",
                {},
                undefined,
            ),
        ).resolves.toEqual([]);
        expect(activityRepo.find).not.toHaveBeenCalled();

        postRepo.findOneBy.mockResolvedValue({
            id: "c-post-parent",
            postId: "post-deleted",
        });
        query.mockResolvedValueOnce([]);

        await expect(
            service.findAllChildrenById(
                CommentSourceType.POST,
                "c-post-parent",
                {},
                "viewer-1",
            ),
        ).resolves.toEqual([]);
        expect(postRepo.find).not.toHaveBeenCalled();
    });

    it("reads review comments without querying activity or post tables", async () => {
        const { service, query, reviewRepo } = makeHarness();
        reviewRepo.findAndCount.mockResolvedValue([[{ id: "c-rev" }], 1]);

        await expect(
            service.findAll(
                { sourceType: CommentSourceType.REVIEW, sourceId: "rev-1" },
                undefined,
            ),
        ).resolves.toEqual([[{ id: "c-rev" }], 1]);
        expect(query).not.toHaveBeenCalled();
    });

    it("filters activity comment ids in batch without per-owner queries", async () => {
        const { service, query, libraryAccess } = makeHarness();
        const batchRows = [
            {
                commentId: "c-public",
                ...makeActivityRow({
                    collectionEntryId: "entry-pub",
                    entryLibraryUserId: "owner-1",
                    entryVisibility: LibraryVisibility.Public,
                }),
                collectionLibraryVisibility: null,
                entryLibraryVisibility: LibraryVisibility.Public,
                achievementLibraryVisibility: null,
                achievementEntryVisibility: null,
            },
            {
                commentId: "c-followers",
                ...makeActivityRow({
                    collectionEntryId: "entry-fol",
                    entryLibraryUserId: "owner-1",
                    entryVisibility: LibraryVisibility.Followers,
                }),
                collectionLibraryVisibility: null,
                entryLibraryVisibility: LibraryVisibility.Public,
                achievementLibraryVisibility: null,
                achievementEntryVisibility: null,
            },
            {
                commentId: "c-private-col",
                ...makeActivityRow({
                    collectionId: "col-priv",
                    collectionIsPublic: 0,
                    collectionLibraryUserId: "owner-1",
                }),
                collectionLibraryVisibility: LibraryVisibility.Public,
                entryLibraryVisibility: null,
                achievementLibraryVisibility: null,
                achievementEntryVisibility: null,
            },
            {
                commentId: "c-deleted-post",
                ...makeActivityRow({
                    postId: "post-del",
                    visiblePostId: null,
                }),
                collectionLibraryVisibility: null,
                entryLibraryVisibility: null,
                achievementLibraryVisibility: null,
                achievementEntryVisibility: null,
            },
            {
                commentId: "c-hidden-ach",
                ...makeActivityRow({
                    profileUserId: "owner-2",
                    obtainedGameAchievementActivityId: 7,
                    achievementGameId: 99,
                }),
                collectionLibraryVisibility: null,
                entryLibraryVisibility: null,
                achievementLibraryVisibility: LibraryVisibility.Public,
                achievementEntryVisibility: LibraryVisibility.Followers,
            },
        ];
        const ids = batchRows.map((row) => row.commentId);

        // Anonymous: 1 SQL query total, no user_follow lookup.
        query.mockResolvedValueOnce(batchRows);
        await expect(
            service.filterVisibleCommentIds(
                CommentSourceType.ACTIVITY,
                undefined,
                ids,
            ),
        ).resolves.toEqual(["c-public"]);
        expect(query).toHaveBeenCalledTimes(1);

        // Signed-in follower: 1 join query + 1 batched user_follow query across distinct owners.
        query
            .mockResolvedValueOnce(batchRows)
            .mockResolvedValueOnce([{ followedUserId: "owner-1" }]);
        await expect(
            service.filterVisibleCommentIds(
                CommentSourceType.ACTIVITY,
                "follower-1",
                ids,
            ),
        ).resolves.toEqual(["c-public", "c-followers"]);
        expect(query).toHaveBeenCalledTimes(3);
        expect(query).toHaveBeenNthCalledWith(
            3,
            expect.stringContaining("FROM user_follow"),
            ["follower-1", ["owner-1", "owner-2"]],
        );
        expect(libraryAccess.resolve).not.toHaveBeenCalled();
        expect(libraryAccess.hiddenGameIdsForViewer).not.toHaveBeenCalled();
    });

    it("filters post comment ids to comments on non-deleted posts", async () => {
        const { service, query } = makeHarness();
        query.mockResolvedValue([{ id: "c-live" }]);

        await expect(
            service.filterVisibleCommentIds(CommentSourceType.POST, undefined, [
                "c-live",
                "c-deleted",
            ]),
        ).resolves.toEqual(["c-live"]);
        expect(query).toHaveBeenCalledWith(
            expect.stringContaining("p.deletedAt IS NULL"),
            [["c-live", "c-deleted"]],
        );
    });
});

describe("CommentService cursor pagination", () => {
    it("returns an empty cursor page without querying comments when the source is unreadable", async () => {
        const { service, query, postRepo } = makeHarness();
        query.mockResolvedValueOnce([]);

        await expect(
            service.findAllCursor(
                {
                    sourceType: CommentSourceType.POST,
                    sourceId: "post-deleted",
                },
                undefined,
            ),
        ).resolves.toEqual({
            data: [],
            nextCursor: null,
            hasNextPage: false,
            totalItems: 0,
        });
        expect(postRepo.createQueryBuilder).not.toHaveBeenCalled();
        expect(postRepo.count).not.toHaveBeenCalled();
    });

    it("queries top-level comments chronologically after the cursor and reports pagination metadata", async () => {
        const { service, reviewRepo } = makeHarness();
        const queryBuilder = makeQueryBuilder();
        reviewRepo.createQueryBuilder.mockReturnValue(queryBuilder);
        reviewRepo.count.mockResolvedValue(5);
        const child = {
            id: "reply-1",
            childOfId: "comment-2",
            createdAt: new Date("2026-12-15T12:00:30Z"),
        };
        reviewRepo.find.mockResolvedValue([child]);
        const first = {
            id: "comment-2",
            createdAt: new Date("2026-12-15T12:00:00Z"),
        };
        const second = {
            id: "comment-3",
            createdAt: new Date("2026-12-15T12:01:00Z"),
        };
        const third = {
            id: "comment-4",
            createdAt: new Date("2026-12-15T12:02:00Z"),
        };
        queryBuilder.getRawAndEntities.mockResolvedValue({
            entities: [first, second, third],
            raw: [
                {
                    comment_id: "comment-2",
                    comment_cursor_created_at: "2026-12-15 12:00:00.000000",
                },
                {
                    comment_id: "comment-3",
                    comment_cursor_created_at: "2026-12-15 12:01:00.500000",
                },
                {
                    comment_id: "comment-4",
                    comment_cursor_created_at: "2026-12-15 12:02:00.000000",
                },
            ],
        });

        const result = await service.findAllCursor(
            {
                sourceType: CommentSourceType.REVIEW,
                sourceId: "review-1",
                cursor: Buffer.from(
                    "2026-12-15 12:00:00.000000|comment-1",
                ).toString("base64url"),
                limit: 2,
            },
            "viewer-1",
        );

        expect(result.data).toEqual([
            { ...first, parentOf: [child] },
            { ...second, parentOf: [] },
        ]);
        expect(result.hasNextPage).toBe(true);
        expect(result.totalItems).toBe(5);
        expect(result.nextCursor).not.toBeNull();
        expect(decodeCommentCursor(result.nextCursor!)).toEqual({
            createdAt: "2026-12-15 12:01:00.500000",
            id: "comment-3",
        });
        expect(reviewRepo.createQueryBuilder).toHaveBeenCalledWith("comment");
        expect(queryBuilder.leftJoinAndSelect).not.toHaveBeenCalled();
        expect(reviewRepo.find).toHaveBeenCalledWith({
            where: { childOfId: expect.anything() },
            order: { createdAt: "ASC", id: "ASC" },
        });
        expect(queryBuilder.andWhere).toHaveBeenCalledWith(
            "comment.childOfId IS NULL",
        );
        expect(queryBuilder.andWhere).toHaveBeenCalledWith(
            "comment.createdAt >= :cursorCreatedAt AND (comment.createdAt > :cursorCreatedAt OR comment.id > :cursorId)",
            {
                cursorCreatedAt: "2026-12-15 12:00:00.000000",
                cursorId: "comment-1",
            },
        );
        expect(queryBuilder.orderBy).toHaveBeenCalledWith(
            "comment.createdAt",
            "ASC",
        );
        expect(queryBuilder.addOrderBy).toHaveBeenCalledWith(
            "comment.id",
            "ASC",
        );
        expect(queryBuilder.limit).toHaveBeenCalledWith(3);
        expect(reviewRepo.count).toHaveBeenCalledWith({
            where: { reviewId: "review-1", childOfId: expect.anything() },
        });
    });

    it("throws BadRequestException for an invalid cursor before querying comments or checking readability", async () => {
        const { service, reviewRepo, query } = makeHarness();
        query.mockResolvedValueOnce([]);

        await expect(
            service.findAllCursor(
                {
                    sourceType: CommentSourceType.ACTIVITY,
                    sourceId: "hidden-activity",
                    cursor: Buffer.from("missing-separator").toString(
                        "base64url",
                    ),
                },
                undefined,
            ),
        ).rejects.toThrow(BadRequestException);
        expect(query).not.toHaveBeenCalled();
        expect(reviewRepo.createQueryBuilder).not.toHaveBeenCalled();
        expect(reviewRepo.count).not.toHaveBeenCalled();
    });
});

describe("CommentController viewer forwarding", () => {
    it("passes the session user id (or undefined for guests) to CommentService reads", async () => {
        const commentService = {
            findAll: jest.fn(async () => [[], 0]),
            findOneByIdOrFail: jest.fn(async () => ({ id: "c-1" })),
            findAllChildrenById: jest.fn(async () => []),
        };
        const controller = new CommentController(
            commentService as unknown as CommentService,
        );
        const session = { getUserId: () => "viewer-1" } as any;

        await controller.findAll(session, {
            sourceType: CommentSourceType.ACTIVITY,
            sourceId: "act-1",
        });
        await controller.findOneById(
            undefined,
            CommentSourceType.ACTIVITY,
            "c-1",
        );
        await controller.findAllChildrenById(
            session,
            CommentSourceType.ACTIVITY,
            "c-1",
            {},
        );

        expect(commentService.findAll).toHaveBeenCalledWith(
            { sourceType: CommentSourceType.ACTIVITY, sourceId: "act-1" },
            "viewer-1",
        );
        expect(commentService.findOneByIdOrFail).toHaveBeenCalledWith(
            CommentSourceType.ACTIVITY,
            "c-1",
            undefined,
        );
        expect(commentService.findAllChildrenById).toHaveBeenCalledWith(
            CommentSourceType.ACTIVITY,
            "c-1",
            {},
            "viewer-1",
        );
    });
});

describe("CommentService HTML sanitization", () => {
    function makeWriteHarness() {
        const savedComments: any[] = [];
        const reviewRepo = {
            findOneBy: jest.fn(async () => ({
                id: "review-1",
                profileUserId: "author-1",
            })),
        };
        const reviewCommentRepo = {
            create: jest.fn((value: any) => value),
            save: jest.fn(async (value: any) => {
                const saved = { id: "comment-1", ...value };
                savedComments.push(saved);
                return saved;
            }),
            update: jest.fn(async () => ({ affected: 1 })),
        };
        const manager = {
            queryRunner: { isTransactionActive: true },
            connection: { options: {} },
            query: jest.fn(async () => ({ insertId: 1 })),
            getRepository: jest.fn((entity: unknown) => {
                if (entity === ReviewComment) return reviewCommentRepo;
                return reviewRepo;
            }),
        };
        const dataSource = {
            getRepository: jest.fn((entity: unknown) => {
                if (entity === ReviewComment) return reviewCommentRepo;
                throw new Error(`Unexpected repository: ${String(entity)}`);
            }),
            transaction: jest.fn(async (run: (m: any) => Promise<any>) =>
                run(manager),
            ),
        };
        const enqueue = jest.fn(async () => undefined);
        const service = new CommentService(
            dataSource as unknown as DataSource,
            {} as LibraryAccessService,
            { enqueue } as any,
        );
        return {
            service,
            dataSource,
            reviewCommentRepo,
            enqueue,
            savedComments,
        };
    }

    it("strips dangerous HTML on create while preserving allowed formatting", async () => {
        const { service, reviewCommentRepo } = makeWriteHarness();

        await service.create("author-1", {
            sourceType: CommentSourceType.REVIEW,
            sourceId: "11111111-1111-4111-8111-111111111111",
            content:
                '<p>Great <strong>review</strong> <a href="javascript:alert(1)" onclick="evil()">bad</a> <a href="https://example.com" title="ok" onmouseover="evil()">link</a></p><script>alert(1)</script><img src="x" onerror="alert(1)"><iframe src="https://evil.test"></iframe>',
        });

        expect(reviewCommentRepo.create).toHaveBeenCalledWith(
            expect.objectContaining({
                content:
                    '<p>Great <strong>review</strong> <a>bad</a> <a href="https://example.com" title="ok">link</a></p>',
            }),
        );
    });

    it("rejects create payloads with no visible text after sanitization", async () => {
        const { service, dataSource } = makeWriteHarness();

        await expect(
            service.create("author-1", {
                sourceType: CommentSourceType.REVIEW,
                sourceId: "11111111-1111-4111-8111-111111111111",
                content: '<script>alert(1)</script><img src="x" onerror="x">',
            }),
        ).rejects.toThrow(BadRequestException);
        expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it("strips dangerous HTML on update and rejects empty sanitized content", async () => {
        const { service, reviewCommentRepo, enqueue } = makeWriteHarness();

        await service.update("author-1", "comment-1", {
            sourceType: CommentSourceType.REVIEW,
            content:
                '<p>Updated</p><svg onload="alert(1)"></svg><script>x()</script>',
        });

        expect(reviewCommentRepo.update).toHaveBeenCalledWith(
            { profileUserId: "author-1", id: "comment-1" },
            { content: "<p>Updated</p>" },
        );
        expect(enqueue).toHaveBeenCalledTimes(1);

        reviewCommentRepo.update.mockClear();
        enqueue.mockClear();

        await expect(
            service.update("author-1", "comment-1", {
                sourceType: CommentSourceType.REVIEW,
                content: '<img src="x" onerror="alert(1)">',
            }),
        ).rejects.toThrow(BadRequestException);
        expect(reviewCommentRepo.update).not.toHaveBeenCalled();
        expect(enqueue).not.toHaveBeenCalled();
    });
});
