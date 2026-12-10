# Design

## Context

See `proposal.md` for motivation and `specs/catalog-entity-pages/spec.md` for behavior.

Observed in the repository and in production (read-only, 2026-12-09):

- `GameCompany` (68.7k rows) stores IGDB `name`, `slug`, `description` (26% filled), `country` (ISO 3166-1 numeric, 31%), `startDate`/`startDateCategory`, `url`, `logoId` → `GameCompanyLogo` (28%) and `parentId` (505 rows set). Indexes: PK and `parentId`/`logoId` FKs. No index on `slug`.
- `GameInvolvedCompany` (304k) has one row per game and company with `developer`/`publisher`/`porting`/`supporting` flags and an indexed `companyId`. It reaches `game` through `game_involved_companies_game_involved_company (gameId, gameInvolvedCompanyId)`, where both columns are indexed. Each involved-company row maps to exactly one game.
- `GameFranchise` (2.6k) maps to games through `game_franchises_game_franchise (gameId, gameFranchiseId)`, with both columns indexed. `game` has `IDX_game_id_category_release (id, category, firstReleaseDate)`.
- `GameRepositoryService` already has the patterns this change needs: `findRelatedGames` (raw indexed ID query, then a lean `RELATED_GAME_FIELDS` + `COLLECTION_COVER_FIELDS` game lookup, fail-open cache) and `findGamesByCollectionType` (mature-theme `NOT EXISTS` with `MATURE_THEME_ID`, ID page plus count, then a lean fetch that keeps the page order).
- Prototype queries on production: Nintendo (company 70, 1,897 eligible games for either role) top-10 page and count took 10–30 ms; EA and FromSoftware franchise aggregations took ≤ 30 ms. A company with 1,807 games has 0 rated games.
- Re-measured 2026-12-09 on the **local copy of the production catalog**, not production (this checkout has no production credentials): MySQL 8.4.13 in the local Docker stack at 127.0.0.1:3306, database `gamenode`, 393,249 games, 68,701 companies, 2,615 franchises; `SET SESSION TRANSACTION READ ONLY`, `EXPLAIN` plus 5 warm runs of the exact service SQL. Eligible totals: Nintendo 1,897 (dev 324), Electronic Arts (company 1) 1,036 (dev 114), FromSoftware 138 (dev 127), Dark Souls 14. Server-side times (min–max of the 5 warm runs): Nintendo page 15.6–18.8 ms, count 14.9–16.0 ms, company franchise aggregation 18.5–20.5 ms, developer page 6.7–7.5 ms; EA page 9.8–10.5 ms, count 9.5–12.2 ms, franchises 11.1–12.1 ms; FromSoftware page 1.8–2.1 ms, count 1.7–2.0 ms, franchises 2.0–2.4 ms; Dark Souls page 0.6–0.8 ms, count 0.6–0.7 ms; company row 0.28–0.31 ms, subsidiaries 0.26–6.1 ms. Every plan uses the existing `game_involved_company.companyId`, `game_involved_companies_game_involved_company.gameInvolvedCompanyId` and `game_franchises_game_franchise.gameFranchiseId` indexes, primary-key lookups on `game` and `game_themes_game_theme`, and one temporary table + filesort for the ordering. A first-ever EA page run took 590 ms on a cold buffer pool; the next run was 92 ms and the rest ~10 ms. All warm runs are under 100 ms.
- HTTP p95 on the same copy (real endpoints, 300 cache-miss samples and 200 cache-hit samples per endpoint, plus 10 concurrent clients): worst cache-miss p95 **23.2 ms** (Nintendo details), worst cache-hit p95 **12.4 ms** under 10 concurrent clients; all nine endpoint variants stay below 100 ms. A first request after a MySQL restart (cold buffer pool and pool reconnect) took 0.23–1.34 s and is reported separately, outside p95. Method and raw numbers: `benchmark-p95.md` / `benchmark-p95.json`.
- Standard pagination: `BaseFindDto` `offset`/`limit` (`MAX_OFFSET`, `ClampLimit(MAX_PAGE_LIMIT)`) with `TPaginationData`; the catalog lists build the `{ data, pagination }` response from the validated bounds.

## Goals / Non-Goals

**Goals:** two small read paths, for companies and franchises, built from existing tables, indexes and service patterns, with one shared eligibility rule and one shared ordering.

**Non-Goals:** new tables, migrations or sync fields; slug routing; search; personalized covers (related-game and collection lists do not personalize either); a sitemap listing endpoint.

## Decisions

### D1. One controller and one service in `game-repository`

Add `GameCatalogPagesController` and `GameCatalogPagesService` under `src/game/game-repository/catalog-pages/` (with `dto/`), registered in `GameRepositoryModule`, which already has every needed repository. Routes (the controller is unversioned like `game/repository`):

```
GET game/companies/:id                 -> CompanyDetailsResponseDto
GET game/companies/:id/games?role=&offset=&limit=   (standard { data, pagination })
GET game/franchises/:id                -> FranchiseDetailsResponseDto
GET game/franchises/:id/games?offset=&limit=        (standard { data, pagination })
```

Pagination is built from the validated `offset`/`limit` (default 20, cap 100), as
`supporters.controller.ts` does. `PaginationInterceptor` is not used here because its
raw-query fallback reports the wrong `totalPages`/`hasNextPage` for the default 20 and
for a clamped above-cap limit.

Alternative: add the methods to `GameRepositoryController`/`GameRepositoryService`. Rejected: that service already holds unrelated game read paths, and the `game/repository/:id` POST route shape does not fit entity-first URLs.

### D2. Numeric IGDB IDs, not slugs

IDs match `/game/:id` on the clients, need no index and cannot collide. Slugs are returned so clients can build readable URLs (`/company/1012/fromsoftware`). The `:id` param goes through `ParseIntPipe` plus a positive check, so invalid input fails before any query.

Alternative: slug lookup. Rejected for now: slugs are unique today only because of the data (no unique constraint), and lookup would need a new index and migration.

### D3. One eligibility fragment and one ordering, shared by every read

The service holds `ELIGIBLE_CATEGORIES = [Main, StandaloneExpansion, Remake, Remaster, ExpandedGame]` and a SQL fragment `game.category IN (...) AND NOT EXISTS (mature theme)`, reusing `MATURE_THEME_ID`. Ordering is `COALESCE(game.totalRatingCount, game.aggregatedRatingCount, 0) DESC, game.firstReleaseDate IS NULL, game.firstReleaseDate DESC, game.id DESC`. Counts, franchise aggregation and both game lists use the same fragment, so totals always match the lists.

The rating-count signal matches the popularity rankings' recognition rule. Engagement-based popularity was not used: rankings are prepared per period and do not cover every game in a company's catalog.

### D4. Two-step game pages

Following `findGamesByCollectionType`:
1. Use a raw query for the page of distinct game IDs, starting from `game_involved_company WHERE companyId = ?` (plus a role predicate) or from `game_franchises_game_franchise WHERE gameFranchiseId = ?`, joined to `game` and filtered by the D3 fragment. Use `SELECT DISTINCT` or `GROUP BY game.id` with the D3 order, then `LIMIT/OFFSET`. A paired `COUNT(DISTINCT game.id)` returns the total.
2. Run one lean lookup of `RELATED_GAME_FIELDS` + `COLLECTION_COVER_FIELDS` for those IDs and restore the page order.

Role predicates: `developer` → `ic.developer = 1`; `publisher` → `ic.publisher = 1`; default → `(ic.developer = 1 OR ic.publisher = 1)`. Porting and supporting rows are left out of every role, as on the game page today.

Lift `RELATED_GAME_FIELDS` and `COLLECTION_COVER_FIELDS` to an exported constant only if a direct import is not possible. Do not copy them.

### D5. Company details in parallel indexed queries

Run these in `Promise.all`:
- the company with `logo` and `parent` (+ parent logo);
- subsidiaries: `WHERE parentId = ?`, name order, `LIMIT 50`, with logo;
- role counts: one query over the company's eligible games, `COUNT(DISTINCT CASE WHEN ic.developer THEN game.id END)` and the same for publisher;
- franchises: join the company's eligible dev/pub games to `game_franchises_game_franchise` and `game_franchise`, `COUNT(DISTINCT game.id) AS gameCount ... HAVING gameCount >= 2 ORDER BY gameCount DESC, name ASC LIMIT 12`.

If the company row is missing, return 404 without waiting on the rest. The DTO exposes stored fields as they are: `country` stays the IGDB numeric code, and clients map it to a name.

### D6. Fail-open cache

Use the injected `Cache` as `findRelatedGames` does. The keys are `catalog-pages:v1:company:<id>`, `catalog-pages:v1:company-games:<id>:<role>:<offset>:<limit>`, `catalog-pages:v1:franchise:<id>` and `catalog-pages:v1:franchise-games:<id>:<offset>:<limit>`, each with a 1-hour TTL. Catalog rows change only through the IGDB sync, so an hour of staleness is acceptable. Cache read and write errors are logged and treated as a miss. A 404 result is not cached.

## Risks / Trade-offs

- [Very large catalogs (Nintendo ~1.9k eligible games) do a filesort per page] → Measured at 10–30 ms on prod, and the cache absorbs repeats. If it degrades, precompute per-company counts instead of adding indexes speculatively.
- [Rating count favors older, well-known games; new releases sink] → Acceptable for a "best known first" catalog. A `sort=release` option can come later without changing the eligibility rule.
- [Regional offshoots (for example "Nintendo of America") appear as separate companies] → They show under the parent's subsidiaries when IGDB sets `parent`. Merging is out of scope.
- [IGDB descriptions are English only] → They are shown as stored. Translation is a possible follow-up through the existing content-translation pipeline.
- [Thin pages: 60% of companies have one game] → Counts are returned so clients can noindex pages under a threshold. The policy lives in the client handoff.

## Migration Plan

Additive routes only: no migration, environment variable or backfill. Deploy, regenerate `server_swagger.json` and hand off to clients. Roll back by reverting the commit. No data is written.
