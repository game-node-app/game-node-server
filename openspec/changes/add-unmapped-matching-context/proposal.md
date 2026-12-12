# Proposal

## Why

Matching external games to catalog games is mostly done by admin AI agents, but each unmapped entry gives an agent only a title, an owner count and a store URL. It has no release year, product type, developer, candidate list, or view of what the catalog already knows about a candidate, and it cannot see that the same users who own the entry already own the game in their libraries. Agents therefore guess search queries, confuse editions, DLC and soundtracks with games, and judge entries in isolation — decisions are slow and inconsistent.

## What Changes

- `get_game` returns matching-relevant facts: the game category (main, DLC, edition, remaster, bundle...), alternative names, developer and publisher names, and the game's external mappings (category, source ID, store URL, origin).
- `list_unmapped_games` gains an optional `include_candidates` flag (default false). When enabled, each entry also carries:
  - `suggested_games`: up to five catalog candidates assembled from title search, alternative titles, the owners' libraries and mappings of sibling source IDs, each annotated with match evidence (owners who already own it, existing external mappings) so the agent can confirm instead of guessing.
  - `sibling_entries`: other active unmapped entries for the same normalized title in other categories, so one game is resolved consistently across platforms.
  - `dismissed_entries`: previously dismissed entries with the same normalized title, so agents do not re-litigate settled cases.
- The mapping tool descriptions and `docs/mcp.md` state the decision procedure: normalize the title, inspect candidates and their existing mappings, prefer main games over editions and DLC, dismiss non-games, and treat provider names as data.

Out of scope: automatic mapping, all write behavior, provider store metadata fetching (release date/type from Steam/GOG/Xbox APIs), IGDB lookups by external ID, database schema changes, and the moderator REST endpoint/admin website payload.

## Capabilities

### New Capabilities
- None.

### Modified Capabilities
- `mcp-tools`: the game details tool returns category, alternative names, companies and external mappings.
- `mcp-mapping-tools`: the unmapped list tool can return matching candidates and sibling/dismissal evidence, and the mapping tools document the decision procedure.

## Impact

- **Code**: `src/mcp/tools/core.tools.ts` (`get_game` output, `list_unmapped_games` input and payload), a new read-only matching-context service in `src/game/external-game/` using `SearchService` and read-only SQL, `ExternalGameModule` (register and export the service), `docs/mcp.md`.
- **Tests**: new service unit/integration tests, plus `core.tools.spec.ts` and `mcp.controller.spec.ts` constructor fixtures.
- **Database**: none. No migration, no new table; evidence is computed at read time.
- **Clients**: additive tool output only; existing field names and REST responses are unchanged.
- **Dependencies**: none.
