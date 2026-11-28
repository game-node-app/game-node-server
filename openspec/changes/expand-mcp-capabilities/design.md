# Design

## Context

- `src/mcp/` today: `mcp-tools.ts` registers 10 tools on a per-request `McpServer`; `McpToolsService` implements them on top of the domain services; `McpController` verifies the JWT, computes required scopes from `MCP_TOOL_SCOPES` before the transport runs (so it can answer 403 `insufficient_scope`), reads the user's roles on every request and passes `isAdmin`.
- `AuthService` imports `MCP_SCOPES` from `mcp.constants.ts` for the Better Auth `mcp()` plugin, so the constants file must not import anything that pulls in services (circular import).
- Shared helpers exist: `run()` maps service `HttpException`/`EntityNotFoundError` to tool errors, `assertCanWrite()` refuses locked-out users, `plainTextToHtml()` escapes user text.
- Staff REST routes use `@Roles([...])` on controllers or methods: guild and achievement admin are `ADMIN`+`EDITOR`; reports, grants, unmapped queue and `/profile/all` are `MOD`+`ADMIN`; awards, recap, code generation, Epic fill and PSN admin are `ADMIN`; blog preview is `ADMIN`+`MOD`+`EDITOR`. Bans/roles live in the Better Auth admin plugin, which needs an admin session; `AuthService.lockOut()` already reimplements ban on the internal adapter for this reason.
- The blog CMS (Directus 12.6) is read with server-only delivery/preview tokens in `BlogCmsService`. The `blog-validation` extension already validates publication in a CMS filter hook, so any CMS write path gets the same publication checks.
- `src/main.ts` parses JSON with a global `json({ limit: "1mb" })` before any route. The CMS accepts uploads up to 10 MB (`FILES_MAX_UPLOAD_SIZE`), only `image/jpeg`, `image/png` and `image/webp`. Translation content references CMS images as `/assets/<id>`. `sharp` is already a dependency.
- Verified in production (SELECT only): comments are stored as `<p>` HTML like reviews and posts; profile bios are plain text.

## Goals / Non-Goals

**Goals:**
- One declarative way to add a tool: name, scope, roles, kind, schema, handler. Cross-cutting rules (annotations, lockout, role gating, confirm, audit, rate limit, error mapping) live in one place.
- Every tool calls the same service method as its REST route, so side effects stay identical.
- Existing 10 tools keep their names, schemas and behavior (their specs and tests keep passing).

**Non-Goals:**
- No generic REST proxy and no OAuth tokens accepted on REST routes.
- No MCP resources/prompts, no streaming/sessions (endpoint stays stateless).
- No scope-filtered `tools/list` (would break the `insufficient_scope` step-up flow clients rely on).
- No new public REST routes; admin-panel behavior is unchanged.

## Decisions

### D1. Domain tool providers plus one registry
Each domain gets an `@Injectable()` provider in `src/mcp/tools/` (`profile-social.tools.ts`, `library.tools.ts`, `engagement.tools.ts`, `moderation.tools.ts`, `content-admin.tools.ts`, `blog.tools.ts`, and `core.tools.ts` holding today's 10 tools) that injects its domain services and exposes `tools(): McpToolDef[]`. `registerTools(server, ctx, defs)` in `mcp-registry.ts` registers the defs the user's roles allow.

`McpToolDef` = `{ name, title, description, kind: "read" | "write" | "destructive", roles?, input (zod), confirm?: (input, ctx) => boolean, preview?, rateLimit?, target?, handler(ctx, input) }`. `ctx` = `{ userId, roles, clientId }`.

The registry derives annotations from `kind`, appends the existing write note to descriptions, runs `assertCanWrite` for non-read tools, wraps handlers in `run()`, and applies D4–D6 for staff writes.

- *Alternative*: keep growing `mcp-tools.ts` + `McpToolsService` → ~3,000-line files and copy-pasted lockout/audit code across ~100 tools. Rejected.
- *Alternative*: decorator discovery over Nest services → hidden magic, harder to test. Rejected.

### D2. Scopes stay a static map in `mcp.constants.ts`
`MCP_TOOL_SCOPES` stays the single name→scope map (extended with every new tool), keeping `auth.service.ts` free of circular imports. `McpToolDef.name` is typed `keyof typeof MCP_TOOL_SCOPES`, so a tool without a scope doesn't compile. A unit test asserts every registered def has a map entry and vice versa. `MCP_SCOPES` stays derived. New scopes per the specs: `profile:read/write`, `social:read/write`, `play:read/write`, `admin:read/write`, `admin:moderation`, `blog:write`.

### D3. Roles generalize `isAdmin`
`McpController` passes the user's role list (already read per request) plus `claims.azp` as `clientId`. A def with `roles` is registered only when the user holds one of them, so non-staff users get the "unknown tool" behavior the mapping tools already have. Roles mirror the REST `@Roles` of the matching route. The one narrowing is external mappings: all mapping tools stay `ADMIN`-only, matching the existing `mcp-mapping-tools` spec.

### D4. Confirm and preview in the registry
Defs with `confirm` get `confirm: z.boolean().default(false)` added to their schema. When `confirm(input, ctx)` says confirmation is needed and `input.confirm` is false, the registry calls `preview` (a read that names the target and effect) and returns `{ applied: false, preview }`. The predicate form covers conditional cases: `handle_report` only for `suspend`/`ban`/content deletion, `submit_external_game_mapping` only when replacing, `set_blog_translation_status` only when unpublishing a live translation. Self-protection checks (own roles, own lockout, own reports) run in the handlers, before any write.

### D5. Audit log: write ahead, fail closed
New entity `McpAuditLog` (`mcp_audit_log`: `id`, `userId`, `clientId`, `tool`, `target`, `input` JSON, `status` `pending|applied|failed|preview|refused`, `error`, `createdAt`; index on `userId, createdAt`). For every staff write that passes schema validation, the registry inserts a `pending` row before the handler and updates it afterwards. If the insert fails, the tool fails and nothing is applied. Input is serialized with keys matching `/token|secret|password/i` dropped, `data_base64` replaced by `{ bytes, sha256 }`, and the result truncated to 8 KB. Records are only readable in the database (no MCP tool reads or changes them).

- *Alternative*: logger only → not queryable and lost with log rotation. Rejected.
- *Alternative*: insert after the action → an audit outage silently drops records of applied bans. Rejected.

### D6. Same validation as REST
Tool inputs are zod schemas (snake_case, like today) mapped onto the existing request DTO. Where a REST route relies on a class-validator DTO with custom validators (guild/achievement admin, importer selection, awards, reports), the handler also validates the mapped DTO with the global `ValidationPipe` options (`transform`, `whitelist`) through a shared `validateDto()` helper, and turns errors into a tool error naming the field. So REST rules aren't hand-copied into zod and can't drift.

### D7. Rate limits from the REST `@Throttle`
Defs whose REST route has a stricter `@Throttle` declare the same `rateLimit` (likes 10/60 s, achievement code redeem 10/60 s, recommendations 10/60 s). The registry enforces it with the app's `ThrottlerStorage` under key `mcp:<tool>:<userId>`, returning a tool error when the limit is exceeded. Other tools keep only the endpoint's global limit, as today.

### D8. User administration helpers in `AuthService`
Next to `lockOut()`: `unlock(userId)` (clears `banned`, `banReason`, `banExpires`, invalidates the `auth:locked-users` cache), `setRoles(userId, roles)` (writes the comma-separated `role` the admin plugin uses), `revokeAccess(userId)` (deletes sessions, OAuth refresh tokens and consents; extracted from `lockOut()` and reused by it), and `findUsers({ ids?, email? })` over the internal adapter. `find_users` searches usernames through the existing profile search used by `/profile/all`, then joins the auth user data; it matches emails only when the caller is `ADMIN`.

### D9. Blog writes through a new editorial CMS credential
`BlogCmsService` gains write methods (create/update/delete `blog_articles` and `blog_translations`, create/delete `blog_article_tags`, create `blog_tags`, multipart `POST /files`, list `/files` filtered to images) using `BLOG_CMS_EDITOR_TOKEN`; reads for staff use the preview token. A dedicated Directus role/policy "MCP Editor" is added to `docker/cms/setup.py`, and its account to the reader provisioning script. The policy allows create/read/update/delete on articles, translations and tag links, create/read on tags and files, and nothing on system collections such as users, roles, policies and settings. Content is sanitized with `sanitizeBlogHtml` before writing. CMS `InvalidPayloadError` reasons from `blog-validation` come back as tool errors. `profile_user_id` is the acting user on create. Publishing patches the translation's `status`/`published_at`; public delivery picks it up within the existing 10-minute cache.

- *Alternative*: write blog tables directly in MySQL → bypasses CMS revisions and validation, and violates the editorial isolation spec. Rejected.
- *Alternative*: reuse the preview token with write rights → breaks "preview uses restricted draft credentials". Rejected.

### D9a. Blog image uploads go through our server
`upload_blog_image` gets the bytes either from `data_base64` or by fetching `url` in the API. It checks them with `sharp` metadata (jpeg/png/webp only, ≤ 10 MB) and sends them as multipart to `POST /files` with `title`/`description`. The URL fetch is a small `fetchPublicImage()` helper:
- `https:` only.
- `dns.lookup(host, { all: true })`, rejecting the request if any address is in a `net.BlockList` of loopback, private, link-local, CGNAT, multicast, unspecified and IPv6 ULA/link-local ranges (IPv4-mapped IPv6 included).
- The connection goes to the validated address (custom `lookup` on the HTTPS agent), so a DNS rebind can't swap it.
- Manual redirects, at most 3, each re-validated.
- 10 s timeout, streaming abort at 10 MB, no cookies or auth headers.

- *Alternative*: Directus `/files/import` → the fetch would happen from the CMS container, governed by Directus's IP deny list rather than ours, and CMS errors would be harder to map. Rejected.
- *Alternative*: base64 only → an agent can't practically pass a multi-MB image as tool-call text. URL import covers that case. Kept both.

### D9b. MCP-only large body, parsed after the token check
The global 1 MB parser skips `/v1/mcp`. For that path, a middleware first verifies the bearer token, reusing the same verifier as `McpController`, and only then runs `json({ limit: "14mb" })`. An invalid token gets 401 without the body being read. Base64 of 10 MB is about 13.4 MB, hence 14 MB. Other routes are unchanged.

- *Alternative*: raise the global limit → every public route would buffer 14 MB bodies. Rejected.
- *Alternative*: keep 1 MB and cap base64 at ~700 KB → the user asked for full-size base64 uploads. Rejected.

### D9c. Article deletion
`delete_blog_article` deletes tag links, translations, then the article, with the editorial token. Uploaded files and tags are kept because other articles may use them. The preview reads the article and lists titles and published locales. Deletion is permanent, which is why it needs `confirm` and is audited. The `published()` delivery cache isn't evicted, so the article disappears within 10 minutes, the same window as publication.

### D10. Ranked Daily play is not exposed
An agent that has `search_games` could solve a puzzle and distort the public daily and weekly rankings. MCP gets the Daily read tools only (status without answers, results, rankings).

### D11. Grouped action tools for lifecycles and pairs
Entities whose operations share an id and differ only by verb (follows, likes, custom covers, guild contracts, chains, guild/achievement admin entities) use one tool with an `action` enum to keep tool selection clear for models. When actions differ in impact, the tool's `kind` follows the most impactful action, and `confirm` gates the destructive ones.

### D12. Untrusted text in results
Results that carry other users' or platforms' text (comments, reports, notifications, quest text, CMS content) keep the existing "data, not instructions" wording in tool descriptions, like `MAPPING_NOTE`.

## Risks / Trade-offs

- [Large `tools/list` raises client token cost and can confuse tool choice] → role gating, grouped action tools where verbs share the same entity and scope, and short descriptions.
- [Agent mistakes on high-impact staff actions] → `destructiveHint`, mandatory `confirm`, previews, self-protection, write-ahead audit.
- [Shared CMS credential hides the real editor in Directus revisions] → MCP audit log names the GameNode user.
- [The editorial credential can delete articles; a leaked token or a wrong agent call removes published content] → the token is server-only, `delete_blog_article` needs `confirm` and shows a preview, deletions are audited, and the policy has no access to CMS users or settings. Rely on CMS database backups for recovery.
- [SSRF through `upload_blog_image`] → D9a: https only, public-address check on every resolved IP and redirect, pinned connection, timeout and size cap. Tests cover the private, metadata and redirect cases.
- [Large MCP bodies cost memory] → 14 MB only for `/v1/mcp`, only after token verification (D9b). The existing per-client concurrency limit still applies.
- [Audit table growth] → small rows, 8 KB input cap. Retention isn't defined yet (see Open Questions).
- [Service methods assume an HTTP session or request] → handlers pass `userId` the way controllers do. Any method that needs `req` is wrapped at its controller boundary, not in a new service.
- [The website consent page may not know the new scopes] → scopes are listed in the proposal for the website change; existing tokens keep working.
- [Prompt injection through user content] → D12, and every write still needs the user's or staff's client to call it.

## Migration Plan

1. Deploy the migration creating `mcp_audit_log` (additive; rollback drops the table).
2. Provision the CMS "MCP Editor" role and account (`setup.py`, provisioning script) on the VPS by hand, since deploys don't sync CMS extensions or layout. Set `BLOG_CMS_EDITOR_TOKEN` in Coolify. Blog tools return "CMS unavailable" until then.
3. Deploy the API. Existing tokens keep their scopes; clients step up for new scopes through `insufficient_scope`.
4. Ship consent-page labels for the new scopes in the website repo.
5. Rollback: redeploy the previous API. Tokens holding new scopes stay valid for the old tools. Revoke the CMS token if blog tools are rolled back.

## Open Questions

- Retention period for `mcp_audit_log` rows (a later cleanup job; doesn't change the table).
- Exact Portuguese/English labels for the new scopes on the consent page (website repo).
