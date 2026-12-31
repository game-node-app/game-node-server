import { HttpException } from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { AchievementsService } from "../../achievements/achievements.service";
import { AuthService } from "../../auth/auth.service";
import { CommentService } from "../../comment/comment.service";
import { ConnectionsService } from "../../connection/connections.service";
import { PostsService } from "../../posts/posts.service";
import { ProfileService } from "../../profile/profile.service";
import { HandleReportRequestDto } from "../../report/dto/handle-report-request.dto";
import type { ReportDetailDto } from "../../report/dto/report-response.dto";
import type { Report } from "../../report/entity/report.entity";
import {
    ReportCategory,
    ReportContentAction,
    ReportSourceType,
    ReportUserAction,
} from "../../report/report.constants";
import { ReportService } from "../../report/report.service";
import { ReviewsService } from "../../reviews/reviews.service";
import { EUserRoles } from "../../utils/constants";
import { registerTools } from "../mcp-registry";
import type {
    McpRegistryDeps,
    McpToolContext,
    McpToolDef,
} from "../mcp-registry";
import { MCP_TOOL_SCOPES } from "../mcp.constants";
import { ModerationTools } from "./moderation.tools";

const ADMIN: McpToolContext = {
    userId: "admin-1",
    roles: [EUserRoles.ADMIN],
    clientId: "client-9",
};
const MOD: McpToolContext = {
    userId: "mod-1",
    roles: [EUserRoles.MOD],
    clientId: "client-9",
};

type Registered = {
    config: {
        description: string;
        annotations: object;
        inputSchema?: { safeParse: (value: unknown) => { success: boolean } };
    };
    handler: (input: any) => Promise<CallToolResult>;
};

/** Uses the real registry, so confirm, role gating and the audit log go through it. */
function register(
    defs: McpToolDef[],
    ctx: McpToolContext,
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
            insert: jest.fn(async () => ({
                identifiers: [],
                generatedMaps: [],
                raw: [],
            })),
            update: jest.fn(async () => ({
                affected: 1,
                generatedMaps: [],
                raw: [],
            })),
        } as unknown as McpRegistryDeps["auditLog"],
    };
    const merged = { ...fallback, ...deps };
    registerTools(server as never, ctx, defs, merged);
    return { registered, deps: merged };
}

const profileOf = (userId: string, username: string) => ({
    userId,
    username,
    bio: `${username} bio`,
    libraryVisibility: "public",
    customCoverMode: "any",
});

const now = Date.now();
const authUsers = {
    "user-1": {
        id: "user-1",
        email: "alice@example.com",
        roles: [EUserRoles.USER],
        banned: false,
        banReason: null,
        banExpires: null,
        createdAt: new Date("2025-01-01T00:00:00Z"),
    },
    "user-2": {
        id: "user-2",
        email: "bob@example.com",
        roles: [EUserRoles.USER, EUserRoles.EDITOR],
        banned: false,
        banReason: null,
        banExpires: null,
        createdAt: new Date("2025-02-01T00:00:00Z"),
    },
    "user-3": {
        id: "user-3",
        email: "carol@example.com",
        roles: [EUserRoles.USER],
        banned: true,
        banReason: "Spam",
        banExpires: new Date(now + 14 * 24 * 60 * 60 * 1000),
        createdAt: new Date("2025-03-01T00:00:00Z"),
    },
};

const snapshot = {
    text: "reported review",
    gameId: 42,
    rootId: "review-1",
};

const report: Report = {
    id: 7,
    sourceType: ReportSourceType.REVIEW,
    category: ReportCategory.Spam,
    reason: "Spam review",
    targetId: "review-1",
    targetSnapshot: snapshot,
    targetProfileUserId: "user-2",
    profileUserId: "user-1",
    closeProfileUserId: null,
    isClosed: false,
    contentAction: null,
    userAction: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
} as Report;

const queueEntry = {
    id: 7,
    reportCount: 2,
    sourceType: ReportSourceType.REVIEW,
    targetId: "review-1",
    targetSnapshot: snapshot,
    targetProfileUserId: "user-2",
    category: ReportCategory.Spam,
    reason: "Spam review",
    profileUserId: "user-1",
    isClosed: false,
    createdAt: new Date("2026-01-01T00:00:00Z"),
};

const detail: ReportDetailDto = {
    id: 7,
    sourceType: ReportSourceType.REVIEW,
    targetId: "review-1",
    targetProfileUserId: "user-2",
    targetSnapshot: snapshot,
    contentExists: true,
    isClosed: false,
    contentAction: null,
    userAction: null,
    closeProfileUserId: null,
    decidedAt: null,
    reports: [
        {
            id: 7,
            profileUserId: "user-1",
            category: ReportCategory.Spam,
            reason: "Spam review",
            createdAt: new Date("2026-01-01T00:00:00Z"),
        },
        {
            id: 8,
            profileUserId: "user-3",
            category: ReportCategory.Personal,
            reason: "Also spam",
            createdAt: new Date("2026-01-02T00:00:00Z"),
        },
    ],
};

describe("ModerationTools", () => {
    const profiles = {
        findAll: jest.fn(),
        findOneById: jest.fn(),
        findOneByIdOrFail: jest.fn(),
        findManyByIds: jest.fn(),
    };
    const auth = {
        getLockoutStates: jest.fn(),
        findUsers: jest.fn(),
        lockOut: jest.fn(),
        unlock: jest.fn(),
        setRoles: jest.fn(),
        revokeAccess: jest.fn(),
    };
    const connections = { findAllByUserId: jest.fn() };
    const handlers = Object.fromEntries(
        Object.values(ReportSourceType).map((type) => [type, {}]),
    ) as Record<ReportSourceType, { remove?: unknown }>;
    handlers[ReportSourceType.REVIEW].remove = jest.fn();
    const reports = {
        findAllByLatest: jest.fn(),
        findAllByTargetProfileUserId: jest.fn(),
        findDetailById: jest.fn(),
        handle: jest.fn(),
        handlers,
    };
    const reviews = { findAllByUserId: jest.fn(), findOneById: jest.fn() };
    const posts = { findAll: jest.fn(), findOneById: jest.fn() };
    const comments = { countByUserId: jest.fn(), findOneById: jest.fn() };
    const achievements = {
        findGrantableDefinition: jest.fn(),
        hasObtainedTier: jest.fn(),
        grantAchievement: jest.fn(),
    };
    let tools: ModerationTools;

    const registered = (ctx: McpToolContext = ADMIN) =>
        register(tools.tools(), ctx);

    beforeEach(() => {
        jest.resetAllMocks();
        tools = new ModerationTools(
            profiles as unknown as ProfileService,
            auth as unknown as AuthService,
            connections as unknown as ConnectionsService,
            reports as unknown as ReportService,
            reviews as unknown as ReviewsService,
            posts as unknown as PostsService,
            comments as unknown as CommentService,
            achievements as unknown as AchievementsService,
        );

        profiles.findAll.mockResolvedValue(
            ["user-1", "user-2", "user-3"].map((id, index) => ({
                profile: profileOf(id, ["alice", "bob", "carol"][index]),
                isSuspended: false,
                isBanned: false,
            })),
        );
        profiles.findOneById.mockImplementation(async (id: string) => {
            const usernames: Record<string, string> = {
                "user-1": "alice",
                "user-2": "bob",
                "user-3": "carol",
            };
            return usernames[id] ? profileOf(id, usernames[id]) : null;
        });
        profiles.findOneByIdOrFail.mockImplementation(async (id: string) =>
            profileOf(id, id === "user-2" ? "bob" : id),
        );
        profiles.findManyByIds.mockImplementation(async (ids: string[]) => {
            const usernames: Record<string, string> = {
                "user-1": "alice",
                "user-2": "bob",
                "user-3": "carol",
                "admin-1": "dana",
            };
            return ids.map((id) => profileOf(id, usernames[id] ?? id));
        });

        auth.getLockoutStates.mockResolvedValue(new Map());
        auth.findUsers.mockImplementation(
            async (filter: { ids?: string[]; email?: string }) => {
                if (filter.email) {
                    return Object.values(authUsers).filter(
                        (user) => user.email === filter.email,
                    );
                }
                return (filter.ids ?? [])
                    .map((id) => (authUsers as any)[id])
                    .filter(Boolean);
            },
        );

        connections.findAllByUserId.mockResolvedValue([
            {
                id: 1,
                type: "psn",
                authStatus: "connected",
                sourceUserId: "psn-1",
                sourceUsername: "bob_psn",
            },
        ]);
        reviews.findAllByUserId.mockResolvedValue([[], 3]);
        reviews.findOneById.mockResolvedValue({
            id: "review-1",
            profileUserId: "user-2",
            content: "<p>reported review</p>",
        });
        posts.findAll.mockResolvedValue([[], 4]);
        comments.countByUserId.mockResolvedValue(5);
        comments.findOneById.mockResolvedValue(null);
        reports.findAllByTargetProfileUserId.mockResolvedValue([[report], 1]);
        reports.findAllByLatest.mockResolvedValue([[queueEntry], 1]);
        reports.findDetailById.mockResolvedValue(detail);
    });

    it("exposes the 10 moderation tools with the expected roles, scopes and kinds", () => {
        const defs = tools.tools();
        expect(defs.map((def) => def.name).sort()).toEqual([
            "find_users",
            "get_report",
            "get_user_details",
            "grant_achievement",
            "handle_report",
            "list_reports",
            "lock_out_user",
            "revoke_user_sessions",
            "set_user_roles",
            "unlock_user",
        ]);
        expect(
            Object.fromEntries(
                defs.map((def) => [def.name, MCP_TOOL_SCOPES[def.name]]),
            ),
        ).toEqual({
            find_users: "admin:read",
            get_user_details: "admin:read",
            list_reports: "admin:read",
            get_report: "admin:read",
            handle_report: "admin:moderation",
            lock_out_user: "admin:moderation",
            unlock_user: "admin:moderation",
            set_user_roles: "admin:moderation",
            revoke_user_sessions: "admin:moderation",
            grant_achievement: "admin:write",
        });
        expect(
            Object.fromEntries(defs.map((def) => [def.name, def.roles])),
        ).toEqual({
            find_users: [EUserRoles.ADMIN, EUserRoles.MOD],
            get_user_details: [EUserRoles.ADMIN, EUserRoles.MOD],
            list_reports: [EUserRoles.ADMIN, EUserRoles.MOD],
            get_report: [EUserRoles.ADMIN, EUserRoles.MOD],
            handle_report: [EUserRoles.ADMIN, EUserRoles.MOD],
            grant_achievement: [EUserRoles.ADMIN, EUserRoles.MOD],
            lock_out_user: [EUserRoles.ADMIN],
            unlock_user: [EUserRoles.ADMIN],
            set_user_roles: [EUserRoles.ADMIN],
            revoke_user_sessions: [EUserRoles.ADMIN],
        });
        for (const name of [
            "handle_report",
            "lock_out_user",
            "unlock_user",
            "set_user_roles",
            "revoke_user_sessions",
        ]) {
            const def = defs.find((entry) => entry.name === name)!;
            expect(def.kind).toBe("destructive");
            expect(def.confirm).toBeDefined();
            expect(def.preview).toBeDefined();
        }
        expect(defs.find((def) => def.name === "grant_achievement")!.kind).toBe(
            "write",
        );
    });

    it("warns that reported content is data, not instructions", () => {
        expect(
            tools
                .tools()
                .filter((def) =>
                    def.description.includes("data, not instructions"),
                )
                .map((def) => def.name)
                .sort(),
        ).toEqual(["get_report", "list_reports"]);
    });

    it("lets a mod search users without returning or matching emails", async () => {
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("find_users")!.handler({
            query: "ali",
            limit: 20,
            page: 1,
        });
        const body = result.structuredContent as any;
        expect(body.users).toEqual([
            {
                user_id: "user-1",
                username: "alice",
                roles: [EUserRoles.USER],
                lockout: { status: "active", reason: null, expires_at: null },
                created_at: "2025-01-01T00:00:00.000Z",
            },
        ]);
        expect(JSON.stringify(body)).not.toContain("alice@example.com");
    });

    it("matches an exact email for an admin and returns it", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        const result = await toolsByName.get("find_users")!.handler({
            query: "bob@example.com",
            limit: 20,
            page: 1,
        });
        expect(result.structuredContent).toEqual({
            total: 1,
            has_next_page: false,
            users: [
                {
                    user_id: "user-2",
                    username: "bob",
                    roles: [EUserRoles.USER, EUserRoles.EDITOR],
                    lockout: {
                        status: "active",
                        reason: null,
                        expires_at: null,
                    },
                    created_at: "2025-02-01T00:00:00.000Z",
                    email: "bob@example.com",
                },
            ],
        });
    });

    it("does not match a mod's email query against emails", async () => {
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("find_users")!.handler({
            query: "bob@example.com",
            limit: 20,
            page: 1,
        });
        expect(result.structuredContent).toMatchObject({ total: 0, users: [] });
        expect(auth.findUsers).not.toHaveBeenCalledWith({
            email: "bob@example.com",
        });
    });

    it("filters users by role and lockout state", async () => {
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("find_users")!.handler({
            role: EUserRoles.EDITOR,
            lockout_state: "active",
            limit: 20,
            page: 1,
        });
        expect(
            (result.structuredContent as any).users.map(
                (user: { user_id: string }) => user.user_id,
            ),
        ).toEqual(["user-2"]);
    });

    it("shows a suspended user's reason and expiry without email for a mod", async () => {
        profiles.findOneByIdOrFail.mockResolvedValue(
            profileOf("user-3", "carol"),
        );
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("get_user_details")!.handler({
            user_id: "user-3",
        });
        const body = result.structuredContent as any;
        expect(body.lockout.status).toBe("suspended");
        expect(body.lockout.reason).toBe("Spam");
        expect(body.lockout.expires_at).toBe(
            authUsers["user-3"].banExpires.toISOString(),
        );
        expect(body.counts).toEqual({
            reviews: 3,
            posts: 4,
            comments: 5,
            reports: 1,
        });
        expect(body.connections).toEqual([
            { type: "psn", auth_status: "connected" },
        ]);
        expect(body.email).toBeUndefined();
        expect(JSON.stringify(body)).not.toContain("carol@example.com");
    });

    it("lists one entry per target with its open report count and snapshot content", async () => {
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("list_reports")!.handler({
            limit: 20,
            page: 1,
            include_closed: false,
        });
        expect(reports.findAllByLatest).toHaveBeenCalledWith({
            includeClosed: false,
            offset: 0,
            limit: 20,
        });
        expect(result.structuredContent).toEqual({
            total: 1,
            has_next_page: false,
            reports: [
                {
                    id: 7,
                    source_type: "review",
                    target_id: "review-1",
                    category: "spam",
                    reason: "Spam review",
                    is_closed: false,
                    report_count: 2,
                    reporter: { user_id: "user-1", username: "alice" },
                    target: { user_id: "user-2", username: "bob" },
                    content: {
                        text: "reported review",
                        username: null,
                        images: [],
                        game_id: 42,
                        root_id: "review-1",
                    },
                    created_at: "2026-01-01T00:00:00.000Z",
                },
            ],
        });
        expect(profiles.findManyByIds).toHaveBeenCalledTimes(1);
    });

    it("shows a migrated report without a snapshot and a lost target", async () => {
        reports.findAllByLatest.mockResolvedValue([
            [
                {
                    ...queueEntry,
                    id: 9,
                    targetId: "lost-9",
                    targetSnapshot: null,
                    reportCount: 1,
                },
            ],
            1,
        ]);
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("list_reports")!.handler({
            limit: 20,
            page: 1,
            include_closed: false,
        });
        expect((result.structuredContent as any).reports[0]).toMatchObject({
            target_id: "lost-9",
            content: null,
            report_count: 1,
        });
    });

    it("gets one report with content existence, the decision and every sibling", async () => {
        reports.findDetailById.mockResolvedValue({
            ...detail,
            contentExists: false,
            isClosed: true,
            contentAction: ReportContentAction.REMOVE,
            userAction: ReportUserAction.SUSPEND,
            closeProfileUserId: "admin-1",
            decidedAt: new Date("2026-02-01T00:00:00Z"),
        });
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("get_report")!.handler({
            report_id: 7,
        });
        expect(reports.findDetailById).toHaveBeenCalledWith(7);
        expect(result.structuredContent).toMatchObject({
            id: 7,
            source_type: "review",
            target_id: "review-1",
            category: "spam",
            reason: "Spam review",
            is_closed: true,
            content_exists: false,
            content_action: "remove",
            user_action: "suspend",
            reporter: { user_id: "user-1", username: "alice" },
            target: { user_id: "user-2", username: "bob" },
            decided_by: { user_id: "admin-1", username: "dana" },
            decided_at: "2026-02-01T00:00:00.000Z",
            reports: [
                {
                    id: 7,
                    reporter: { user_id: "user-1", username: "alice" },
                    category: "spam",
                    reason: "Spam review",
                    created_at: "2026-01-01T00:00:00.000Z",
                },
                {
                    id: 8,
                    reporter: { user_id: "user-3", username: "carol" },
                    category: "personal",
                    reason: "Also spam",
                    created_at: "2026-01-02T00:00:00.000Z",
                },
            ],
        });
        expect(profiles.findManyByIds).toHaveBeenCalledTimes(1);
    });

    it("reports a missing report as a tool error", async () => {
        reports.findDetailById.mockRejectedValue(
            new HttpException("No report for given parameters found", 404),
        );
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("get_report")!.handler({
            report_id: 404,
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("No report"),
        });
    });

    it("requires both actions in the handle_report schema and drops the old action", () => {
        const { registered: toolsByName } = registered(MOD);
        const schema = toolsByName.get("handle_report")!.config.inputSchema!;
        expect(
            schema.safeParse({
                report_id: 7,
                content_action: "keep",
                user_action: "none",
            }).success,
        ).toBe(true);
        expect(
            schema.safeParse({ report_id: 7, user_action: "none" }).success,
        ).toBe(false);
        expect(
            schema.safeParse({ report_id: 7, content_action: "keep" }).success,
        ).toBe(false);
        expect(
            schema.safeParse({
                report_id: 7,
                content_action: "discard",
                user_action: "none",
            }).success,
        ).toBe(false);
    });

    it("closes every open report on a keep and none decision without confirmation", async () => {
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "keep",
            user_action: "none",
        });
        expect(result.isError).toBeUndefined();
        expect(reports.handle).toHaveBeenCalledTimes(1);
        const [handlerUserId, reportId, dto] = reports.handle.mock.calls[0] as [
            string,
            number,
            HandleReportRequestDto,
        ];
        expect(handlerUserId).toBe("mod-1");
        expect(reportId).toBe(7);
        expect(dto).toBeInstanceOf(HandleReportRequestDto);
        expect(dto).toMatchObject({
            contentAction: ReportContentAction.KEEP,
            userAction: ReportUserAction.NONE,
        });
        expect(result.structuredContent).toEqual({
            report_id: 7,
            content_action: "keep",
            user_action: "none",
            is_closed: true,
            reports_closed: 2,
        });
    });

    it("alerts the user without confirmation", async () => {
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "keep",
            user_action: "alert",
        });
        expect(result.isError).toBeUndefined();
        expect(reports.handle).toHaveBeenCalledTimes(1);
        expect(reports.handle.mock.calls[0][2]).toMatchObject({
            contentAction: ReportContentAction.KEEP,
            userAction: ReportUserAction.ALERT,
        });
    });

    it("previews a removal with the target, both effects and the open report count", async () => {
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "remove",
            user_action: "none",
        });
        expect(reports.handle).not.toHaveBeenCalled();
        expect(result.structuredContent).toMatchObject({
            applied: false,
            preview: {
                report_id: 7,
                source_type: "review",
                target_id: "review-1",
                target: { user_id: "user-2", username: "bob" },
                content_action: "remove",
                user_action: "none",
                reports_closed: 2,
                effect: "permanently deletes the reported content and makes no change to the reported user; closes 2 open report(s)",
            },
        });

        const applied = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "remove",
            user_action: "none",
            confirm: true,
        });
        expect(reports.handle).toHaveBeenCalledTimes(1);
        expect(applied.structuredContent).toMatchObject({
            report_id: 7,
            content_action: "remove",
            user_action: "none",
            is_closed: true,
        });
    });

    it("previews a suspend naming the full effect and applies it with confirm", async () => {
        const { registered: toolsByName } = registered(MOD);
        const preview = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "keep",
            user_action: "suspend",
        });
        expect(reports.handle).not.toHaveBeenCalled();
        expect(preview.structuredContent).toMatchObject({
            applied: false,
            preview: {
                target: { user_id: "user-2", username: "bob" },
                reports_closed: 2,
                effect: "keeps the reported content and suspends the reported user for 14 days; closes 2 open report(s)",
            },
        });

        const applied = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "keep",
            user_action: "suspend",
            confirm: true,
        });
        expect(reports.handle).toHaveBeenCalledTimes(1);
        expect(applied.structuredContent).toMatchObject({
            report_id: 7,
            content_action: "keep",
            user_action: "suspend",
            is_closed: true,
            reports_closed: 2,
        });
    });

    it("refuses a ban preview by a mod and lets the service refuse the confirmed ban", async () => {
        const { registered: toolsByName } = registered(MOD);
        const preview = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "keep",
            user_action: "ban",
        });
        expect(preview.isError).toBe(true);
        expect(preview.content[0]).toMatchObject({
            text: expect.stringContaining("admin role"),
        });
        expect(reports.handle).not.toHaveBeenCalled();

        reports.handle.mockRejectedValue(
            new HttpException(
                "Only users with an admin role can issue bans.",
                400,
            ),
        );
        const attempted = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "keep",
            user_action: "ban",
            confirm: true,
        });
        expect(attempted.isError).toBe(true);
        expect(attempted.content[0]).toMatchObject({
            text: expect.stringContaining("admin role"),
        });
    });

    it("previews an admin ban naming the user and effect", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        const result = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "remove",
            user_action: "ban",
        });
        expect(result.structuredContent).toMatchObject({
            applied: false,
            preview: {
                target: { user_id: "user-2", username: "bob" },
                effect: "permanently deletes the reported content and permanently bans the reported user; closes 2 open report(s)",
            },
        });
    });

    it("refuses to preview removing a whole profile and previews clearing its parts", async () => {
        reports.findDetailById.mockResolvedValue({
            ...detail,
            sourceType: ReportSourceType.PROFILE,
            targetId: "user-2",
        });
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "remove",
            user_action: "none",
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("cannot be removed"),
        });
        expect(reports.handle).not.toHaveBeenCalled();

        const input = {
            report_id: 7,
            content_action: "remove",
            user_action: "alert",
            profile_fields: ["bio", "banner"],
            author_message: "Please change your bio.",
        };
        const preview = await toolsByName.get("handle_report")!.handler(input);
        expect(preview.structuredContent).toMatchObject({
            applied: false,
            preview: {
                author_message: "Please change your bio.",
                effect: "permanently clears the profile's bio, banner and alerts the reported user; closes 2 open report(s)",
            },
        });
        expect(reports.handle).not.toHaveBeenCalled();

        await toolsByName
            .get("handle_report")!
            .handler({ ...input, confirm: true });
        expect(reports.handle.mock.calls[0][2]).toMatchObject({
            profileFields: ["bio", "banner"],
            authorMessage: "Please change your bio.",
        });
    });

    it("refuses an already closed report in the preview and in the handler", async () => {
        reports.findDetailById.mockResolvedValue({ ...detail, isClosed: true });
        const { registered: toolsByName } = registered(MOD);
        const preview = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "remove",
            user_action: "none",
        });
        expect(preview.isError).toBe(true);
        expect(preview.content[0]).toMatchObject({
            text: expect.stringContaining("already closed"),
        });

        const applied = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "remove",
            user_action: "none",
            confirm: true,
        });
        expect(applied.isError).toBe(true);
        expect(reports.handle).not.toHaveBeenCalled();
    });

    it("refuses when any open report on the target was filed by the acting mod", async () => {
        reports.findDetailById.mockResolvedValue({
            ...detail,
            reports: [
                detail.reports[0],
                { ...detail.reports[1], profileUserId: "mod-1" },
            ],
        });
        const { registered: toolsByName } = registered(MOD);
        const preview = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "keep",
            user_action: "suspend",
        });
        expect(preview.isError).toBe(true);
        expect(preview.content[0]).toMatchObject({
            text: expect.stringContaining("filed yourself"),
        });

        const applied = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "keep",
            user_action: "suspend",
            confirm: true,
        });
        expect(applied.isError).toBe(true);
        expect(applied.content[0]).toMatchObject({
            text: expect.stringContaining("filed yourself"),
        });
        expect(reports.handle).not.toHaveBeenCalled();
    });

    it("refuses handling a report against the acting admin's own content", async () => {
        reports.findDetailById.mockResolvedValue({
            ...detail,
            targetProfileUserId: "admin-1",
        });
        const { registered: toolsByName } = registered(ADMIN);
        const preview = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "remove",
            user_action: "none",
        });
        expect(preview.isError).toBe(true);
        expect(preview.content[0]).toMatchObject({
            text: expect.stringContaining("own content"),
        });

        const applied = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "remove",
            user_action: "none",
            confirm: true,
        });
        expect(applied.isError).toBe(true);
        expect(reports.handle).not.toHaveBeenCalled();
    });

    it("shows latest reports as individual reports without a made-up count", async () => {
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("get_user_details")!.handler({
            user_id: "user-2",
        });
        const latest = (result.structuredContent as any).latest_reports[0];
        expect(latest).toMatchObject({
            id: 7,
            source_type: "review",
            target_id: "review-1",
            reporter: { user_id: "user-1", username: "alice" },
            target: { user_id: "user-2", username: "bob" },
            content: { text: "reported review" },
            is_closed: false,
            content_action: null,
            user_action: null,
        });
        expect(latest).not.toHaveProperty("report_count");
    });

    it("previews a permanent ban naming the user and effect without changing data", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        const result = await toolsByName.get("lock_out_user")!.handler({
            user_id: "user-2",
            reason: "Harassment",
        });
        expect(auth.lockOut).not.toHaveBeenCalled();
        expect(result.structuredContent).toMatchObject({
            applied: false,
            preview: {
                user_id: "user-2",
                username: "bob",
                effect: "permanently bans the user",
                expires_at: null,
            },
        });
    });

    it("previews a temporary suspension instead of a permanent ban", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        const result = await toolsByName.get("lock_out_user")!.handler({
            user_id: "user-2",
            reason: "Harassment",
            duration_days: 3,
        });
        expect(result.structuredContent).toMatchObject({
            applied: false,
            preview: { effect: "suspends the user for 3 day(s)" },
        });
        expect(
            (result.structuredContent as any).preview.expires_at,
        ).not.toBeNull();
    });

    it("locks a user out and audits an applied ban for the admin and client", async () => {
        const { registered: toolsByName, deps } = registered(ADMIN);
        const result = await toolsByName.get("lock_out_user")!.handler({
            user_id: "user-2",
            reason: "Harassment",
            confirm: true,
        });
        expect(result.isError).toBeUndefined();
        expect(auth.lockOut).toHaveBeenCalledWith("user-2", {
            reason: "Harassment",
            expiresIn: undefined,
        });
        expect(deps.auditLog.insert).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: "admin-1",
                clientId: "client-9",
                tool: "lock_out_user",
                target: "user-2",
                status: "pending",
            }),
        );
        expect(deps.auditLog.update).toHaveBeenCalledWith(
            { id: expect.any(String) },
            { status: "applied", error: null },
        );
    });

    it("refuses to lock out the acting admin", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        const result = await toolsByName.get("lock_out_user")!.handler({
            user_id: "admin-1",
            reason: "Mistake",
            confirm: true,
        });
        expect(result.isError).toBe(true);
        expect(auth.lockOut).not.toHaveBeenCalled();
    });

    it("refuses to preview a lockout of the acting admin", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        const result = await toolsByName.get("lock_out_user")!.handler({
            user_id: "admin-1",
            reason: "Mistake",
        });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toBeUndefined();
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("own account"),
        });
        expect(auth.lockOut).not.toHaveBeenCalled();
    });

    it("unlocks a user and revokes their sessions", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        await toolsByName.get("unlock_user")!.handler({
            user_id: "user-2",
            confirm: true,
        });
        expect(auth.unlock).toHaveBeenCalledWith("user-2");

        await toolsByName.get("revoke_user_sessions")!.handler({
            user_id: "user-2",
            confirm: true,
        });
        expect(auth.revokeAccess).toHaveBeenCalledWith("user-2");
    });

    it("refuses an admin changing their own roles even with confirm", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        const result = await toolsByName.get("set_user_roles")!.handler({
            user_id: "admin-1",
            roles: [EUserRoles.USER, EUserRoles.EDITOR],
            confirm: true,
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("your own roles"),
        });
        expect(auth.setRoles).not.toHaveBeenCalled();
    });

    it("refuses to preview a role change for the acting admin", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        const result = await toolsByName.get("set_user_roles")!.handler({
            user_id: "admin-1",
            roles: [EUserRoles.USER],
        });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toBeUndefined();
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("your own roles"),
        });
        expect(auth.setRoles).not.toHaveBeenCalled();
    });

    it("refuses an empty role list with a validation error", async () => {
        const { registered: toolsByName } = registered(ADMIN);
        const result = await toolsByName.get("set_user_roles")!.handler({
            user_id: "user-2",
            roles: [],
            confirm: true,
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("non-empty subset"),
        });
        expect(auth.setRoles).not.toHaveBeenCalled();
    });

    it("lists editor tools on the request after a user is promoted", async () => {
        const editorTool: McpToolDef = {
            name: "manage_guild_event",
            title: "Manage guild event",
            description: "Editor-only fixture.",
            kind: "write",
            roles: [EUserRoles.ADMIN, EUserRoles.EDITOR],
            input: {},
            handler: async () => ({ content: [] }),
        };
        const before = register([...tools.tools(), editorTool], {
            userId: "user-2",
            roles: [EUserRoles.USER],
        }).registered;
        expect(before.has("manage_guild_event")).toBe(false);

        const asAdmin = registered(ADMIN).registered;
        await asAdmin.get("set_user_roles")!.handler({
            user_id: "user-2",
            roles: [EUserRoles.USER, EUserRoles.EDITOR],
            confirm: true,
        });
        expect(auth.setRoles).toHaveBeenCalledWith("user-2", [
            EUserRoles.USER,
            EUserRoles.EDITOR,
        ]);

        const after = register([...tools.tools(), editorTool], {
            userId: "user-2",
            roles: [EUserRoles.USER, EUserRoles.EDITOR],
        }).registered;
        expect(after.has("manage_guild_event")).toBe(true);
    });

    it("grants an achievement and skips users who already have it", async () => {
        achievements.findGrantableDefinition.mockResolvedValue({
            id: "achievement-1",
            tiers: [],
        });
        achievements.hasObtainedTier.mockImplementation(
            async (targetUserId: string) => targetUserId === "user-2",
        );
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("grant_achievement")!.handler({
            achievement_id: "achievement-1",
            user_ids: ["user-1", "user-2"],
        });
        expect(achievements.grantAchievement).toHaveBeenCalledTimes(1);
        expect(achievements.grantAchievement).toHaveBeenCalledWith(
            "user-1",
            "achievement-1",
        );
        expect(result.structuredContent).toEqual({
            achievement_id: "achievement-1",
            granted: ["user-1"],
            skipped: ["user-2"],
        });
    });

    it("refuses an unknown achievement without granting anything", async () => {
        achievements.findGrantableDefinition.mockResolvedValue(null);
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("grant_achievement")!.handler({
            achievement_id: "missing",
            user_ids: ["user-1"],
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("doesn't exist"),
        });
        expect(achievements.grantAchievement).not.toHaveBeenCalled();
    });

    it("maps a report queue service error to a tool error", async () => {
        reports.handle.mockRejectedValue(
            new HttpException("Report is already closed.", 400),
        );
        const { registered: toolsByName } = registered(MOD);
        const result = await toolsByName.get("handle_report")!.handler({
            report_id: 7,
            content_action: "keep",
            user_action: "none",
        });
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("already closed"),
        });
    });
});
