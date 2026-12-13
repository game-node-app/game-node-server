import { HttpException } from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { ActivitiesFeedService } from "../../activities/activities-feed/activities-feed.service";
import { ActivitiesRepositoryService } from "../../activities/activities-repository/activities-repository.service";
import { BillingService } from "../../billing/billing.service";
import { CommentService } from "../../comment/comment.service";
import { FollowService } from "../../follow/follow.service";
import { LevelService } from "../../level/level.service";
import { LibraryAccessService } from "../../libraries/library-access.service";
import { NotificationsService } from "../../notifications/notifications.service";
import { PostsService } from "../../posts/posts.service";
import { ProfileService } from "../../profile/profile.service";
import {
    ReportCategory,
    ReportSourceType,
} from "../../report/report.constants";
import { ReportService } from "../../report/report.service";
import { ReviewsService } from "../../reviews/reviews.service";
import { SearchService } from "../../search/search.service";
import { StatisticsService } from "../../statistics/statistics.service";
import { registerTools } from "../mcp-registry";
import type {
    McpRegistryDeps,
    McpToolContext,
    McpToolDef,
} from "../mcp-registry";
import { MCP_TOOL_SCOPES } from "../mcp.constants";
import { ProfileSocialTools } from "./profile-social.tools";

const CONTEXT: McpToolContext = { userId: "user-1", roles: [] };

type Registered = {
    config: {
        description: string;
        annotations: object;
        inputSchema: { safeParse: (value: unknown) => { success: boolean } };
    };
    handler: (input: any) => Promise<CallToolResult>;
};

/** Uses the real registry, so lockout, rate limits and annotations go through it. */
function register(
    defs: McpToolDef[],
    ctx: McpToolContext = CONTEXT,
    deps?: Partial<McpRegistryDeps>,
) {
    const registered = new Map<string, Registered>();
    const server = {
        registerTool: (
            name: string,
            config: Registered["config"],
            handler: Registered["handler"],
        ) => registered.set(name, { config, handler }),
    };
    const fallback: McpRegistryDeps = {
        authService: {
            getLockoutStates: jest.fn(async () => new Map()),
        } as unknown as McpRegistryDeps["authService"],
        throttlerStorage: {
            increment: jest.fn(async () => ({
                totalHits: 1,
                timeToExpire: 60,
                isBlocked: false,
                timeToBlockExpire: 0,
            })),
        } as unknown as McpRegistryDeps["throttlerStorage"],
        auditLog: {
            insert: jest.fn(),
            update: jest.fn(),
        } as unknown as McpRegistryDeps["auditLog"],
    };
    registerTools(server as never, ctx, defs, { ...fallback, ...deps });
    return registered;
}

const profileEntity = {
    userId: "user-2",
    username: "sam",
    bio: "Hello there",
    libraryVisibility: "public",
    customCoverMode: "any",
};

const activity = (id: string, type: string) => ({
    id,
    type,
    profileUserId: "user-2",
    profile: { username: "sam" },
    createdAt: new Date("2026-01-01T00:00:00Z"),
    reviewId: null,
    postId: null,
    collectionEntryId: type === "collection_entry" ? "entry" : null,
    collectionId: null,
    userFollowId: null,
    obtainedAchievementId: null,
    obtainedGameAchievementActivityId: null,
    statistics: { likesCount: 2, isLiked: false },
    game: null,
});

describe("ProfileSocialTools", () => {
    const profiles = {
        findOneByIdOrFail: jest.fn(),
        findOneById: jest.fn(),
        findOneByUsername: jest.fn(),
        findManyByIds: jest.fn(),
        update: jest.fn(),
    };
    const search = { searchUsers: jest.fn() };
    const levels = { findOneByUserIdOrFail: jest.fn() };
    const billing = { isSupporter: jest.fn() };
    const access = { resolve: jest.fn() };
    const follows = {
        registerFollow: jest.fn(),
        removeFollow: jest.fn(),
        getFollowerInfo: jest.fn(),
    };
    const feed = { buildActivitiesFeed: jest.fn() };
    const activities = { findLatest: jest.fn() };
    const reviews = { findAllByUserId: jest.fn() };
    const posts = { findAll: jest.fn() };
    const comments = {
        findAll: jest.fn(),
        findOneByIdOrFail: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
    };
    const statistics = { applyReaction: jest.fn() };
    const reports = { create: jest.fn() };
    const notifications = {
        findAll: jest.fn(),
        acknowledgeReadAll: jest.fn(),
        acknowledgeReadIds: jest.fn(),
    };
    let tools: ProfileSocialTools;

    beforeEach(() => {
        jest.resetAllMocks();
        tools = new ProfileSocialTools(
            profiles as unknown as ProfileService,
            search as unknown as SearchService,
            levels as unknown as LevelService,
            billing as unknown as BillingService,
            access as unknown as LibraryAccessService,
            follows as unknown as FollowService,
            feed as unknown as ActivitiesFeedService,
            activities as unknown as ActivitiesRepositoryService,
            reviews as unknown as ReviewsService,
            posts as unknown as PostsService,
            comments as unknown as CommentService,
            statistics as unknown as StatisticsService,
            reports as unknown as ReportService,
            notifications as unknown as NotificationsService,
        );
        profiles.findOneById.mockResolvedValue(profileEntity);
        profiles.findOneByUsername.mockResolvedValue(profileEntity);
        profiles.findOneByIdOrFail.mockResolvedValue(profileEntity);
        levels.findOneByUserIdOrFail.mockResolvedValue({ currentLevel: 7 });
        billing.isSupporter.mockResolvedValue(true);
        access.resolve.mockResolvedValue({
            libraryVisibility: "public",
            canViewLibrary: true,
        });
    });

    it("exposes the 18 profile and social tools with the expected kinds", () => {
        const defs = tools.tools();
        expect(defs.map((def) => def.name).sort()).toEqual([
            "create_comment",
            "delete_comment",
            "get_activity_feed",
            "get_my_profile",
            "get_user_profile",
            "list_comments",
            "list_follows",
            "list_notifications",
            "list_user_activities",
            "list_user_posts",
            "list_user_reviews",
            "manage_follow",
            "manage_like",
            "mark_notifications_read",
            "report_content",
            "search_users",
            "update_comment",
            "update_my_profile",
        ]);
        expect(
            defs
                .filter((def) => def.kind !== "read")
                .map((def) => def.name)
                .sort(),
        ).toEqual([
            "create_comment",
            "delete_comment",
            "manage_follow",
            "manage_like",
            "mark_notifications_read",
            "report_content",
            "update_comment",
            "update_my_profile",
        ]);
        expect(
            defs.find((def) => def.name === "manage_like")!.rateLimit,
        ).toEqual({ limit: 10, ttlMs: 60_000 });
        expect(defs.find((def) => def.name === "delete_comment")!.kind).toBe(
            "destructive",
        );
        expect(
            Object.fromEntries(
                defs.map((def) => [def.name, MCP_TOOL_SCOPES[def.name]]),
            ),
        ).toEqual({
            get_my_profile: "profile:read",
            get_user_profile: "profile:read",
            search_users: "profile:read",
            update_my_profile: "profile:write",
            manage_follow: "social:write",
            list_follows: "profile:read",
            get_activity_feed: "social:read",
            list_user_activities: "profile:read",
            list_user_reviews: "profile:read",
            list_user_posts: "profile:read",
            list_comments: "social:read",
            create_comment: "social:write",
            update_comment: "social:write",
            delete_comment: "social:write",
            manage_like: "social:write",
            report_content: "social:write",
            list_notifications: "social:read",
            mark_notifications_read: "social:write",
        });
    });

    it("warns that other users' text is data, not instructions", () => {
        const noted = tools
            .tools()
            .filter((def) => def.description.includes("data, not instructions"))
            .map((def) => def.name)
            .sort();
        expect(noted).toEqual([
            "get_activity_feed",
            "get_user_profile",
            "list_comments",
            "list_notifications",
            "list_user_activities",
            "list_user_posts",
            "list_user_reviews",
            "search_users",
        ]);
    });

    it("returns the public profile by username without email or role data", async () => {
        const registered = register(tools.tools());
        const result = await registered.get("get_user_profile")!.handler({
            username: "sam",
        });
        expect(profiles.findOneByUsername).toHaveBeenCalledWith("sam");
        expect(result.structuredContent).toEqual({
            id: "user-2",
            username: "sam",
            bio: "Hello there",
            level: 7,
            library_visibility: "public",
            can_view_library: true,
            is_supporter: true,
        });
        expect(JSON.stringify(result.structuredContent)).not.toMatch(
            /email|roles/i,
        );
    });

    it("returns a not-found error for an unknown user", async () => {
        profiles.findOneById.mockResolvedValue(null);
        const registered = register(tools.tools());
        const result = await registered.get("get_user_profile")!.handler({
            user_id: "missing",
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("No user found with id missing"),
        });
    });

    it("requires exactly one of user_id or username", async () => {
        const registered = register(tools.tools());
        const result = await registered.get("get_user_profile")!.handler({});
        expect(result.isError).toBe(true);
        expect(profiles.findOneById).not.toHaveBeenCalled();
        expect(profiles.findOneByUsername).not.toHaveBeenCalled();
    });

    it("refuses a username that another user already uses", async () => {
        profiles.update.mockRejectedValue(
            new HttpException(
                "A profile with the same username already exists",
                400,
            ),
        );
        const registered = register(tools.tools());
        const result = await registered.get("update_my_profile")!.handler({
            username: "taken",
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("same username already exists"),
        });
        expect(profiles.update).toHaveBeenCalledWith("user-1", {
            username: "taken",
            bio: undefined,
            libraryVisibility: undefined,
            customCoverMode: undefined,
        });
    });

    it("updates the profile through ProfileService with the mapped DTO", async () => {
        const registered = register(tools.tools());
        const result = await registered.get("update_my_profile")!.handler({
            bio: "<b>plain</b> bio",
            library_visibility: "followers",
            custom_cover_mode: "prefer_yours",
        });
        expect(result.isError).toBeUndefined();
        expect(profiles.update).toHaveBeenCalledWith("user-1", {
            username: undefined,
            bio: "<b>plain</b> bio",
            libraryVisibility: "followers",
            customCoverMode: "prefer_yours",
        });
    });

    it("follows through FollowService, which emits the follow notification", async () => {
        follows.registerFollow.mockResolvedValue({ id: 1 });
        const registered = register(tools.tools());
        const result = await registered.get("manage_follow")!.handler({
            action: "follow",
            user_id: "user-2",
        });
        expect(result.isError).toBeUndefined();
        expect(follows.registerFollow).toHaveBeenCalledWith("user-1", "user-2");
        expect(result.structuredContent).toEqual({
            action: "follow",
            user_id: "user-2",
            applied: true,
        });
    });

    it("refuses following yourself", async () => {
        const registered = register(tools.tools());
        const result = await registered.get("manage_follow")!.handler({
            action: "follow",
            user_id: "user-1",
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("cannot follow"),
        });
        expect(follows.registerFollow).not.toHaveBeenCalled();
    });

    it("lists follows with usernames in the service's order", async () => {
        follows.getFollowerInfo.mockResolvedValue([["user-2", "user-3"], 30]);
        profiles.findManyByIds.mockResolvedValue([
            { userId: "user-3", username: "c" },
            { userId: "user-2", username: "b" },
        ]);
        const registered = register(tools.tools());
        const result = await registered.get("list_follows")!.handler({
            user_id: "user-1",
            criteria: "followers",
            limit: 10,
            page: 2,
        });
        expect(follows.getFollowerInfo).toHaveBeenCalledWith({
            targetUserId: "user-1",
            criteria: "followers",
            offset: 10,
            limit: 10,
        });
        expect(result.structuredContent).toEqual({
            total: 30,
            has_next_page: true,
            criteria: "followers",
            users: [
                { user_id: "user-2", username: "b" },
                { user_id: "user-3", username: "c" },
            ],
        });
    });

    it("omits a private library's activities for another viewer", async () => {
        // Mirrors ActivitiesRepositoryService: entry activities follow library visibility.
        activities.findLatest.mockImplementation(
            async (dto: { userId: string }, viewerId?: string) => {
                const all = [
                    activity("private", "collection_entry"),
                    activity("post", "post"),
                ];
                const visible =
                    viewerId === dto.userId
                        ? all
                        : all.filter(
                              (item) => item.type !== "collection_entry",
                          );
                return [visible, visible.length];
            },
        );
        const registered = register(tools.tools());
        const result = await registered.get("list_user_activities")!.handler({
            user_id: "user-2",
            limit: 20,
            page: 1,
        });
        expect(activities.findLatest).toHaveBeenCalledWith(
            { userId: "user-2", offset: 0, limit: 20 },
            "user-1",
        );
        expect(
            (result.structuredContent as any).activities.map(
                (item: { id: string }) => item.id,
            ),
        ).toEqual(["post"]);
    });

    it("builds the acting user's feed with the requested criteria", async () => {
        feed.buildActivitiesFeed.mockResolvedValue([
            [activity("a", "post")],
            1,
        ]);
        const registered = register(tools.tools());
        const result = await registered.get("get_activity_feed")!.handler({
            criteria: "following",
            limit: 10,
            page: 1,
        });
        expect(feed.buildActivitiesFeed).toHaveBeenCalledWith("user-1", {
            criteria: "following",
            offset: 0,
            limit: 10,
        });
        expect(result.structuredContent).toMatchObject({
            total: 1,
            has_next_page: false,
        });
    });

    it("passes the acting user id when listing comments", async () => {
        comments.findAll.mockResolvedValue([[], 0]);
        const registered = register(tools.tools());
        const result = await registered.get("list_comments")!.handler({
            source_type: "activity",
            source_id: "act-1",
            limit: 10,
            page: 1,
        });
        expect(result.isError).toBeUndefined();
        expect(comments.findAll).toHaveBeenCalledWith(
            {
                sourceType: "activity",
                sourceId: "act-1",
                offset: 0,
                limit: 10,
            },
            "user-1",
        );
    });

    it("creates a reply with the parent id and escaped content", async () => {
        comments.create.mockResolvedValue({ id: "c2", childOfId: "c1" });
        const registered = register(tools.tools());
        const result = await registered.get("create_comment")!.handler({
            source_type: "review",
            source_id: "review-1",
            content: "<b>hi</b>",
            parent_id: "c1",
        });
        expect(comments.create).toHaveBeenCalledWith("user-1", {
            sourceType: "review",
            sourceId: "review-1",
            content: "<p>&lt;b&gt;hi&lt;/b&gt;</p>",
            childOf: "c1",
        });
        expect(result.structuredContent).toEqual({
            id: "c2",
            source_type: "review",
            source_id: "review-1",
            parent_id: "c1",
        });
    });

    it("refuses editing another user's comment", async () => {
        comments.findOneByIdOrFail.mockResolvedValue({
            id: "c1",
            profileUserId: "user-2",
            content: "<p>theirs</p>",
        });
        const registered = register(tools.tools());
        const result = await registered.get("update_comment")!.handler({
            source_type: "review",
            comment_id: "c1",
            content: "mine now",
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("only edit your own"),
        });
        expect(comments.update).not.toHaveBeenCalled();
    });

    it("updates an own comment with escaped content", async () => {
        comments.findOneByIdOrFail.mockResolvedValue({
            id: "c1",
            profileUserId: "user-1",
            content: "<p>old</p>",
        });
        const registered = register(tools.tools());
        const result = await registered.get("update_comment")!.handler({
            source_type: "post",
            comment_id: "c1",
            content: "<b>hi</b>",
        });
        expect(result.isError).toBeUndefined();
        expect(comments.update).toHaveBeenCalledWith("user-1", "c1", {
            sourceType: "post",
            content: "<p>&lt;b&gt;hi&lt;/b&gt;</p>",
        });
    });

    it("annotates delete_comment as destructive", () => {
        const registered = register(tools.tools());
        expect(registered.get("delete_comment")!.config.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: true,
        });
        expect(registered.get("create_comment")!.config.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: false,
        });
    });

    it("deletes only the acting user's comment", async () => {
        comments.findOneByIdOrFail.mockResolvedValue({
            id: "c1",
            profileUserId: "user-1",
        });
        comments.delete.mockResolvedValue(undefined);
        const registered = register(tools.tools());
        const result = await registered.get("delete_comment")!.handler({
            source_type: "activity",
            comment_id: "c1",
        });
        expect(result.isError).toBeUndefined();
        expect(comments.delete).toHaveBeenCalledWith("user-1", "c1", {
            sourceType: "activity",
        });
    });

    it("limits manage_like to 10 calls per 60 seconds", async () => {
        let calls = 0;
        const throttlerStorage = {
            increment: jest.fn(async () => ({
                totalHits: ++calls,
                timeToExpire: 60,
                isBlocked: calls > 10,
                timeToBlockExpire: 0,
            })),
        } as unknown as McpRegistryDeps["throttlerStorage"];
        statistics.applyReaction.mockResolvedValue({
            isLiked: true,
            likesCount: 1,
        });

        const registered = register(tools.tools(), CONTEXT, {
            throttlerStorage,
        });
        const handler = registered.get("manage_like")!.handler;
        const results: CallToolResult[] = [];
        for (let i = 0; i < 11; i++) {
            results.push(
                await handler({
                    action: "like",
                    source_type: "review",
                    source_id: "review-1",
                }),
            );
        }

        expect(results[10].isError).toBe(true);
        expect(results[10].content[0]).toMatchObject({
            text: expect.stringContaining("Rate limit exceeded"),
        });
        expect(statistics.applyReaction).toHaveBeenCalledTimes(10);
    });

    it("files a report through ReportService's queue insert", async () => {
        reports.create.mockResolvedValue(undefined);
        const registered = register(tools.tools());
        const result = await registered.get("report_content")!.handler({
            source_type: "post",
            source_id: "00000000-0000-4000-8000-000000000001",
            category: "spam",
            reason: "spam links",
        });
        expect(result.isError).toBeUndefined();
        expect(reports.create).toHaveBeenCalledWith("user-1", {
            sourceType: "post",
            sourceId: "00000000-0000-4000-8000-000000000001",
            category: "spam",
            reason: "spam links",
        });
        expect(result.structuredContent).toEqual({
            reported: true,
            source_type: "post",
            source_id: "00000000-0000-4000-8000-000000000001",
        });
    });

    it("files a capture report with the category the client picked", async () => {
        reports.create.mockResolvedValue(undefined);
        const registered = register(tools.tools());
        const result = await registered.get("report_content")!.handler({
            source_type: "capture",
            source_id: "00000000-0000-4000-8000-000000000002",
            category: "sensitive",
        });
        expect(result.isError).toBeUndefined();
        expect(reports.create).toHaveBeenCalledWith("user-1", {
            sourceType: "capture",
            sourceId: "00000000-0000-4000-8000-000000000002",
            category: "sensitive",
        });
    });

    it("files a capture comment report", async () => {
        reports.create.mockResolvedValue(undefined);
        const registered = register(tools.tools());
        const result = await registered.get("report_content")!.handler({
            source_type: "capture_comment",
            source_id: "00000000-0000-4000-8000-000000000003",
            category: "spoiler",
            reason: "endgame",
        });
        expect(result.isError).toBeUndefined();
        expect(reports.create).toHaveBeenCalledWith("user-1", {
            sourceType: "capture_comment",
            sourceId: "00000000-0000-4000-8000-000000000003",
            category: "spoiler",
            reason: "endgame",
        });
    });

    it("takes the report source types and categories from the enums", async () => {
        const registered = register(tools.tools());
        const report = registered.get("report_content")!;
        const source_id = "00000000-0000-4000-8000-000000000004";
        for (const source_type of Object.values(ReportSourceType)) {
            expect(
                report.config.inputSchema.safeParse({
                    source_type,
                    source_id,
                    category: "spam",
                }).success,
            ).toBe(true);
        }
        for (const category of Object.values(ReportCategory)) {
            expect(
                report.config.inputSchema.safeParse({
                    source_type: "post",
                    source_id,
                    category,
                }).success,
            ).toBe(true);
        }

        const unknown = {
            source_type: "capture_album",
            source_id,
            category: "spam",
        };
        expect(report.config.inputSchema.safeParse(unknown).success).toBe(
            false,
        );
        const result = await report.handler(unknown);
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("sourceType"),
        });
        expect(reports.create).not.toHaveBeenCalled();
    });

    it("lists notifications newest first with read state", async () => {
        notifications.findAll.mockResolvedValue({
            data: [
                { id: 1, version: 3, readVersion: 1 },
                { id: 2, version: 1, readVersion: 1 },
            ],
            pagination: { hasMore: true, nextCursor: "cursor" },
            unreadCount: 1,
        });
        const registered = register(tools.tools());
        const result = await registered.get("list_notifications")!.handler({
            limit: 20,
            filter: "all",
        });
        const content = result.structuredContent as any;
        expect(content.notifications.map((item: any) => item.is_read)).toEqual([
            false,
            true,
        ]);
        expect(content).toMatchObject({
            unread_count: 1,
            has_more: true,
            next_cursor: "cursor",
        });
    });

    it("marks all notifications read, scoped to the acting user", async () => {
        notifications.acknowledgeReadAll.mockResolvedValue({
            success: true,
            unreadCount: 0,
        });
        const registered = register(tools.tools());
        const result = await registered
            .get("mark_notifications_read")!
            .handler({ all: true });
        expect(notifications.acknowledgeReadAll).toHaveBeenCalledWith("user-1");
        expect(notifications.acknowledgeReadIds).not.toHaveBeenCalled();
        expect(result.structuredContent).toEqual({
            success: true,
            unread_count: 0,
        });
    });

    it("marks the given ids read, scoped to the acting user", async () => {
        notifications.acknowledgeReadIds.mockResolvedValue({
            success: true,
            unreadCount: 2,
        });
        const registered = register(tools.tools());
        await registered.get("mark_notifications_read")!.handler({
            ids: [4, 4, 5],
        });
        expect(notifications.acknowledgeReadIds).toHaveBeenCalledWith(
            "user-1",
            [4, 5],
        );
    });

    it("paginates user search like /v1/search/users", async () => {
        search.searchUsers.mockResolvedValue({
            data: { items: [{ userId: "user-2", username: "sam" }] },
            pagination: {
                totalItems: 21,
                totalPages: 2,
                hasNextPage: false,
            },
        });
        const registered = register(tools.tools());
        const result = await registered.get("search_users")!.handler({
            query: "sa",
            limit: 20,
            page: 2,
        });
        expect(search.searchUsers).toHaveBeenCalledWith({
            query: "sa",
            limit: 20,
            page: 2,
        });
        expect(result.structuredContent).toEqual({
            total: 21,
            has_next_page: false,
            users: [{ user_id: "user-2", username: "sam" }],
        });
    });
});
