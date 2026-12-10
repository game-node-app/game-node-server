# Proposal

## Why

A game page names its developers, publishers and franchise, but none of them leads anywhere: there is no way to see what else a studio made or what belongs to a franchise. The IGDB sync already stores everything needed (68.7k companies with logo, description, country and parent; 304k company-to-game roles; 2.6k franchises with 36k game links). On production, the queries for this data run in 10–30 ms on existing indexes, so company and franchise pages need a read API but no new data source, sync or table.

## What Changes

- Add public, unauthenticated read endpoints for companies, addressed by IGDB company ID:
  - company details: name, slug, description, country, founding date, IGDB URL, logo, parent company, subsidiaries, the counts of games it developed and published, and its main franchises derived from those games;
  - the company's games, paginated and filterable by role (developer, publisher, or either).
- Add matching endpoints for franchises, addressed by IGDB franchise ID: franchise details with a game count, and its games, paginated.
- Every listed or counted game is a full release (main game, standalone expansion, remake, remaster or expanded game) and not a mature-themed game, the same exclusion the release collections apply. Games are ordered by IGDB rating count, then newest release. This puts well-known titles first and sinks shovelware catalogs with no ratings, for example a company that has 1,807 games and none rated.
- Derived franchises leave out one-off licensed appearances: a franchise is listed only when at least two of the company's eligible games belong to it.
- Regenerate `server_swagger.json` and hand off the client contract. Out of scope: client pages, links on the game page, sitemap and noindex handling (all in `game-node-clients`), people and credits (a separate change after a source is chosen), slug-based lookup, company search, MCP tools, translated company descriptions, personalized covers in these lists, and new sync fields such as company websites or status.

## Capabilities

### New Capabilities

- `catalog-entity-pages`: public read access to catalog entities other than games (companies and franchises), with their eligible games and the relations between them.

### Modified Capabilities

None. The IGDB sync and the game read API keep their behavior.

## Impact

- New controller and service under `src/game/game-repository/` (registered in `GameRepositoryModule`, which already exposes the `GameCompany`, `GameCompanyLogo`, `GameInvolvedCompany` and `GameFranchise` repositories), new response DTOs and focused tests.
- Additive API: four `GET` routes; `server_swagger.json` regenerated. No migration, environment variable or dependency.
- Read load: one indexed query per page plus a lean game and cover lookup, cached briefly with the cache manager in the same fail-open way as related games.
