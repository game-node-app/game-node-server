# Verification: expand-mcp-capabilities

Date: 2026-11-28. Environment: local Linux worktree
`/home/cassi/.t3/worktrees/game-node-server/t3-4fc7e5d9-5a48d375615f8948`,
Node v24.22.1, pnpm 10.34.9, Claude Code 2.1.330, MySQL 8.4.13,
Redis 8.10.3, MinIO, and a disposable Directus 12.6.0 CMS (`mcp-92` compose
project with its own volumes).

## Automated checks

| Command | Result |
| --- | --- |
| `pnpm test` | 127 suites, 1587 tests passed |
| `pnpm test:integration` | 107 suites, 1198 tests passed |
| `pnpm test:typecheck` | passed |
| `pnpm lint` | **fails before ESLint runs**: ESLint 9.21.0 cannot find `eslint.config.(js\|mjs\|cjs)`; the repo still uses the legacy `.eslintrc.js`. Exit 2. |
| `ESLINT_USE_FLAT_CONFIG=false npx eslint <changed ts files>` | 0 errors, 0 warnings after Prettier |

The compiled API (`dist/src/main`) booted with `AppModule` and all seven MCP tool
providers; Nest resolved every injected service with no circular-dependency or
missing-provider error.

The full suites ran on the final source. A final Prettier-only pass followed;
the formatted tree passed `pnpm test:typecheck` and the `src/mcp` + `src/importer`
unit suites (15 suites, 243 tests). `pnpm lint` is a pre-existing repository
infrastructure issue: fixing it needs an `eslint.config.js` migration, which is
outside this change.

## Claude Code client

Verified in a temporary local-scope project (removed afterwards):

```
$ claude mcp add --transport http gamenode http://localhost:5000/v1/mcp --scope local
Added HTTP MCP server gamenode with URL: http://localhost:5000/v1/mcp to local config

$ claude mcp get gamenode
gamenode:
  Scope: Local config (private to you in this project)
  Status: ! Needs authentication
  Type: http
  URL: http://localhost:5000/v1/mcp

$ claude mcp remove gamenode --scope local
Removed MCP server gamenode from local config
```

`Status: Needs authentication` is the expected OAuth discovery result before the
browser flow; it confirms Claude Code parsed the HTTP transport and the
protected-resource metadata. The same command is written in `docs/mcp.md`.

## OAuth issuance

- `GET /.well-known/oauth-protected-resource/v1/mcp` returned 16 scopes and
  included all ten new ones (`profile:read/write`, `social:read/write`,
  `play:read/write`, `admin:read/write`, `admin:moderation`, `blog:write`).
- Dynamic registration + authorization code with PKCE S256 + consent worked
  against the real Better Auth endpoints.
- Claims for the regular and editor tokens: `iss = http://localhost:5000/v1/auth`,
  `aud = http://localhost:5000/v1/mcp`, `sub` = the GameNode user id, scope list
  as requested.
- A limited token requested only `openid games:read library:write`; its
  `add_game_to_library` call succeeded, proving old scopes keep working.
- Test users were created directly in the local Better Auth tables (email/password
  sign-up is disabled in this deployment) and sessions were inserted as real
  Better Auth session rows; the OAuth access tokens themselves were issued by
  Better Auth through the normal authorization-code flow.

## tools/list by role

Real `POST /v1/mcp` JSON-RPC calls (`initialize`, `notifications/initialized`,
`tools/list`) with each token:

| Connection | Role(s) | Tools |
| --- | --- | --- |
| regular user | user | 73 |
| editor | user, editor | 95 |
| admin | user, admin | 116 |

- Editor minus regular = 22: 11 guild/achievement administration tools and 11
  blog tools. No moderation or ADMIN-only tools.
- Admin minus editor = 21: the 3 mapping tools, all 10 moderation tools, and the
  8 ADMIN-only content tools (codes, awards, recap, external mapping, Epic fill).
- The regular list contains no blog or moderation tool.
- A limited-scope token still sees the same 73 tools because `tools/list` is
  role-filtered, not scope-filtered; the step-up happens on `tools/call` (tested
  in `mcp.controller.spec.ts` and below).

## insufficient_scope

Calling `list_library` (needs `library:read`) with the limited token:

```
HTTP/1.1 403 Forbidden
WWW-Authenticate: Bearer error="insufficient_scope", scope="library:read",
  resource_metadata="http://localhost:5000/.well-known/oauth-protected-resource/v1/mcp",
  error_description="access token is missing required scope: library:read"

{"jsonrpc":"2.0","error":{"code":-32000,
 "message":"access token is missing required scope: library:read"},"id":null}
```

## One write per group

All calls below went through the MCP endpoint with the real OAuth token. Side
effects were checked in MySQL after the calls.

| Group | Tool(s) | Result | Side effect checked |
| --- | --- | --- | --- |
| Profile/social | `manage_follow` | `applied: true` | `notification_inbox` row `profile.followed` for the editor, actor = regular user |
| Profile/social | `create_post`, `create_comment` | created | `activity` rows type `POST` for both users; `notification_inbox` `comment.created` for the editor |
| Library | `create_collection`, `add_game_to_library`, `set_library_favorite` | created / `is_favorite: true` | collection entry with the collection linked; `activity` type `COLLECTION_ENTRY` |
| Engagement | `get_guild_overview`, `mark_guild_board_seen`, `set_recap_goals`, `set_featured_achievements` | success | guild profile created lazily, `hasUnseenBoard: false`, year goal 2026 = 12 |
| Moderation | `report_content` (regular), `handle_report` (admin, discard) | report 14 closed | `mcp_audit_log` row `handle_report`, target `14`, status `applied` |
| Content admin | `manage_guild_event` create + publish (editor) | event `a9b14dd2-b247-4f82-a1c9-b63ce6ded03a` published | audit rows for create and publish, status `applied` |
| Blog | uploads, tag, article, publish, delete (editor) | see below | audit rows for each write |

Rate limits and lockout refusals are covered by the unit suites (registry spec)
and were not re-triggered in this end-to-end pass.

## Audit log

Sample from `mcp_audit_log` during the run:

| tool | target | status | note |
| --- | --- | --- | --- |
| `handle_report` | `14` | `applied` | admin discard |
| `manage_guild_event` | `mcp-verification-2026-11-28` | `applied` | editor create |
| `manage_guild_event` | `a9b14dd2-…` | `applied` | editor publish |
| `upload_blog_image` | `MCP verification cover` | `applied` | input stored as fingerprint |
| `set_blog_translation_status` | `77eaa2e3-…` | `failed` | CMS reason `The review tag requires a game and a rating…` |
| `delete_blog_article` | `840e463f-…` | `preview` then `applied` | confirmation flow |

Redaction was confirmed directly: `JSON_EXTRACT(input, '$.data_base64')` for the
upload rows returned only `{"bytes": 2303, "sha256": "…"}` and
`{"bytes": 3890, "sha256": "…"}`, never image bytes. The failed publish row kept
the CMS reason, showing failures are audited as `failed`. Fail-closed insert,
8 KB truncation and lockout refusal are covered by `mcp-registry.spec.ts`.

## Blog end to end (editor, no CMS UI)

Only MCP tools were used:

1. `upload_blog_image` (base64 PNG cover, 3890 bytes) → file
   `e040c725-c1fc-496c-aeef-414cfe73a07f`.
2. `upload_blog_image` (base64 PNG inline image, 2303 bytes) → file
   `cc155585-7ec0-4677-9907-5e1d6967a533`.
3. `create_blog_tag` "MCP Verification" → `mcp-verification` (existing tag
   returned on later runs, as designed).
4. `create_blog_article` with cover, tag, English and pt-BR translations and the
   inline image `/assets/<id>` in both bodies → article
   `840e463f-5dc2-4342-9791-7b641e35daca`, both translations `draft`.
5. `set_blog_translation_status` published only `en`
   (`published_at 2026-11-28T01:04:10.489Z`); pt-BR stayed `draft`.
6. Public API, after the CMS media hook wrote the content-addressed WebP copies:
   - `GET /v1/blog/post?locale=en` → article present.
   - `GET /v1/blog/post/:id?locale=en` → 200, title "MCP verification delivery
     article", `availableLocales: ["en"]`, cover
     `http://localhost:5000/v1/blog/media/419690d8…webp` (200, `image/webp`,
     1442 bytes).
   - Inline `<img>` in the sanitized content pointed at
     `http://localhost:5000/v1/blog/media/2dd514fe…webp` (200, `image/webp`,
     740 bytes).
   - `GET /v1/blog/post/:id?locale=pt-BR` fell back as designed:
     `requestedLocale: pt-BR`, `resolvedLocale: en`.
7. `delete_blog_article` without confirm returned the preview listing both
   titles and `published_locales: ["en"]`; with `confirm: true` it deleted the
   article, 2 translations and 1 tag link, keeping files and tags.

## Fixes discovered during verification

- `manage_guild_event` could not create or publish through a real MCP client:
  the zod input schema omitted the required `objective_type`, and it required
  every create field even for `publish`/`archive`. The schema now includes
  `objective_type` and marks create-only fields optional; the REST DTOs still
  enforce them through `validateDto`. `manage_guild_bounty` had the same
  publish/archive problem and was fixed the same way. Regression tests parse the
  registered schemas directly (`content-admin.tools.spec.ts`), which the earlier
  handler-level tests bypassed.
- Removed an unused `PreferredPlatformModule` import in `importer.module.ts`
  that failed the legacy-config lint pass over the changed files.
- Prettier was applied to the changed TypeScript files, so the legacy-config
  lint run reports 0 problems.

## Deviations and local limitations

- The disposable CMS runs on the Directus Core license, which disables
  `custom_permission_rules_enabled` in 12.6. `setup.py` therefore could not
  apply the filtered delivery/preview rules locally; the local roles were
  provisioned without filters so the flow could run. The "MCP Editor" role
  itself was created exactly as in production (CRUD on articles, translations
  and tag links; create/read on tags and files; nothing on system collections),
  and `docker/cms/check-roles.py` passed, including 403 on `POST /users` and
  `PATCH /roles`. Public delivery filters published translations in application
  code (`selectPublishedArticles`), so the public checks above remain valid.
  Production uses the unfiltered-by-code delivery token with the CMS-side
  filters from `setup.py`; that part of 8.1 remains verified by the script and
  was not reproducible on the Core-licensed local CMS.
- Publication/deletion pick-up is subject to the existing 10-minute delivery
  cache. The cache was cleared between repeated local attempts; the successful
  run above used a cold cache and served the article immediately.
- `tools/list` is deliberately not scope-filtered. A token with old scopes sees
  the full role-allowed list and receives `insufficient_scope` on a call it
  cannot make, which is what enables client step-up.

## Cleanup

- API process stopped (`GET /v1/health` → connection refused).
- Disposable CMS stopped and removed with its volumes:
  `docker compose -p mcp-92 … down -v` removed `mcp-92-cms-database`,
  `mcp-92-cms-assets`, `mcp-92-cms-published-media` and the `mcp-92` network.
- Both test users (regular and editor), their sessions, profiles, libraries,
  entries, collections, posts, comments, activities, notifications, follows,
  reports, guild profile/goals, audit rows and the test guild event were deleted
  from the local database; counts for `user`, `profile`, `library`, `session`,
  `mcp_audit_log`, `notification_inbox`, `post` and `activity` are zero for
  those ids.
- Temporary client scripts, tokens and the copied public-media directory were
  removed. The local Claude Code config entry was removed with
  `claude mcp remove`.
- The additive `AddMcpAuditLog` migration remains applied to the local database,
  which is the intended deployment state.
