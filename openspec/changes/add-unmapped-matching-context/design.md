# Design

## Context

See `proposal.md` for motivation.

Current state that shapes the approach:

- `ExternalGameService.getUnmappedGames` returns a raw aggregate: entry id, source uid, category, name and owner count. The MCP tool only reshapes it and adds a store URL. The REST controller uses the same method, so its shape must stay intact.
- `get_game` loads cover, genres and platforms only. `Game` already has `category`, `firstReleaseDate`, `alternativeNames`, `involvedCompanies` (with developer/publisher flags) and `externalGames` (category, uid, url, origin, year), so the extra facts need no new source of truth.
- Ownership data is local and indexed: `collection_entry` has a unique index on `(libraryUserId, gameId)`; `unmapped_external_game_owner` has a primary key on `(unmappedExternalGameId, userId)`. Owner-overlap is a read-only join.
- Title matching uses Manticore through `SearchService`. It throws on engine failures.
- `ExternalGameService` is constructed directly in six existing tests, so changing its constructor is expensive. `SearchModule` exports `SearchService` and imports only `HttpModule`, so importing it into `ExternalGameModule` creates no cycle.
- The queue table is small (entries only, not the catalog) and has no normalized-name column.

## Goals / Non-Goals

**Goals:**
- Give an admin agent enough evidence to pick a catalog game (or dismiss) in one list call.
- Keep the change read-only, additive and behind an opt-in flag.
- Reuse existing data and indexes; no migration.

**Non-Goals:**
- Writing, pre-mapping or auto-resolving anything.
- Fetching provider store metadata (Steam/GOG/Xbox APIs) or querying IGDB by external ID.
- Changing the moderator REST endpoint or its website payload.
- Matching quality scoring beyond candidate ordering and evidence counts.

## Decisions

### New read-only service instead of extending `ExternalGameService`
Add `UnmappedMatchingService` in `src/game/external-game/`, provided and exported by `ExternalGameModule` and injected into `CoreTools`. It depends on the `UnmappedExternalGame` repository, `SearchService` and `DataSource` (for the aggregate queries). `ExternalGameModule` imports `SearchModule`.

*Alternatives:* put methods on `ExternalGameService` (forces a `SearchService` constructor change and updates six test fixtures); build the logic in `CoreTools` (MCP-local, hard to cover with DB integration tests, mixes transport with queries).

### Opt-in `include_candidates`, computed per request
`list_unmapped_games` gains `include_candidates` (default `false`). Only that path builds context, so default payloads stay small and existing agents keep working. The REST endpoint and `getUnmappedGames` are untouched. Evidence is computed at read time so mappings created by the IGDB sync, the bulk fill, moderators or the agent itself are always reflected; no cache, no new table.

### Candidate sources and ordering
For each entry with a name:

1. **Title search:** `SearchService.searchGames` with the entry name, limit 10. Classify each hit as `title` (normalized names equal) or `alternative_title` (equal to one of the game's alternative names); otherwise keep it as a fuzzy hit with the lowest rank.
2. **Owner libraries:** one grouped query per page, only for entries with 2–200 owners:
   `collection_entry` joined to `unmapped_external_game_owner` on the user id, grouped by `(entryId, gameId)`, kept at 2+ owning users. Match reason `library_overlap`.
3. Merge by game id, rank `title` > `alternative_title` > `library_overlap` count, cap five per entry. Every candidate is annotated with its catalog fields and its existing external mappings so an agent can see "this game already maps Steam 123".

Title search stays the main generator because it is cheap and explainable; owner overlap is the behavioral fallback that resolves localized, renamed and nameless entries. Owner overlap is deliberately never the sole automatic decision.

### Sibling and dismissed entries
One query over `unmapped_external_game` compares normalized names, excluding the entry itself and splitting active siblings (other categories) from dismissed entries. Names are normalized in SQL with the same punctuation-to-space expression `Game.searchName` uses, because the queue has no normalized column.

`shortcut: the normalized scan covers the whole unmapped queue table; add a stored generated column with an index if the queue grows into the hundreds of thousands of rows.`

### Search failure degrades, never fails
`SearchService` errors are caught around the title step. Entries are still returned with owner-overlap and sibling evidence, and the failure is logged. The list tool must remain usable when Manticore is down.

### `get_game` enrichment
Load `alternativeNames`, `externalGames` and `involvedCompanies.company` in the existing by-id lookup. Map to category name, up to 20 alternative names, developer/publisher names, and up to 50 external mappings (category name, source ID, URL, origin). Treat missing relation arrays as empty so existing tests and partial fixtures keep working. No role gate: source IDs and origins are not sensitive, and the data matters to any user comparing a game's stores.

### Decision guidance in tool descriptions
Update `MAPPING_NOTE` and the three tool descriptions, and add a short "Matching workflow" section to `docs/mcp.md`. Descriptions are the agents' actual instructions, so the checklist lives there instead of in a separate integration.

### Tests
- Pure unit tests for title normalization, match classification and candidate ordering.
- Integration test against the shared test database (same harness as `external-game.service.integration.spec.ts`) covering owner overlap, sibling entries, dismissed entries and the no-name entry case.
- `core.tools.spec.ts` asserts the new payload fields and that `get_game` tolerates a game without the new relations.
- `mcp.controller.spec.ts` fixture gains the new dependency.

## Risks / Trade-offs

- **Owner overlap reflects taste, not identity** — a popular game is owned by many users regardless of relation. Mitigation: title matches rank first, counts are shown as evidence, and nothing is auto-mapped.
- **Most entries have few owners** — overlap is empty for them. Mitigation: title, alternative-title and sibling evidence still work; low-owner entries simply get fewer candidates.
- **New Manticore dependency in the external-game module** — a search outage now touches this module. Mitigation: the dependency is only on the opt-in path and failures degrade to empty title candidates.
- **Aggregate query cost** — owner libraries can be large. Mitigation: 2–200 owner window per entry, one grouped query per page, five-candidate cap; indexes already cover both joins.
- **Normalized sibling scan** — full scan of the queue table. Mitigation: the table holds only unresolved/dismissed source IDs; the shortcut above names the upgrade path.
- **`get_game` payload growth** — games can have dozens of mappings and alternate titles. Mitigation: 20/50 caps and ordering by category.
- **Prompt injection via provider names** — unchanged; names stay data fields, and the new context only references catalog rows.

## Migration Plan

None at the database level. Deploy the server; output changes are additive and the new work is behind a default-off flag. Rollback is reverting the deploy; no data is written by this change.

## Open Questions

- Whether the moderator website wants the same context in `GET /v1/game/external/unmapped`. Deferrable: it can consume the same service later without changing these specs.
