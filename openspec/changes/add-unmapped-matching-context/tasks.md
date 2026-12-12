# Tasks

## 1. Game details context

- [x] 1.1 Extend `CoreTools.getGame` to load alternative names, external mappings and involved companies, and return category, alternative names (max 20), developers, publishers and external mappings (max 50, category/source ID/URL/origin). Verify `bun test src/mcp/tools/core.tools.spec.ts` passes, including a case where the new relations are absent.
- [x] 1.2 Add `core.tools.spec.ts` scenarios for a game with a Steam and a GOG mapping and for an edition category. Verify the assertions cover the new fields and the caps.

## 2. Matching context service

- [x] 2.1 Register and export `UnmappedMatchingService` in `ExternalGameModule`, importing `SearchModule`. Verify the application module graph still boots with `bun run build`.
- [x] 2.2 Implement title normalization, match classification and candidate ordering as pure helpers with unit tests (case, accents, punctuation, edition suffixes, duplicate candidates). Verify `bun test src/game/external-game/unmapped-matching.spec.ts` passes.
- [x] 2.3 Implement title candidates via `SearchService.searchGames` (limit 10) and alternative-name classification for the returned ids. Verify unit tests cover the `title` and `alternative_title` reasons.
- [x] 2.4 Implement the owner-overlap query for a page of entries (2–200 owners, grouped by entry and game, at least 2 owners, count distinct users) with a cap of five candidates per entry and annotation of each candidate's external mappings. Verify the integration test shows the owner counts and mapping annotations from seeded users and libraries.
- [x] 2.5 Implement sibling and dismissed evidence with normalized-name comparison over `unmapped_external_game`, excluding the entry itself and splitting by active state. Verify the integration test covers a cross-category sibling and a dismissed match, and that a nameless entry returns empty lists without an error.
- [x] 2.6 Catch search failures around the title step, log them and return the entries with owner-overlap and sibling evidence. Verify an integration test that stubs a failing `SearchService` still resolves the list.

## 3. MCP list wiring

- [x] 3.1 Add `include_candidates` (default false) to `list_unmapped_games` and include `suggested_games`, `sibling_entries` and `dismissed_entries` only when it is true. Verify `core.tools.spec.ts` asserts the default payload is unchanged and the opt-in payload contains the new fields.
- [x] 3.2 Update `mcp.controller.spec.ts` for the new `CoreTools` dependency and verify `bun test src/mcp` passes.

## 4. Guidance

- [x] 4.1 Update `MAPPING_NOTE` and the `list_unmapped_games`, `map_external_game` and `dismiss_unmapped_game` descriptions with the matching checks, keeping the provider-names-are-data note. Verify the descriptions are asserted in `core.tools.spec.ts`.
- [x] 4.2 Add a "Matching workflow" section to `docs/mcp.md` and update the two tool-catalog descriptions. Verify the documented tool names and fields match the implemented schema.

## 5. Verification

- [ ] 5.1 Run `bun run lint`, `bun run test:typecheck` and `bun test src --path-ignore-patterns '**/*.integration.spec.ts' --isolate`. Verify all three succeed.
- [x] 5.2 Run the external-game integration suite (`bun run test:integration src/game/external-game`) and verify the new and existing cases pass.

## Workflow follow-up

- Archive the change after review.
- Sync the deltas into the main specs before archiving.
