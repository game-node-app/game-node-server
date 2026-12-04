# Proposal

## Why

Users who own PC games through the Amazon Games launcher (purchases and Prime Gaming claims delivered to that launcher) cannot connect the account or bring those games into GameNode. Amazon publishes no API for this, but the open-source launcher client used by Heroic (`nile`) demonstrates a delegated sign-in and an entitlements endpoint that fit the existing delegated-code connection, importer and player-sync pipelines.

## What Changes

- Add an `amazongames` provider with `authMode: "delegated_code"`. The user signs in on amazon.com through the Amazon Games launcher sign-in page and pastes the final amazon.com URL. The server extracts the authorization code, registers a GameNode device for the account with a PKCE verifier bound to the GameNode state, and stores encrypted per-connection credentials. Refresh and re-authentication reuse the existing lock, credential and notification helpers.
- Import the account's complete Amazon Games entitlement list manually and automatically (importer and importer watch), including never-launched games. Match product IDs against the existing IGDB category `AmazonAdg` (23) on PC, reuse processed/ignored handling and register unmatched products, with their entitlement titles, in the unmapped curation queue.
- Make periodic player refresh capability-aware: a provider that does not support playtime import runs only the discovery stage, instead of failing an unconditional playtime stage. Existing providers keep both stages.
- Expose `AmazonAdg` in MCP mapping-category filters, icon/store-name helpers and notification provider values, and add an `amazongames` icon asset.
- Out of scope: playtime and achievements (no Amazon source is known; capability flags stay `false`), Prime Gaming offers that are redeemed on other stores (GOG/Epic/etc. keys), Amazon Luna, game downloads/launching, device management UI, new mapping categories and new dependencies.

## Capabilities

### New Capabilities

- `amazon-games-sync`: Amazon Games device credential lifecycle and complete entitlement retrieval for library import.

### Modified Capabilities

- `connection-auth`: Amazon Games delegated-code onboarding, verified callback input and re-authentication notifications.
- `connection-provider-registry`: Amazon Games discovery flags (importer and importer watch only) and shared `AmazonAdg` matching.
- `player-data-sync`: refresh stages limited to the capabilities a provider declares.
- `unmapped-external-games`: register unmapped Amazon product IDs with owner and entitlement title.
- `mcp-mapping-tools`: accept the existing `AmazonAdg` category in mapping tools.

## Impact

- New `src/sync/amazon/` adapter module: protocol constants, auth provider, device-token helper/refresh service, entitlement sync service, types, fixtures and focused tests.
- Existing `src/connection/` (enum, constants, registry, notification provider values), `src/importer/` (source enum, conversions, handler), `src/sync/player-data/` (stage initialization, job payload source, processor), `src/game/external-game/external-game.utils.ts`, `src/mcp/tools/core.tools.ts` and `content-admin.tools.ts`, `src/notifications/`, `public/icons/`.
- The player-data job currently derives a mandatory `UserPlaytimeSource` from every connection; that payload check and the fixed `playtime`/`discovery` stage set change so a library-only provider can exist. No database migration is expected (stages are JSON, connection/source columns are strings); confirm during implementation.
- Additive API changes: `amazongames` in discovery, connection, importer and notification enums; regenerate `server_swagger.json` and hand off login instructions to clients.
- The sign-in client, device registration and entitlements endpoints are unofficial and impersonate the Amazon Games launcher; Amazon can change or block them. Real-account verification of the callback URL, token lifetimes, entitlement payload, product ID format and `AmazonAdg` coverage is an explicit acceptance gate before rollout. No real account was used during planning.
