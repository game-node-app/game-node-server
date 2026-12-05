# Design

## Context

See proposal.md for motivation and specs/ for the contract. Current state that shapes the approach:

- `CollectionsEntriesService` has three near-identical listing paths (`findAllByUserIdWithPermissions`,
  `findFavoritesByUserId`, `findAllByCollectionIdWithPermissions`) built on TypeORM `findAndCount`
  with relations `game`, `ownedPlatforms`, `collectionsMap.collection`. Find options cannot order by
  a joined aggregate or an expression, and `game: true` loads `summary`/`storyline` (longtext) for
  every row although clients fetch games separately through `useGames`.
- `hasCustomCover` loads every chosen game id of the owner into an `IN (...)` list.
- Libraries reach a few thousand entries, with a playtime row per game for heavy users. Existing indexes already cover every lookup
  the new filters need: `collection_entry (libraryUserId, visibility)` and `(libraryUserId, gameId)`,
  PKs `(collectionEntryId, gamePlatformId)`, `(gameId, gameGenreId)`, `(userId, gameId)` on
  `user_game_cover`, unique `review.collectionEntryId`, `user_playtime (profileUserId, gameId, …)`,
  and both columns of `collection_entry_collections_collection`.
- API sessions already abort SELECTs after 5 s (`limit-select-time.ts`).
- A library owner's `libraryUserId` equals their `profileUserId`, so reviews and playtime join on it.

## Goals / Non-Goals

**Goals:**
- Every listing, summary and bulk selection is one indexed range over a single library plus
  index lookups, with work bounded by the library's size and nothing proportional to the catalog.
- One filter implementation shared by listings, summary and bulk selection, so counts always agree
  with lists and selections.

**Non-Goals:**
- Denormalizing rating or playtime onto `collection_entry` (see Decision 3).
- Response caching. Queries are per-library index ranges; caching would need invalidation on every
  entry, review and playtime write.
- A grouped-listing endpoint. Clients list each visible group with the group value as a filter and
  `limit` ≈ 12, lazily for long group lists (genre, year), using summary counts for headers.

## Decisions

### 1. One filter builder replaces three listing paths

A private builder takes a scope (owner library, owner favorites, or one collection), the resolved
`LibraryAccess`, the viewer id and the filter DTO, and returns a `SelectQueryBuilder` over
`collection_entry ce INNER JOIN game g ON g.id = ce.gameId` with only the WHERE clause:

- Always ANDed: `ce.libraryUserId = :owner`, `ce.visibility IN (:levels ∩ requested)`, scope
  (`isFavorite`, or `EXISTS` on the collection map), search (existing `searchName` EXISTS), the
  default category set when `gameFilters` is omitted.
- Filter groups, each one predicate, joined with AND (`match=all`) or OR inside `Brackets`
  (`match=any`): statuses `IN`; platforms, genres, collections, custom cover, in common, outside any
  collection as `EXISTS`/`NOT EXISTS` on the PK or indexed join table; review written and rating on
  `review`; playtime on the per-owner aggregate; release year on `g.firstReleaseDate`; added date on
  `ce.createdAt`; explicit `gameFilters` on `g.category`/`g.status`.

`EXISTS` instead of joins keeps one row per entry, so no `DISTINCT` or `GROUP BY` is needed and
`COUNT(*)` is exact. For visitors, collection predicates add `collection.isPublic = 1` (spec: Filters
never widen visibility). `inCommon` is `EXISTS (SELECT 1 FROM collection_entry v WHERE
v.libraryUserId = :viewer AND v.gameId = ce.gameId)`, served by `(libraryUserId, gameId)`; with no
viewer it short-circuits to an empty result like a blank-normalized search does today.

The three public service methods keep their signatures and `[entries, total]` return, so the MCP
library tools and controllers keep working.

Alternative: keep `findAndCount` and add `Raw` operators per filter. Rejected: no ordering by
aggregates, OR across groups is awkward in find options, and the duplication stays.

### 2. Two-phase listing: id page, then hydration

1. Id page: the builder plus only the joins the sort needs, `SELECT ce.id, COUNT(*) OVER () AS
   total ORDER BY <key>, ce.id LIMIT/OFFSET`, so the filtered set is evaluated once for both the
   page and `total` (a separate `COUNT(*)` re-ran the whole filter and was close to half of the
   listing's time on a large library). Only when the page is empty (offset past the end) does a `COUNT(*)` on the
   builder without sort joins supply `total`.
2. Hydration for ≤ 100 ids: `find({ where: { id: In(ids) }, relations })` with `game` restricted to
   its non-text columns (drops `summary`, `storyline`, `url`, `checksum`), reordered in memory by the
   id page. Two batched queries over the same ids attach `rating` (review by `collectionEntryId`)
   and `playtimeSeconds` (`SUM` over `user_playtime` by owner and page game ids).

Sort expressions, NULLs last via `(<expr> IS NULL)` first: added `ce.createdAt`; release
`g.firstReleaseDate`; title `g.name`; rating `r.rating`; playtime `COALESCE(pt.seconds, 0)`; last
activity `GREATEST(ce.createdAt, COALESCE(ce.plannedAt, ce.createdAt), …startedAt, finishedAt,
droppedAt, COALESCE(pt.lastPlayed, ce.createdAt))`; custom order `map.order` (collection scope
only, 400 elsewhere). `orderBy` keeps its object shape (`orderBy[playtime]=DESC`); more than one key
returns 400.

The list item type becomes `CollectionEntryListItemDto extends CollectionEntry` with `rating` and
`playtimeSeconds`, used by `CollectionEntriesPaginatedResponseDto`.

Alternative: one query with all relations and computed columns. Rejected: relation joins multiply
rows (platforms × collections), which breaks LIMIT and forces TypeORM's own distinct pass.

### 3. Playtime and rating are computed on read

Playtime joins `(SELECT gameId, SUM(totalPlaytimeSeconds) seconds, MAX(lastPlayedDate) lastPlayed
FROM user_playtime WHERE profileUserId = :owner GROUP BY gameId) pt`, only when a playtime filter,
playtime sort or last-activity sort is present. It reads one owner's index range (2,370 rows at
most today). Rating is `LEFT JOIN review r ON r.collectionEntryId = ce.id` (unique index).

Alternative: `rating` and `playtimeSeconds` columns on `collection_entry` with an index per sort.
Rejected for now: write hooks in every playtime sync source and in the review service, a backfill,
and drift risk, for a gain that only shows at libraries far larger than today's. The code carries
`shortcut: aggregates playtime per request, denormalize onto collection_entry when a library passes
20k entries or listing p95 exceeds 150 ms`.

### 4. Summary endpoint

`GET /v1/collections-entries/library/:userId/summary?facets=statuses,platforms,…&<listing filters>`
returns `{ total, …requested facets }`. Facet keys are an enum; unknown keys return 400.

- One statement on one pinned connection: `WITH filtered AS (<filter builder SQL>)`, then one
  `UNION ALL` branch per requested facet, with
  `SELECT /*+ SET_VAR(optimizer_switch='derived_merge=off') */` on the always-present `total`
  branch. The switch stops MySQL merging the CTE into every branch; without it a large library
  took over a second because the filter and playtime aggregate re-ran per facet. The hint is MySQL-specific, like the rest of the stack.
- Sparse facets are driven from the owner's rows, which are smaller than the filtered set, then
  `STRAIGHT_JOIN` the materialization. A playtime filter still joins the per-owner aggregate
  through the filter builder; `totalPlaytime` does not need it in the CTE, because a library has
  at most one entry per game. On a large library this cut the full summary by about a quarter,
  with identical facet values.
- Scalar branches: total, favorites, custom cover (`user_game_cover` by owner, joined to the
  materialized game id), review written (`review` by owner, joined to the materialized entry id;
  unrated is `total - review written`), outside any collection (a derived `DISTINCT
  collectionEntryId` bounded to the owner's collections — `collection` filtered by
  `libraryUserId`, `STRAIGHT_JOIN` the map on `collectionId`, public collections only for a
  visitor — joined to the materialized entries), in common (owner is `total` because every entry
  matches itself, visitors join the viewer's distinct game ids) and total playtime (`SUM` of the
  owner's `user_playtime` rows joined to the materialized game id).
- Grouped branches: one `GROUP BY` per facet: status, visibility (owner only), categories,
  release years and finish years read the materialized columns; platforms and genres
  `STRAIGHT_JOIN` their join table from the materialized entries (`STRAIGHT_JOIN` keeps the small
  materialized set first, so the join uses the table's primary/foreign-key index).
- Collections facet: start from the owner's (or, for a visitor, public) `collection` rows,
  `STRAIGHT_JOIN` their map rows and the materialized entries, then keep up to four game ids per
  collection with `ROW_NUMBER() OVER (PARTITION BY map.collectionId ORDER BY map.order)` (MySQL
  8.4). Branch rows are `(facet, value, count, gameIds)` and are sorted in application memory:
  only aggregate rows ever leave MySQL, never the entry list.
- One query per summary, not fanned out, so a burst of popover requests cannot drain the pool.
  Every branch reads the same bounded materialization; the whole statement stays inside the
  latency budget at 5,000 entries, filtered or not.
- The `derived_merge=off` hint also applies to the statement's other derived tables (membership,
  viewer games, collections window); each was already non-mergeable (DISTINCT/GROUP BY/window),
  so their plans are unchanged. `shortcut:` revisit if MySQL changes
  optimizer hints or if the facet list outgrows the single statement (next lever: denormalizing
  playtime/rating per Decision 3).

The facets apply the same filters as the listing (no per-facet exclusion), which is what makes
`total` equal `pagination.totalItems`. Library-wide counts for the sidebar are the summary without
filters.

### 5. Bulk actions

`POST /v1/collections-entries/bulk` with `{ entryIds?: string[] (≤1000) | filters?: <listing
filters>, action: { type: "status" | "collections" | "favorite" | "visibility" | "remove", … } }`,
returning `{ changed }`. One `@Transactional()` method:

1. Lock the owner's `library` row (`pessimistic_write`), as `createOrUpdate` does, to serialize
   with imports.
2. Resolve the selection to `id, gameId, status, visibility` of the owner's own entries: by ids
   (`libraryUserId = :me AND id IN (…)`), or by the filter builder with owner access and
   `LIMIT 5001` to reject oversize selections.
3. Apply in chunks of 500 ids:
   - status: compute dates once with `inferStatusAndAssociatedDates(userId, [], status)`, `UPDATE`
     only entries whose status differs, `appendStatusHistory(rows, "manual")`.
   - collections: validate ownership with `findAllByIds`, delete removed memberships, insert missing
     maps after each collection's `MAX(order)` (same code shape as `createMissingForBatch`). Status
     is never inferred from a collection's default.
   - favorite / visibility: one `UPDATE … WHERE id IN (…)`; for visibility rank increases, call
     `invalidateLibraryContent` per affected entry.
   - remove: lock review and activity ids of the chunk (`FOR UPDATE`), run `invalidateContent` and
     `deactivateStatisticsContent` per source as `delete` does, then `DELETE` the chunk.
4. After commit: one achievement tracking job per metric and one guild evaluation. No activities,
   no XP (user decision: behave like the importer).

The single-entry `delete` switches its ownership check from `collectionsMap.collection.libraryUserId`
(which 404s for entries outside every collection) to `libraryUserId`, and reuses the removal step.

### 6. Collection full reorder

`PUT /v1/collections-entries/ordering/:collectionId` with `{ entryIds }` (≤ 5,000). In a
transaction: check ownership, read the collection's map rows `FOR UPDATE`, compare id sets (409 on
mismatch or duplicates), then `UPDATE … SET order = CASE collectionEntryId WHEN … END` in chunks of
500 with `order = (i + 1) * DEFAULT_ORDERING_GAP`. The existing single-move `PATCH` stays.

### 7. Saved views

Table `library_view`: `id` uuid, `libraryUserId` varchar(36) FK → `library` ON DELETE CASCADE,
`name` varchar(80), `query` varchar(2048), `showInSidebar` bool, `isDefault` bool, `position` int,
timestamps, index `(libraryUserId, position)`. Routes under `/v1/libraries/views` (`GET`, `POST`,
`PATCH :id`, `DELETE :id`, `PUT order`), all behind `AuthGuard`, always scoped by the session user.
Create counts under the library row lock (same pattern as the free collection limit). Setting
`isDefault` clears the previous default in the same transaction.

`query` is opaque: the client owns the URL schema and must tolerate obsolete parameters. Alternative:
a structured, validated filter object. Rejected: duplicates client validation and needs a migration
whenever the page's URL state changes, for no server benefit.

### 8. Indexes

One new index, `IDX_collection_entry_library_created (libraryUserId, createdAt)`, for the default
"recently added" sort, the hottest listing: it lets the owner's unfiltered first page read in index
order and stop at LIMIT. Every other predicate uses the existing indexes listed in Context. EXPLAIN
checks in tasks gate any further index.

## Risks / Trade-offs

- [OR mode and computed sorts read the whole filtered library and filesort] → bounded by library
  size; budget tested at 5,000 entries; Decision 3's shortcut names the upgrade trigger.
- [Removing `summary`/`storyline`/`url`/`checksum` from embedded games breaks a reader] → no client
  in `game-node-clients` or server code reads them (checked 2026-12-04); handoff lists the change.
- [`orderBy` with several keys now returns 400] → verify the clients send one key before merging;
  current hooks pass a single key.
- [Bulk removal and visibility loops invalidate per entry, holding the library lock] → selection is
  capped; measure 1,000-entry removal in tests and batch the invalidation API if it misses 2 s.
- [Summary issues up to nine queries per call] → only requested facets run; clients debounce the
  popover; each query is an owner index range.
- [Opaque saved-view queries go stale when the page URL changes] → client ignores unknown params.

## Migration Plan

1. Migration: create `library_view`; `ALTER TABLE collection_entry ADD INDEX … ALGORITHM=INPLACE,
   LOCK=NONE` (online). Down migration drops both.
2. Deploy the server; all listing changes are additive except the trimmed embedded `game`.
3. Regenerate the client wrapper in `game-node-clients` and remove the UI flags group by group.
Rollback: redeploy the previous image; the new table and index are harmless to old code.
