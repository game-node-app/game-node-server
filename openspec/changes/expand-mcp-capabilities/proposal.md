# Proposal

## Why

The GameNode MCP server exposes only 7 user tools (search, game details, library read/add, review, post) and 3 admin mapping tools, while the REST API has ~257 routes. Users can't run most of their day-to-day GameNode actions from an AI assistant (profile, follows, comments, collections, the Adventurers Guild, Daily, Awards), and staff (admins, mods, editors) still need the admin panel or the CMS for every moderation, guild, achievement and blog task.

## What Changes

- **Curated tools for every main user action**, grouped by domain and calling the same services as the REST controllers, so side effects (activities, notifications, guild progress, achievements) match the website:
  - Profiles and social: own/other profiles, user search, follows, activity feed, comments, likes, reports, notifications.
  - Library: browse libraries, collections CRUD, remove entries, favorites, visibility, ordering, importer, playtime, custom covers, preferred platforms, recommendations, delete own reviews and posts.
  - Engagement: Adventurers Guild (board, contracts, emporium, passport, chains, bounties, cosmetics), GameNode Daily (read-only), Awards (nominate, vote, ballot), Recap goals, achievements (featured, codes).
- **Staff tools for every admin, mod and editor function**, each visible and callable only for users holding the same role the matching REST route requires, re-checked on every request:
  - Moderation: find and inspect users, handle reports, suspend/ban/unban, set roles, revoke sessions, grant achievements.
  - Content administration: guild events/rewards/emporium/bounties, achievement definitions/events/metrics/codes, awards events/categories, recap editions, external game mappings.
  - Blog (Directus CMS), the whole workflow without opening the CMS: upload cover and inline images (public HTTPS URL or base64, up to 10 MB), create tags, list/read articles including drafts, create and edit articles and per-locale translations as drafts, publish and unpublish a translation through the CMS's own publication validation, and delete articles with confirmation.
- `/v1/mcp` accepts bodies up to 14 MB for base64 images, but reads anything over 1 MB only after the token is verified. Every other route keeps the 1 MB limit.
- **Safety for high-impact staff actions**: destructive staff tools refuse to act unless called with `confirm: true` (and return a preview of the effect otherwise); staff cannot change their own roles or lock themselves out; every staff write is recorded in a new MCP audit log with acting user, OAuth client and target.
- **New OAuth scopes**: `profile:read`, `profile:write`, `social:read`, `social:write`, `play:read`, `play:write`, `admin:read`, `admin:write`, `admin:moderation`, `blog:write`. Staff scopes never grant access by themselves; the role check still applies.
- Tools whose REST route has a stricter rate limit (likes, achievement codes, recommendations) keep the same per-user limit over MCP.
- Engagement covers Daily read-only (status without answers, results, rankings); ranked Daily play stays website-only so agents can't distort rankings.
- **Modified behavior**: tools that read another user's public data, and staff tools that act on a target user, take that user's id as the target. The acting user is still always the token's `sub`.
- **Out of scope** (stays REST/website only): billing checkout/portal/cancel, connection OAuth linking and unlinking, user binary uploads (avatars, banners, post images, profile videos), account reset, PSN NPSSO token entry (a secret that must not pass through an agent's context), view tracking.

## Capabilities

### New Capabilities
- `mcp-staff-access`: role-gated staff tool visibility, staff scopes, confirmation for destructive actions, self-protection and the MCP audit log.
- `mcp-profile-social-tools`: profile, user search, follow, feed, comment, like, report and notification tools.
- `mcp-library-tools`: collections, library entries, importer, playtime, covers, preferred platforms, recommendations and own review/post management tools.
- `mcp-engagement-tools`: Adventurers Guild player, Daily, Awards, Recap and achievement tools.
- `mcp-moderation-tools`: user lookup, report handling, lockout, roles, sessions and achievement grants for staff.
- `mcp-content-admin-tools`: guild, achievement, awards, recap and external-mapping administration tools.
- `mcp-blog-tools`: the full blog workflow in the CMS over MCP: images, tags, drafts, publication and deletion.

### Modified Capabilities
- `mcp-tools`: acting-user identity allows target user ids; per-tool scope list grows; read/write annotation rule covers destructive tools; plain-text storage applies to user content, not blog HTML; new MCP request-size rule.
- `mcp-authorization`: the GameNode scope list gains the new user and staff scopes.

## Impact

- **Code**: `src/mcp/` is restructured into per-domain tool definitions with one registry; `McpController` passes the user's roles and OAuth client id; `McpModule` imports the guild, profile, follow, comment, notification, statistics, achievement, awards, daily, recap, importer, playtime, report and blog modules. `AuthService` gains role, unban and session helpers next to `lockOut`.
- **Database**: one migration adding the `mcp_audit_log` table.
- **CMS**: a new Directus editorial service account and `BLOG_CMS_EDITOR_TOKEN` (server-only secret) with create/update/delete rights on blog articles, translations and tag links, create rights on tags and files, and read rights on tags and files; provisioning scripts updated. Deployment needs the manual CMS step.
- **HTTP**: `src/main.ts` body parsing gets an MCP-only 14 MB parser that runs after token verification.
- **Website (separate repo)**: the OAuth consent page needs labels for the new scopes.
- **Clients**: existing tokens keep working with their current scopes; new tools prompt step-up via `insufficient_scope`. Regular users see a larger `tools/list`; staff see more.
