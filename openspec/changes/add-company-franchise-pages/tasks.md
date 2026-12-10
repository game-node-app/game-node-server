# Tasks

## 1. Shared eligibility and game pages

- [x] 1.1 Create `src/game/game-repository/catalog-pages/` with `GameCatalogPagesService`, the eligibility constants and SQL fragment (design D3), and the two-step paged game lookup (design D4) for a company (by role) and for a franchise, returning `TPaginationData<Game>` with lean fields and cover in page order. Register the service in `GameRepositoryModule`. Verify with a `catalog-pages.service.integration.spec.ts` that seeds games, involved companies and franchises: ineligible categories and mature-themed games are absent from pages and totals; a game with both roles appears and counts once; the role filter works; ordering follows rating count, then release date with nulls last, then ID; and the last page reports the correct total.
- [x] 1.2 Add the fail-open cache (design D6) around both game pages; verify with a unit test that a cache read or write error still returns the database result.

## 2. Company and franchise details

- [x] 2.1 Implement company details (design D5): company, logo, parent with logo, up to 50 subsidiaries in name order, developed/published counts and up to 12 derived franchises with `gameCount >= 2`, with response DTOs carrying Swagger metadata. Return 404 for a missing company and do not cache it. Verify in the integration spec: two-way parent/subsidiary links, null optional fields, a one-game franchise left out, the 12-franchise cap and ordering, zero counts for a company with only ineligible games, and counts that match the role-filtered page totals from 1.1.
- [x] 2.2 Implement franchise details (ID, name, slug, URL, eligible game count) with 404 for a missing franchise; verify in the integration spec that a franchise with DLCs counts only its eligible games and that the count equals the franchise games total.

## 3. HTTP surface

- [x] 3.1 Add `GameCatalogPagesController` with the four `GET` routes (design D1), a positive-integer `:id` check, a query DTO picking `offset`/`limit` from `BaseFindDto` plus an optional `role` enum (`developer`, `publisher`, `any`), and the standard `{ data, pagination }` response built from the validated bounds, with `ApiOkResponse` types on the game lists. Verify with a controller spec covering a malformed ID (400, service not called), an unknown role (400), a 20,000 offset (400), a limit of 500 clamped to 100, a missing entity (404) and the paginated response shape.
- [x] 3.2 Start the server once outside production to regenerate `server_swagger.json` and confirm that the four routes and their DTOs appear in it with no unrelated diff.

## 4. Integration and handoff

- [x] 4.1 Run `pnpm test:typecheck`, `pnpm build`, the new unit specs and `pnpm test:integration` for the new spec; verify all pass.
- [ ] 4.2 Against production, run read-only (`SET SESSION TRANSACTION READ ONLY`) `EXPLAIN` and timing checks of the final page, count and franchise queries for Nintendo (70), Electronic Arts and FromSoftware (1012). Verify each runs under 100 ms on existing indexes, and record the numbers in this change's `design.md` Context.
- [x] 4.3 Write `handoff-clients.md` in this change with the routes, DTO examples taken from real responses, the ID-plus-slug URL suggestion, the country-code field and its mapping, the eligibility rule, and a noindex/sitemap suggestion based on `developedCount + publishedCount`. Verify that the examples match the generated Swagger types.

## Workflow follow-up

- Implement the client pages and game-page links in `game-node-clients` from `handoff-clients.md`.
- Archive the change after deploy and client adoption.
