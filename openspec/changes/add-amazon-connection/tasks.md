# Tasks

## 1. Amazon Games contract evidence

- [x] 1.1 Confirm the contracts in design D2/D3/D5 against a controlled Amazon account and the pinned nile source: final sign-in landing URL (host, path, code parameter), device-registration response including the stable account ID and display-name fields in `customer_info`, token lifetimes, refresh response, a definitive invalid-grant response, entitlement page envelope, `nextToken` behavior, product ID format, any field that identifies non-game entitlements, and whether entitlement IDs equal IGDB `AmazonAdg` UIDs for at least three known games. Deliver `contract-evidence.md` in this change plus minimal redacted fixtures; keep missing evidence explicit and do not substitute guesses.
- [x] 1.2 Add `src/sync/amazon/` protocol constants, PKCE/serial/client-ID helpers, sign-in URL builder, response types and parsers, plus `README.md` with pinned evidence and `fixtures/`, without a new dependency or environment variable; verify with unit tests that the client ID matches nile's derivation for a fixed serial, that parsers reject missing tokens, invalid expiries, missing identity, malformed pages and non-string product IDs, and that thrown errors contain no code, verifier or token values.

## 2. Capability-aware player refresh

- [x] 2.1 Make `PlayerSyncStateService` create, schedule and aggregate only the stages the provider declares (`playtime` iff playtime import is viable, `discovery` iff importer watch is viable) and ignore stray persisted stages; verify with `player-sync-state` tests that current providers keep both stages and success timestamps, and that a discovery-only provider never reports a playtime stage.
- [x] 2.2 Change the player-data job payload so it no longer requires a playtime source, keeping strict owner/user/source identity checks in `PlayerDataQueueService` and `PlayerDataProcessor`, and accepting jobs already queued with the old payload; verify with processor, queue and `player-sync-state.integration` tests covering old-payload jobs, mismatched sources and a discovery-only run that completes and advances next eligibility. Update the stage section of `docs/player-data-imports.md`.

## 3. Connection and credential lifecycle

- [x] 3.1 Add `EConnectionType.AMAZON_GAMES` (`amazongames`) to the importer and importer-watch lists only, register it in `ConnectionProviderRegistry` with `delegated_code`, and implement the auth provider (sign-in URL with state-bound verifier and serial, strict callback URL parsing, device registration, identity validation); verify with provider and `connections.service` tests covering valid linking, foreign host/scheme/port/credentials, missing or duplicate code, expired/replayed/wrong-user state, rejected code, missing identity, and the manual `POST /v1/connections` rejection.
- [x] 3.2 Implement access-token reuse and locked refresh with the existing crypto, token-lock and re-auth helpers, storing the serial in encrypted provider metadata; verify with focused tests for concurrent refresh, refresh-token preservation and replacement, lost lock, verified invalid grant and missing refresh token (one notification per transition), and transient/malformed failures leaving credentials unchanged.
- [x] 3.3 Wire the Amazon module through `ConnectionsModule`, add `amazongames` to notification provider enums and the "Amazon Games" re-auth display name, add `public/icons/amazongames.png`, and update constructor mocks and module fixtures; verify discovery flags, safe connection DTOs, that deleting an Amazon connection removes it and its credentials without any Amazon request, and the connection/notification suites. Document Amazon linking, device registration (left on the account after disconnect) and credential lifecycle in `docs/connection-federated-auth.md`.

## 4. Entitlement library, import and curation

- [x] 4.1 Implement account-scoped complete entitlement retrieval with `@PlayerLibrarySnapshot()`, `nextToken` pagination, cycle detection, page cap, deduplication, finite timeouts and the `amazongames:user:<accountId>` budget scope; verify with Amazon sync-service tests for multi-page and empty libraries, duplicate IDs, malformed pages, cursor cycles, cancellation, deadline expiry and 429 isolation between two accounts.
- [x] 4.2 Add `EImporterSource.AMAZON_GAMES`, both importer conversions and the `fetchLibraryGames` handler using `matchUnprocessed` with `AmazonAdg` and PC platform `6` (with the ID normalization proven in 1.1, if any); verify through importer tests for processed/ignored/includeMarked behavior, manual import, automatic import into a destination collection, never-launched games and no import after a failed later page.
- [x] 4.3 Register unmapped Amazon IDs with owners and entitlement titles, add `AmazonAdg` to the icon map, store-name helpers and both MCP category allowlists; verify with external-game, unmapped-registration and MCP tool tests (category filter, no store URL, `agent` mapping conflict handling, untitled entitlement keeps a previously known name). Document Amazon library, Prime Gaming limits and mapping behavior in `docs/player-data-imports.md`.

## 5. Client contract and integrated validation

- [x] 5.1 Regenerate `server_swagger.json` and write `handoff-clients.md` in this change with the `amazongames` enums and flags, paste-the-final-URL instructions for desktop and mobile, the registered-device notice with how to remove the device on Amazon, local-only reconnect/disconnect behavior and the absence of playtime and achievements; verify examples match the actual init/callback DTOs and contain no credential values.
- [x] 5.2 Run `pnpm test:typecheck`, `pnpm build` and the affected Jest suites (connections, notifications, importer, importer-watch, player-data, playtime-watch, external-game, MCP, Amazon); verify worker dependency injection loads and all suites pass.
- [x] 5.3 Complete a controlled Amazon-account smoke test covering linking, manual and automatic import including a never-launched game, an unmapped title appearing in curation, token refresh, reconnect, and disconnect removing local data only; record redacted outcomes in `contract-evidence.md`. Confirm no migration or environment variable is needed, and keep rollout pending until this passes.

## Workflow follow-up

- Archive the change after the real-account smoke test passes and the client handoff is accepted.
