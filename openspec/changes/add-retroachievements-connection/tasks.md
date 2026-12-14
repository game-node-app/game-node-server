# Tasks

## 1. Provider base

- [x] 1.1 Add the `retroachievements` values to the connection, importer, playtime and category enums and every exhaustive helper, registry, DTO enum, MCP category list and icon.
- [x] 1.2 Add `src/sync/retroachievements/` (paced client, types, console to platform map, module) with unit tests.
- [x] 1.3 Register the public-identifier auth strategy and document `RETROACHIEVEMENTS_API_KEY`.

## 2. Synchronization

- [x] 2.1 `platforms` column on the unmapped queue (migration, registration, DTO, matching context, MCP output, `docs/mcp.md`).
- [x] 2.2 Importer handler with unmapped registration; every provider reports platforms from the importer and the playtime sync.
- [x] 2.3 Achievement catalogue, unlocks and sync jobs.
- [x] 2.4 Playtime handler that also queues achievement jobs.

## 3. Contract and validation

- [x] 3.1 Regenerate `server_swagger.json`; update `docs/connection-federated-auth.md` and `docs/player-data-imports.md`.
- [x] 3.2 Clients: connection, onboarding, importer, achievements, playtime and admin surfaces.
- [x] 3.3 Real-account smoke test: connect, sync, unmapped registration with console, curated mapping, import, achievements, playtime, disconnect.
