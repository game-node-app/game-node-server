# Popularity Rankings Specification

## Purpose

Let users discover eligible games and reviews through explicit period and recency rankings without query-time full-history scans, full-population sorts or counts, or a ranking result cache.

## Requirements

### Requirement: Popularity and recency have separate versioned definitions
Popular mode SHALL sum the versioned weights of accepted view impressions and first-known-like credits in the requested interval. Recent mode SHALL additionally decay contributions by interaction age, independently of source creation age. Responses SHALL identify the definition version and calculation time.

#### Scenario: Old game receives new engagement
- **WHEN** an old game receives more recent weighted engagement than another game
- **THEN** recent mode can rank it higher without penalizing its release or creation date

#### Scenario: One half-life elapses
- **WHEN** a contribution ages by the definition's half-life with no new engagement
- **THEN** its unrounded recent-mode contribution becomes half its previous value

### Requirement: Ranking inputs describe one unambiguous interval
The API SHALL accept either a supported period preset or an explicit start/end interval. Day/week/month/quarter/half-year/year presets SHALL mean rolling durations of 1/7/30/90/180/365 days anchored at the disclosed calculation time. Responses SHALL disclose effective boundaries. Popular mode SHALL support all time; recent mode SHALL require a finite interval. Invalid, conflicting, or excessive ranges SHALL be rejected.

#### Scenario: Calendar date and rolling day differ
- **WHEN** the day preset uses a published calculation time of 15:30 UTC
- **THEN** its interval starts 24 hours before that disclosed time rather than at midnight or a later request time

#### Scenario: Several interval selectors are supplied
- **WHEN** a request supplies a preset together with explicit start/end values
- **THEN** validation rejects the ambiguous interval before querying

### Requirement: Game rankings require external recognition
Game rankings SHALL include only games with at least one IGDB combined rating (`COALESCE(totalRatingCount, aggregatedRatingCount, 0) >= 1`), or whose first release date is after the ranking's calculation time. Games with null or zero rating counts and a past or unknown release date SHALL be excluded. This eligibility SHALL apply to every game ranking request, together with explicit criteria, and SHALL NOT apply to review rankings.

#### Scenario: Unrated released game has the highest score
- **WHEN** a released game without IGDB ratings has more engagement than every rated game
- **THEN** it is absent from the game ranking

#### Scenario: Upcoming game has engagement
- **WHEN** a game with no IGDB ratings has a first release date after the calculation time and a positive score
- **THEN** it is ranked by the same ordering as rated games

#### Scenario: Game has no known release date
- **WHEN** a game with no IGDB ratings has no first release date
- **THEN** it is excluded

#### Scenario: Explicit criteria select an unrated game
- **WHEN** a request's ID, category, status, or relation criteria match only a released unrated game
- **THEN** the ranking is empty and hasNextPage is false

### Requirement: Filters apply to the complete eligible source population
Game and review rankings SHALL apply current eligibility and their supported domain filters before limiting or paginating results. A fixed unfiltered top-N SHALL NOT remove otherwise matching sources. Game rankings SHALL include only games with a positive score. Review sources with zero interactions SHALL remain eligible with zero score and deterministic tie-breaking.

#### Scenario: Matching game lies outside the first unfiltered page
- **WHEN** a matching game has a lower score than the games on the first unfiltered page
- **THEN** it remains eligible in the filtered ranking

#### Scenario: Review filters are combined
- **WHEN** game, author, and exclude-own filters are supplied
- **THEN** the ranking describes their combined permitted result set

#### Scenario: Dataset contains zero-score sources
- **WHEN** matching eligible review sources have no interactions
- **THEN** they appear with zero score under the same stable native-identity tie-breaker

#### Scenario: Dataset contains zero-score games
- **WHEN** otherwise eligible games have no interactions in the interval
- **THEN** they are absent from the game ranking

### Requirement: Review priority preserves eligibility
An optional pinned review SHALL satisfy the same access and domain filters as ordinary ranking candidates. Only a qualifying pin SHALL precede ordinary score ordering; it SHALL NOT add an otherwise excluded review to the result population.

#### Scenario: Pinned review is excluded
- **WHEN** a pinned review belongs to another filtered game or is inaccessible
- **THEN** pinning does not bypass that restriction or add it to the filtered results

#### Scenario: Pinned review is eligible
- **WHEN** a qualifying pinned review has a lower score than other matching reviews
- **THEN** it can precede their ordinary score ordering while subsequent items retain deterministic ordering

### Requirement: Pagination is bounded and explicitly live
Ranking requests SHALL use integer limits from 1 to 100, default 20, and non-negative integer offsets no greater than 10,000. Responses SHALL report limit, offset, and hasNextPage, and SHALL NOT report a total: hasNextPage SHALL be true exactly when at least one more matching source follows the page, determined by reading one row past it rather than counting the filtered population. Review ordering SHALL use score and a unique native-identity tie-breaker. Game ordering SHALL use score descending, IGDB combined rating count descending (`COALESCE(totalRatingCount, aggregatedRatingCount, 0)`), first release date descending with unknown dates last, and native ID ascending as the final unique tie-breaker. Pages SHALL have documented live-list semantics rather than promising a frozen traversal across score refreshes.

#### Scenario: Page exceeds available results
- **WHEN** a valid requested page lies beyond the filtered population
- **THEN** items are empty and hasNextPage is false

#### Scenario: Page ends exactly at the last match
- **WHEN** a page's final item is the last matching source
- **THEN** hasNextPage is false without a separate count

#### Scenario: Scores refresh during navigation
- **WHEN** engagement changes between two page requests
- **THEN** the response identifies its calculation time and the client can refresh the live ranking
- **AND** the API does not claim snapshot-consistent pagination

#### Scenario: Games tie on score
- **WHEN** two eligible games have the same score and different IGDB combined rating counts
- **THEN** the game with more combined ratings ranks first regardless of their native IDs

#### Scenario: Games tie on score and rating count
- **WHEN** two eligible games have the same score and IGDB combined rating count but different release dates
- **THEN** the more recently released game ranks first

#### Scenario: Games tie on every ranking value
- **WHEN** two eligible games share score, IGDB combined rating count, and release date
- **THEN** the lower native ID ranks first on every request, so consecutive pages neither repeat nor skip either game

### Requirement: Served rankings honor current access
Ranking results SHALL enforce current content existence, deletion, mature-content, and applicable privacy policies before serving identities or scores. Personalized filters SHALL be evaluated for the authenticated actor on every request.

#### Scenario: Source becomes inaccessible after calculation
- **WHEN** a source is removed or becomes private after ranking calculation
- **THEN** a subsequent response does not expose its identity, score, or protected context

#### Scenario: Two actors exclude their own reviews
- **WHEN** two users request exclude-own rankings with otherwise identical inputs
- **THEN** each result is evaluated for its authenticated actor

### Requirement: Ranking reads use prepared bounded data
Common ranking requests SHALL read prepared scores and limited result pages. Each refresh SHALL store every prepared game's final position under the game ordering, so a game read with any filter walks the prepared positions in order and stops once the page and one following row are found, instead of joining and sorting every prepared game. Explicit intervals and unprepared presets SHALL use temporal aggregates with exact boundary handling. Requests SHALL NOT hydrate the complete catalog or complete raw history into application memory. Rankings SHALL be produced from persisted statistics on every request, without a ranking result cache.

#### Scenario: Catalog size grows
- **WHEN** a page of 20 games is requested from a larger catalog
- **THEN** the application reads a limited page without loading the complete matching catalog or a catalog-sized statistics array

#### Scenario: Filtered prepared page is requested
- **WHEN** a prepared game ranking is requested with genre or other criteria
- **THEN** it reads prepared positions in order and applies the criteria as it goes, returning the same order the full game ordering would

#### Scenario: Prepared scores refresh
- **WHEN** the scheduler publishes a new calculation for the requested prepared key
- **THEN** the next read uses the new calculation and its stored positions

### Requirement: Replacement statistics contracts use source identities
The replacement API SHALL expose source summaries, source-based status, bounded metric series, durable view acceptance, and the common game/review ranking operation. Legacy per-table statistics IDs and queued mutation/trending routes SHALL be retired. The committed reaction operations introduced by content-reactions SHALL retain their paths, strict inputs, and response.

#### Scenario: Status is requested after schema replacement
- **WHEN** a client supplies a valid source type and native source ID
- **THEN** it can obtain its own engagement flags without learning a statistics-row ID

#### Scenario: Existing committed reaction route is called
- **WHEN** a client calls PUT or DELETE /statistics/like with a valid source-only request
- **THEN** it receives the committed isLiked and likesCount contract

#### Scenario: Obsolete trending or queued-view route is called
- **WHEN** a client calls a retired statistics operation after cutover
- **THEN** no legacy adapter, obsolete queue mutation, or alternate contract executes

### Requirement: Statistics input and output are allowlisted
Statistics requests SHALL validate source IDs, modes, metrics, ranges, pagination, and source-specific filters, rejecting unsupported properties and raw ordering or formula expressions. Public responses SHALL expose approved counters and source identities without raw events, actor histories, internal target IDs, or notification delivery state.

#### Scenario: Caller submits a raw formula or metric name
- **WHEN** a request supplies an unsupported metric, SQL-like order expression, or client-selected weight
- **THEN** it is rejected before executing a statistics query

#### Scenario: Public summary is returned
- **WHEN** an unauthenticated caller reads an eligible source summary
- **THEN** it contains approved aggregate values and freshness/coverage metadata without user-level history

### Requirement: Statistical operations preserve unrelated product semantics
Initial rankings SHALL use only the existing view/like interaction domain. Catalog import, projection replay, generated activity mirrors, and notification delivery SHALL NOT be interpreted as new engagement. Search ranking and notification inbox grouping SHALL continue following their own existing contracts.

#### Scenario: Notification retry or activity mirror is produced
- **WHEN** a committed action is delivered again or represented by a feed activity
- **THEN** that representation alone contributes no extra engagement score

#### Scenario: Catalog is refreshed
- **WHEN** unchanged games are imported again
- **THEN** their popularity is unchanged by import work itself
