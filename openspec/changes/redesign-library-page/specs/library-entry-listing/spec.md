# Spec Delta

## Purpose

Lets a viewer filter, sort and count the entries of a library, its favorites or one collection on
the server, within library visibility, so clients never filter or count over a loaded page.

## ADDED Requirements

### Requirement: Shared filters on entry listings
The library, favorites and collection entry listings SHALL accept the same optional filters: statuses, owned platform ids, genre ids, collection ids, outside any collection, favorites only, custom cover, review written, minimum rating, include unrated, playtime range in seconds, release-year range, finish-year range, added-date range, visibility levels and in common with the viewer. Omitted filters SHALL not narrow the listing.

#### Scenario: Several statuses
- **WHEN** the owner lists their library with statuses `playing` and `finished`
- **THEN** only entries with one of those statuses are returned and `pagination.totalItems` counts only them

#### Scenario: Single status keeps working
- **WHEN** a caller sends `status=playing` as today
- **THEN** the response equals the same request with statuses `[playing]`

#### Scenario: Finish-year group
- **WHEN** the owner lists their library with finish years from 2025 to 2025
- **THEN** only entries finished in 2025 are returned, entries without a finish date are excluded, and `pagination.totalItems` equals the 2025 row of the summary's finish-year facet for the same other filters

#### Scenario: No filters
- **WHEN** a caller sends none of the new parameters
- **THEN** the response contains the same entries in the same order as before this change

### Requirement: Values within a filter group match any
Within one filter group, an entry SHALL match when it matches any of the given values. Platforms match the platforms the owner marked as owned, genres match the game's genres and collections match the entry's collections.

#### Scenario: Two platforms
- **WHEN** a caller filters platforms PC and PlayStation 5
- **THEN** entries owned on PC, on PlayStation 5 or on both are returned once each

#### Scenario: Outside any collection combined with a collection
- **WHEN** a caller filters collection "Backlog curto" and outside any collection
- **THEN** entries in "Backlog curto" and entries in no collection are returned

### Requirement: Match mode across filter groups
The listing SHALL accept `match` with `all` (default) or `any`. With `all` an entry SHALL match every given filter group; with `any` it SHALL match at least one. Search, the listing scope (library, favorites or collection), visibility and the default content types applied when `gameFilters` is omitted SHALL always apply.

#### Scenario: Any filter
- **WHEN** a caller filters platform Switch and minimum rating 5 with `match=any`
- **THEN** entries owned on Switch and entries rated 5 are returned, and no entry outside the library

#### Scenario: Search stays required in any mode
- **WHEN** a caller searches `halo` with platform PC and `match=any`
- **THEN** only entries whose game matches `halo` are returned

#### Scenario: Unknown match value
- **WHEN** a caller sends `match=some`
- **THEN** the API returns 400 before querying entries

### Requirement: Rating filter
A minimum rating SHALL keep entries whose owner review rating is at least that value. With `includeUnrated` the listing SHALL also keep entries without a review. `includeUnrated` alone SHALL keep only entries without a review.

#### Scenario: Four or more, including unrated
- **WHEN** a caller filters minimum rating 4 with `includeUnrated=true`
- **THEN** entries rated 4, 4.5 or 5 and entries with no review are returned

### Requirement: Playtime filter uses synced playtime
Playtime filters and sorts SHALL use the sum of the owner's synced playtime for the entry's game across every source and platform. An entry with no synced playtime SHALL count as zero seconds.

#### Scenario: Playtime range
- **WHEN** an entry's game has 3 hours synced from Steam and 4 hours from PSN and a caller filters 5 to 20 hours
- **THEN** the entry is returned

#### Scenario: No synced playtime
- **WHEN** a caller filters less than 5 hours
- **THEN** entries without any synced playtime are returned

### Requirement: In common with the viewer
The `inCommon` filter SHALL keep entries whose game is also in the signed-in viewer's own library. For an anonymous viewer it SHALL match nothing. The viewer's own entry visibility SHALL not matter.

#### Scenario: Visitor compares libraries
- **WHEN** a signed-in viewer lists another user's library with `inCommon=true`
- **THEN** only visible entries of that library whose game the viewer also has are returned

#### Scenario: Anonymous viewer
- **WHEN** an anonymous viewer sends `inCommon=true`
- **THEN** the response is an empty page with `pagination.totalItems` 0

### Requirement: Filters never widen visibility
Filters SHALL only narrow the entries the viewer may already see. Visibility levels outside the viewer's allowed levels SHALL match nothing, and for a viewer who is not the owner, collection ids of non-public collections SHALL match nothing and "outside any collection" SHALL ignore non-public collections.

#### Scenario: Visitor filters private entries
- **WHEN** a visitor filters visibility `private` on another user's library
- **THEN** the response is an empty page

#### Scenario: Visitor probes a private collection
- **WHEN** a visitor filters by the id of another user's private collection
- **THEN** no entry is returned, as if the collection were empty

### Requirement: Sort keys
The listings SHALL sort by one of: added date, last activity, release date, title, the owner's rating, playtime, and custom order (collection listing only), ascending or descending. Missing ratings and release dates SHALL sort last in both directions.

#### Scenario: Sort by rating
- **WHEN** a caller sorts a library by rating descending
- **THEN** rated entries come first from highest to lowest and unrated entries come after them

#### Scenario: Custom order outside a collection
- **WHEN** a caller sorts a library listing by custom order
- **THEN** the API returns 400

### Requirement: Last activity
An entry's last activity SHALL be the latest of when it was added, its planned, started, finished and dropped dates, and the last play date synced for its game.

#### Scenario: Recently played
- **WHEN** an entry was added a year ago and Steam synced a play yesterday
- **THEN** sorting by last activity descending places it before an entry added last week with no plays

### Requirement: Stable pagination
Every sort SHALL break ties on a stable unique key, so consecutive pages of an unchanged listing SHALL neither repeat nor skip entries.

#### Scenario: Equal sort values
- **WHEN** 30 entries have no rating and a caller pages through them sorted by rating with limit 20
- **THEN** the two pages together contain the 30 entries exactly once

### Requirement: Listed entry fields
Each listed entry SHALL include its owner's review `rating` (or null) and its synced `playtimeSeconds`. The embedded `game` SHALL omit `summary`, `storyline`, `url` and `checksum`; other existing entry fields SHALL stay unchanged.

#### Scenario: Grid data in one request
- **WHEN** a caller lists a library
- **THEN** each entry carries `rating` and `playtimeSeconds` without a separate playtime or review request

### Requirement: Filter input bounds
Each list filter SHALL accept at most 50 values, ranges SHALL require from ≤ to, ratings SHALL be between 0 and 5, and invalid values SHALL return 400 before any entry query.

#### Scenario: Inverted range
- **WHEN** a caller sends release years from 2026 to 2010
- **THEN** the API returns 400

### Requirement: Library summary
A library summary endpoint SHALL return `total` and the counts of the facets the caller asks for, over the entries the same listing parameters would return. Facets: statuses, favorites, platforms, genres, categories, collections, outside any collection, visibility, release years, finish years, custom cover, review written, unrated, in common, total playtime.

#### Scenario: Totals agree with the listing
- **WHEN** a caller requests the summary and the listing with the same filters
- **THEN** the summary `total` equals the listing's `pagination.totalItems`

#### Scenario: Only requested facets
- **WHEN** a caller asks for facets `statuses` and `collections`
- **THEN** the response contains `total`, status counts and collection counts, and no other facet

#### Scenario: Live filter preview
- **WHEN** the filter popover sends platform PC and minimum rating 4 asking for no facets
- **THEN** the response contains only `total`, the number shown as "41 de 248 jogos correspondem"

### Requirement: Collection facet previews
The collections facet SHALL return, for each collection with matching entries, its id, count and up to four game ids from those entries in the collection's custom order, for cover mosaics.

#### Scenario: Mosaic
- **WHEN** a collection has 42 visible entries
- **THEN** its facet row has count 42 and the first four game ids by custom order

### Requirement: Summary access
The summary SHALL follow the listing's visibility rules. A hidden library SHALL return `total` 0 and empty facets. Facets for a visitor SHALL count only entries and public collections the visitor may see.

#### Scenario: Followers-only library
- **WHEN** a non-follower requests the summary of a followers-only library
- **THEN** the response is `total` 0 with empty facets and no error

### Requirement: Listing and summary latency
For a library of 5,000 entries, a listing page of up to 100 entries and a summary with every facet SHALL each complete in under 150 ms of server time at p95 for any filter and sort combination. Neither SHALL load every entry of the library into application memory.

#### Scenario: Largest library, heavy combination
- **WHEN** an integration test seeds 5,000 entries and lists them filtered by genre, playtime and rating, sorted by playtime, with `match=any`
- **THEN** every query plan reads `collection_entry` through an index whose first column is the library owner, with no full table scan of any joined table

#### Scenario: Measured budget
- **WHEN** the listing and the full summary run 100 times each against that seeded library
- **THEN** the p95 server time of each is under 150 ms
