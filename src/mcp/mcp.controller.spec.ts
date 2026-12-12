import { ConfigService } from "@nestjs/config";
import type { McpServer } from "@modelcontextprotocol/server";
import { EUserRoles } from "../utils/constants";
import { MCP_TOOL_SCOPES } from "./mcp.constants";
import { McpController } from "./mcp.controller";
import { BlogTools } from "./tools/blog.tools";
import { ContentAdminTools } from "./tools/content-admin.tools";
import { CoreTools } from "./tools/core.tools";
import { EngagementTools } from "./tools/engagement.tools";
import { LibraryTools } from "./tools/library.tools";
import { ModerationTools } from "./tools/moderation.tools";
import { ProfileSocialTools } from "./tools/profile-social.tools";

const unset = {} as never;

function stub<T>(type: new (...args: any[]) => T): T {
    return new type(...Array(24).fill(unset));
}

function build() {
    const coreTools = new CoreTools(
        new ConfigService({ DOMAIN_WEBSITE: "https://gamenode.test" }),
        unset,
        unset,
        unset,
        unset,
        unset,
        unset,
        unset,
        unset,
    );
    return new McpController(
        new ConfigService({ DOMAIN_API: "https://api.gamenode.test" }),
        unset,
        [
            coreTools,
            stub(ProfileSocialTools),
            stub(LibraryTools),
            stub(EngagementTools),
            stub(ModerationTools),
            stub(ContentAdminTools),
            stub(BlogTools),
        ],
        unset,
        unset,
    );
}

// The SDK exposes its registered tools here; listing through the transport needs a live HTTP stack.
const names = (server: McpServer) =>
    Object.keys(
        (
            server as unknown as {
                _registeredTools: Record<string, unknown>;
            }
        )._registeredTools,
    ).sort();

const namesFor = (roles: EUserRoles[]) =>
    names(build().createServer({ userId: "user", roles }));

const ALL_TOOLS = Object.keys(MCP_TOOL_SCOPES).sort();

const MODERATION_TOOLS = [
    "find_users",
    "get_user_details",
    "list_reports",
    "get_report",
    "handle_report",
    "lock_out_user",
    "unlock_user",
    "set_user_roles",
    "revoke_user_sessions",
    "grant_achievement",
];

const BLOG_TOOLS = [
    "list_blog_articles",
    "get_blog_article",
    "list_blog_tags",
    "list_blog_files",
    "create_blog_article",
    "update_blog_article",
    "save_blog_translation",
    "set_blog_translation_status",
    "upload_blog_image",
    "create_blog_tag",
    "delete_blog_article",
];

const CONTENT_ADMIN_TOOLS = [
    "list_guild_admin_items",
    "get_guild_admin_item",
    "manage_guild_event",
    "manage_guild_reward",
    "manage_guild_emporium_item",
    "manage_guild_bounty",
    "get_achievement_metrics",
    "list_achievement_definitions",
    "list_achievement_events",
    "manage_achievement_definition",
    "manage_achievement_event",
    "generate_achievement_codes",
    "create_awards_event",
    "upsert_awards_category",
    "add_awards_category_suggestion",
    "remove_awards_category_suggestion",
    "set_recap_edition",
    "submit_external_game_mapping",
    "start_epic_namespace_fill",
];

const staffTools = [
    "list_unmapped_games",
    "map_external_game",
    "dismiss_unmapped_game",
    ...MODERATION_TOOLS,
    ...CONTENT_ADMIN_TOOLS,
    ...BLOG_TOOLS,
].sort();

const REGULAR_TOOLS = ALL_TOOLS.filter((name) => !staffTools.includes(name));

// Content admin without the ADMIN-only actions (codes, awards, recap, mappings).
const EDITOR_TOOLS = [
    ...REGULAR_TOOLS,
    "list_guild_admin_items",
    "get_guild_admin_item",
    "manage_guild_event",
    "manage_guild_reward",
    "manage_guild_emporium_item",
    "manage_guild_bounty",
    "get_achievement_metrics",
    "list_achievement_definitions",
    "list_achievement_events",
    "manage_achievement_definition",
    "manage_achievement_event",
    ...BLOG_TOOLS,
].sort();

// Moderation without the ADMIN-only tools, plus the blog.
const MOD_TOOLS = [
    ...REGULAR_TOOLS,
    "find_users",
    "get_user_details",
    "list_reports",
    "get_report",
    "handle_report",
    "grant_achievement",
    ...BLOG_TOOLS,
].sort();

describe("McpController tools/list", () => {
    it("registers a tool for every scope and a scope for every tool", () => {
        expect(namesFor([EUserRoles.ADMIN])).toEqual(ALL_TOOLS);
    });

    it("gives a regular user every non-staff tool and no staff tool", () => {
        const user = namesFor([]);
        expect(user).toHaveLength(ALL_TOOLS.length - staffTools.length);
        expect(user.filter((name) => staffTools.includes(name))).toEqual([]);
    });

    it("gives an editor the guild, achievement and blog tools only", () => {
        expect(namesFor([EUserRoles.EDITOR])).toEqual(EDITOR_TOOLS);
    });

    it("gives a mod the moderation and blog tools only", () => {
        expect(namesFor([EUserRoles.MOD])).toEqual(MOD_TOOLS);
    });

    it("gives an admin all tools", () => {
        expect(namesFor([EUserRoles.ADMIN])).toHaveLength(116);
    });
});
