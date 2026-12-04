# Design

## Context

See `proposal.md` for motivation and scope, and the six spec deltas for acceptance behavior.

Observed in the repository:

- Epic, GOG and Nintendo already use delegated-code onboarding. `ConnectionsService` owns single-use Redis state (`ConnectionAuthStateService`, which already persists `codeVerifier` and `metadata` per state), collection validation, credential persistence and initial sync scheduling. `ConnectionCredentialService` encrypts access/refresh tokens and an optional `providerMetadata` object. `markReauthRequired` owns the transactional status/notification transition; `connection-token-lock.ts` provides per-connection refresh locks.
- `ConnectionProviderRegistry` registers capability flags and optional `authStrategy`/`syncHandlers`. `ImporterService.findProviderCandidates` dispatches `fetchLibraryGames`; providers supply source IDs to the shared `matchUnprocessed`, which also reports unmapped IDs.
- IGDB category `AmazonAdg = 23` exists in `EGameExternalGameCategory`; `AmazonAsin = 20` and `AmazonLuna = 22` exist too. No icon/store-name entry, MCP allowlist value (`core.tools.ts`, `content-admin.tools.ts`) or `public/icons` asset exists for Amazon Games (only `amazonluna.png`).
- **Every provider currently supports playtime.** `PlayerSyncStateService` creates every connection with fixed `playtime` and `discovery` stages; `PlayerDataQueueService` builds the job payload with `connectionToPlaytimeImportSource(source)`, which has no default; `PlayerDataProcessor` rejects a payload whose source does not round-trip through that conversion and calls `PlaytimeWatchProcessor.updatePlaytimeInfo`, which throws `UnrecoverableError` when `isPlaytimeImportViable` is false. A library-only provider therefore cannot be added without making stages capability-aware.
- `ConnectionsService.delete` removes the row without provider hooks; no provider revokes upstream credentials today, and this change keeps it that way.

External evidence, read during planning on 2026-12-03 from `imLinguin/nile` `main` at `5647d1532551895afc3c1ed85892e80d97abac70` (`nile/api/authorization.py`, `nile/api/library.py`, `nile/constants.py`, `nile/api/graphql.py`) and Heroic `src/backend/storeManagers/nile/games.ts`:

- Sign-in: `https://amazon.com/ap/signin` with OpenID 2.0 `checkid_setup` parameters, OAuth2 extension `openid.ns.oa2=http://www.amazon.com/ap/ext/oauth/2`, `openid.oa2.scope=device_auth_access`, `openid.oa2.response_type=code`, PKCE `S256`, `openid.oa2.client_id=device:<hex(serial + "#A2UMVHOX7UP4V7")>`, `openid.return_to=https://www.amazon.com`, `openid.assoc_handle=amzn_sonic_games_launcher`, `pageId=amzn_sonic_games_launcher`, marketplace `ATVPDKIKX0DER`. The serial is a random uppercase hex UUID. The code is read from the `openid.oa2.authorization_code` query parameter of the final amazon.com URL the user pastes.
- Device registration: `POST https://api.amazon.com/auth/register` with `auth_data` (code, `client_domain: "DeviceLegacy"`, client ID, `code_algorithm: "SHA-256"`, verifier) and `registration_data` (`app_name: "AGSLauncher for Windows"`, device type `A2UMVHOX7UP4V7`, the serial), requesting `customer_info`/`device_info` extensions and `bearer`/`mac_dms` tokens. Tokens are read from `response.success.tokens.bearer`.
- Refresh: `POST https://api.amazon.com/auth/token` with `source_token_type: "refresh_token"`, `requested_token_type: "access_token"`; returns `access_token` and `expires_in`. nile also calls `POST https://api.amazon.com/auth/deregister` on logout; this change does not use it (D4).
- Entitlements: `POST https://gaming.amazon.com/api/distribution/entitlements`, `X-Amz-Target: com.amazon.animusdistributionservice.entitlement.AnimusEntitlementsService.GetEntitlements`, `x-amzn-token`, launcher user agent, body with `clientId: "Sonic"`, `nextToken`, `maxResults: 50`, a fixed `keyId` and `hardwareHash = SHA-256(serial)` uppercase hex. Paginated by `nextToken`; nile reads only `product.id` and `product.title` and deduplicates by product ID.
- Neither nile nor Heroic fetches playtime or achievements from Amazon. Product ID format (`amzn1.adg.product.<uuid>` expected) and the exact account-identity fields in `customer_info` were not confirmed from the files read.

## Goals / Non-Goals

**Goals:** add Amazon Games as one more provider using the existing lifecycle; keep all Amazon protocol details inside the adapter; make the player-refresh pipeline accept providers that only declare discovery, without changing behavior for current providers.

**Non-Goals:** a new provider framework, upstream device deregistration or credential revocation, new mapping categories, the `mac_dms` signing flow, and title-based matching.

## Decisions

### D1. One Amazon module following the GOG adapter

Add `src/sync/amazon/` with `amazon-protocol.ts` (constants, URL builder, PKCE/serial helpers, response parsers), `amazon-connection-auth.provider.ts`, `auth/amazon-sync-auth.service.ts` (token reuse/refresh), `amazon-sync.service.ts` (entitlements), `amazon-sync.types.ts`, `amazon-sync.module.ts`, a `README.md` with pinned evidence, and `fixtures/`.

Add `EConnectionType.AMAZON_GAMES = "amazongames"` and `EImporterSource.AMAZON_GAMES = "amazongames"`, both conversions in `importer.util.ts`, and include it only in `IMPORTER_VIABLE_CONNECTIONS` and `IMPORTER_WATCH_VIABLE_CONNECTIONS`. No `UserPlaytimeSource` value is added. The value `amazongames` mirrors `epicgames` and avoids confusion with Amazon Luna/Prime.

Alternative: register Amazon under a generic "other store" provider. Rejected: the registry already scales per provider.

### D2. Delegated sign-in with a state-bound PKCE verifier and per-connection device

`initRedirectAuth` generates a 32-byte verifier and a fresh device serial, derives the client ID, and returns the sign-in URL. The verifier goes in the state's `codeVerifier`; the serial goes in its `metadata`. Both therefore live only for the existing ten-minute single-use state and are bound to user and provider.

The user pastes the final URL into `callbackParams.code`. Parse it with the platform URL parser and require `https:`, host `www.amazon.com` or `amazon.com`, no credentials, default port and exactly one nonempty, length-bounded `openid.oa2.authorization_code`. Never request the URL. Real-account validation (task 1.1) must confirm the actual landing host/path; widen only to observed amazon.com hosts, never to arbitrary domains or marketplaces not evidenced.

`completeRedirectAuth` registers the device with the code, verifier and serial, validates bearer access/refresh tokens and a finite positive `expires_in`, and takes the account identity and display name from the validated `customer_info` extension. If the registration response does not carry a stable account ID, task 1.1 must identify the evidenced source before implementation proceeds; do not substitute the device serial or email. Credentials persist the serial in encrypted `providerMetadata` (also needed for `hardwareHash`). Error messages stay generic and no Axios error/config, code or verifier is logged.

Each connection registers its own device, so the user sees one "AGSLauncher for Windows" device per GameNode link. Reconnecting registers a new device and replaces the stored credentials; earlier devices are left on the account (D4).

Alternative: a GameNode-hosted OAuth callback. Rejected because the evidenced client ID only accepts amazon.com return URLs.

### D3. Locked refresh, preserving the refresh token

Follow the GOG/Epic lifecycle: reuse the access token within the existing five-minute freshness margin; otherwise acquire `amazon-token-refresh-lock:<connectionId>`, reread credentials, refresh through `uncancellableProviderCall`, persist the new access token and expiry (and a replacement refresh token only if one is returned) before releasing the lock, and reject persistence after lost lock ownership. Budget scope is `amazongames:user:<accountId>`.

A missing refresh token or an invalid-grant response verified by task 1.1 triggers `markReauthRequired`. Timeouts, 429, 5xx and malformed replies preserve credentials and status. Until a definitive invalid-grant shape is captured, treat only an observed and fixture-backed status/body as terminal.

### D4. Disconnect and reconnect are local only

`ConnectionsService.delete` stays unchanged: it removes the connection and, through the existing relation, its encrypted credentials, without calling Amazon. No deregistration hook is added to `ConnectionProviderAuthStrategy`. Reconnect overwrites credentials as for other delegated providers. The client handoff tells users that GameNode appears as a registered "Amazon Games" device and that they can remove it from their Amazon account's device settings.

Alternative: best-effort upstream deregistration on delete and reconnect. Rejected by product decision: it adds a provider hook and failure handling that no other provider has, for a cleanup the user can perform on Amazon.

### D5. Complete entitlement retrieval and AmazonAdg matching

Fetch entitlements through `cancellableProviderCall` with finite timeouts, following `nextToken` until absent. Validate each page envelope; reject a repeated token (including multi-token cycles), a page with invalid items, or exceeding a bounded page cap (e.g. 200 pages × 50) as incomplete. Use `syncPoint: null` for full snapshots; do not depend on Amazon's incremental sync point. Deduplicate by validated string `product.id`. Exclude an entitlement as non-game only if task 1.1 confirms a field that identifies it (e.g. product line/type); otherwise keep it. Decorate the library method with `@PlayerLibrarySnapshot()`.

The importer handler resolves the connection, reads the snapshot and calls `matchUnprocessed` with `EGameExternalGameCategory.AmazonAdg` and PC platform `6`, registering unmapped IDs with `product.title` as name and the current owner through the existing helper. Add `AmazonAdg` to the icon map (`amazongames`), store-name helpers ("Amazon Games"), the MCP category allowlists, and add `public/icons/amazongames.png`. Do not build store URLs from product IDs.

If task 1.1 shows IGDB `AmazonAdg` UIDs use a different representation than entitlement IDs (e.g. a bare UUID vs. the `amzn1.adg.product.` prefix), normalize in one adapter function proven by fixtures; never fall back to title matching.

Outcome (2026-12-03 smoke test): entitlement IDs are different values from IGDB `AmazonAdg` UIDs, not a different representation of them, so no normalization applies. Matching stays verbatim and coverage comes from curation (the lead's daily name/store mapping job). See `contract-evidence.md`.

### D6. Capability-aware player refresh stages

Change `PlayerSyncStateService` to initialize only the stages a provider declares (`playtime` iff `isPlaytimeImportViable`, `discovery` iff `isImporterWatchViable`) by consulting `ConnectionProviderRegistry`. `dueStages`, outcome aggregation and status ignore stages the provider no longer declares, so any stray persisted stage is inert without a data migration.

Change the `PlayerDataJob` payload `source` to the connection type (or make the playtime source optional) so `PlayerDataQueueService` and the processor's identity check no longer require a playtime source. Keep job identity validation equally strict: owner user, owner source and payload source must still agree. In-flight jobs enqueued with the old payload must still validate during rollout (accept both shapes for existing providers until drained).

Alternative: register a no-op playtime handler for Amazon. Rejected because it would report a playtime stage that never runs, contradict `isPlaytimeImportViable: false` and hide misconfigurations for other providers.

### D7. Additive contract surfaces

Add `amazongames` to notification provider DTO enums and the re-auth preview display name ("Amazon Games"); update registry tests/counts, constructor mocks and worker-module fixtures. Document linking and library behavior in `docs/connection-federated-auth.md` and `docs/player-data-imports.md`; regenerate `server_swagger.json`; write `handoff-clients.md` with discovery flags, paste-the-final-URL instructions for desktop/mobile, reconnect behavior, and the absence of playtime/achievements.

## Risks / Trade-offs

- [Unofficial, launcher-impersonating endpoints] → Keep all constants in `amazon-protocol.ts` with pinned evidence; gate rollout on a real-account smoke. A breaking change disables only this provider by reverting all of its wiring together: the `AMAZON_GAMES` entry in `ConnectionProviderRegistry`, the `registerAuthStrategy(AMAZON_GAMES, …)` call and the `AmazonConnectionAuthProvider` injection in `ConnectionsModule`, the `registerSyncHandlers(AMAZON_GAMES, …)` call in `ImporterService`, and `AMAZON_GAMES` in the importer and importer-watch viability lists. Both register calls throw for an unregistered type during module init, so removing only the registry entry stops the server from starting.
- [Account-security perception and leftover devices] → Users sign in on amazon.com and see a registered launcher device, which stays after disconnecting (D4). Handoff copy must say GameNode registers a device and explain how to remove it on Amazon. Revisit if users report accumulated devices.
- [Unknown identity field, ID format and non-game entitlements] → Task 1.1 captures redacted fixtures before code depends on them; no guessed identity, normalization or exclusion ships.
- [Low `AmazonAdg` coverage in IGDB] → Unmapped titles enter curation with names so moderators/agents can map them; expect a higher unmapped ratio than Steam/GOG.
- [Prime Gaming confusion] → Games claimed as keys for other stores do not appear; handoff and docs state this explicitly.
- [Stage refactor touches every provider] → Existing providers keep both stages; tests cover old-payload jobs, unchanged two-stage behavior and status output for current providers.

## Migration Plan

1. Complete task 1.1 evidence, then land the capability-aware stage change (D6) with regression tests for existing providers before wiring Amazon.
2. Implement auth, refresh and entitlements; wire the provider with importer flags only. Run typecheck/build and affected suites; regenerate the API document.
3. Controlled real-account smoke: link, manual import, automatic import, reconnect, refresh, local disconnect. Keep rollout pending until it passes.
4. Deploy additively; no migration or new environment variable is expected (confirm). Rollback: remove the registration and handlers; queued Amazon jobs fail provider validation as unrecoverable. Retain encrypted connections and imported games.

## Open Questions

- The exact path of the final landing URL (root versus an `/ap/maplanding`-style path). `openid.return_to` is fixed to `https://www.amazon.com`, so the host is fixed; task 1.1 records the observed path and the parser checks host and code only, not the path.
- Exact access-token lifetime; informational only, since refresh uses the returned `expires_in`.
