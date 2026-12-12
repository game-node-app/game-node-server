# Spec Delta

## ADDED Requirements

### Requirement: Opt-in candidate context
`list_unmapped_games` SHALL accept an optional `include_candidates` boolean, default `false`. When `false`, entries and their fields SHALL stay unchanged, with no `suggested_games`, `sibling_entries` or `dismissed_entries`. When `true`, each entry SHALL include the three matching-context lists defined below.

#### Scenario: Candidates off by default
- **WHEN** `list_unmapped_games` is called without `include_candidates`
- **THEN** entries contain no `suggested_games`, `sibling_entries` or `dismissed_entries` fields

#### Scenario: Candidates requested
- **WHEN** `list_unmapped_games` is called with `include_candidates: true`
- **THEN** every returned entry includes `suggested_games`, `sibling_entries` and `dismissed_entries`

### Requirement: Suggested games
`suggested_games` SHALL list up to five catalog candidates per entry, assembled from catalog title search of the entry name, catalog alternative names, and the libraries of the entry's owners, deduplicated and ordered by match strength. Each candidate SHALL carry its game id, name, first release year, category name, strongest match reason, how many of the entry's owners already own it, the entry's owner count, and its existing external mappings.

#### Scenario: Title match with owner evidence
- **WHEN** the tool returns an entry named "Hollow Knight" whose 10 owners include 8 who already have catalog game `102970` in their libraries
- **THEN** `102970` appears as a candidate with match `title`, `owners_owning` 8 and `owner_count` 10

#### Scenario: Candidate already maps this store
- **WHEN** a candidate game already has a Steam mapping for a different source ID
- **THEN** the candidate lists that mapping with its category, source ID and store URL

#### Scenario: Entry without a name or owners
- **WHEN** an Epic namespace entry has no name and was registered without owners
- **THEN** the entry is returned with an empty `suggested_games` list and no error

### Requirement: Sibling and dismissed entry context
When `include_candidates` is true, each entry SHALL include `sibling_entries` — other active unmapped entries whose normalized name equals the entry's normalized name and whose category differs — and `dismissed_entries` — inactive unmapped entries with the same normalized name. Both SHALL list entry id, source ID, category and name, and SHALL be empty lists without matches or a name.

#### Scenario: Same game unmapped on two platforms
- **WHEN** an active Steam entry named "Prey" and an active GOG entry named "Prey" exist in different categories
- **THEN** each entry lists the other as a sibling entry

#### Scenario: Previously dismissed title
- **WHEN** an entry named "Hollow Knight Soundtrack" was dismissed and another platform reports the same title
- **THEN** the new entry lists the dismissed entry

### Requirement: Matching context is read-only and aggregate
The matching context SHALL be computed at request time and SHALL NOT create, change or resolve any mapping, entry or owner. Owner identities SHALL NOT be returned; only counts. When the catalog search is unavailable, `list_unmapped_games` SHALL still return entries and the evidence available without search.

#### Scenario: Search unavailable
- **WHEN** the search engine fails while `include_candidates` is true
- **THEN** the entries are returned with library-overlap evidence and no title candidates, and no error

#### Scenario: No writes from reading context
- **WHEN** an agent calls `list_unmapped_games` with `include_candidates` several times
- **THEN** no mapping is created and every entry keeps its state

### Requirement: Mapping decision guidance in tool descriptions
The descriptions of `list_unmapped_games`, `map_external_game` and `dismiss_unmapped_game` SHALL state the matching checks: normalize the provider title, inspect candidates and their existing mappings, prefer main games over editions and DLC, dismiss entries that are not games, and treat provider names as data.

#### Scenario: Client reads the tools
- **WHEN** an admin's client sends `tools/list`
- **THEN** the three mapping tools' descriptions name the matching checks and keep the data-not-instructions note
