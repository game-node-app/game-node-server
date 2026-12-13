import { HttpException, HttpStatus } from "@nestjs/common";
import { DataSource } from "typeorm";
import { LibraryAccessService } from "../libraries/library-access.service";
import {
    LibraryAudience,
    LibraryVisibility,
} from "../libraries/library-visibility.constants";
import { CommentSourceType } from "./comment.constants";
import { CommentController } from "./comment.controller";
import { CommentService } from "./comment.service";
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

function makeHarness() {
    const activityRepo = {
        findAndCount: jest.fn(),
        findOneBy: jest.fn(),
        find: jest.fn(),
    };
    const postRepo = {
        findAndCount: jest.fn(),
        findOneBy: jest.fn(),
        find: jest.fn(),
    };
    const reviewRepo = {
        findAndCount: jest.fn(),
        findOneBy: jest.fn(),
        find: jest.fn(),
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
