# Proposal

## Why

The library redesign (Figma "Biblioteca · Web + Mobile 2026", Dec 2026) turns the library from a
status-tabbed grid into a management tool: advanced filters with live counts, seven sort keys,
grouping, a table view, bulk actions, saved views, an "in common with you" view for visitors and a
collection reorder mode. The design hides every "API" filter behind a flag and forbids filtering
on the client over the loaded page, so the server has to answer all of it. Today the listing only
filters by one status, category and custom cover, sorts by added/release date, and loads the full
`game` row (long `summary`/`storyline` text) for every entry even though clients fetch games
separately. Every new query must stay fast on the largest libraries (a few thousand entries) and keep
scaling past it.

## What Changes

- Library listing (`GET /v1/collections-entries/library/:id`, favorites and collection listings)
  gains filters: multiple statuses, owned platforms, genres, collections or "outside any
  collection", favorites, review written, minimum rating with or without unrated games, playtime
  range, release-year range, added-date range, visibility, and "in common with you". A `match`
  mode combines the chosen filter groups with AND (default) or OR.
- New sort keys: last activity, title, your rating, playtime, alongside added date, release date
  and the collection custom order. Ties break on a stable key so pages never overlap.
- Each listed entry carries its `rating` and synced `playtimeSeconds`, so grid and table show them
  without extra requests. The embedded `game` drops its long text columns.
- New library summary endpoint: totals and per-facet counts (status, favorites, platforms, genres,
  categories, collections with cover previews, visibility, release and finish years, flags, total
  playtime, games in common), computed for the same filters as the listing and only for the facets
  asked for. It feeds the sidebar, the filter popover's live counts, "Mostrar N jogos", group
  headers and "Selecionar todos os N".
- New bulk endpoint for the owner: change status, add to or remove from collections, favorite,
  visibility and remove, on an explicit id list or on "everything matching these filters". Side
  effects follow the importer: status history is recorded, achievement and guild evaluation run
  once per request, no per-game feed activity or XP.
- New full-order endpoint for a collection, saving the reorder mode in one request.
- Saved views stored on the account: name, the page's URL query, sidebar flag and "open the
  library in this view".
- The entry edit DTO accepts `startedAt`, so the game panel can edit the start date.
- Fix: removing an entry that belongs to no collection returns 404 today; ownership is checked by
  library owner instead.
- Playtime filters, sorts and totals use synced playtime only. Manually entered playtime is out of
  scope (the Figma copy "ou o informado por você" needs updating).
- Out of scope: server-side grouped listing (clients list each group with the group value as a
  filter), display preferences (stay on the device), table column configuration.

## Capabilities

### New Capabilities

- `library-entry-listing`: filtering, sorting, match mode, list item fields and the library
  summary/facet counts for library, favorites and collection listings, with their access rules and
  performance bounds.
- `library-entry-management`: owner bulk actions on library entries, collection full reorder,
  start-date editing and entry removal ownership.
- `library-saved-views`: saved views stored on the account.

### Modified Capabilities

None. Library search and visibility behavior (`add-library-game-search`,
`add-library-visibility`, not yet archived) stay as specified and apply to the new filters.

## Impact

- Code: `src/collections/collections-entries` (DTOs, service query builder, controller, ordering
  service), `src/libraries` (new saved views entity, service, controller), one migration.
- API: additive query parameters and response fields on existing listings; new routes for summary,
  bulk actions, collection full order and saved views. The `game` embedded in listed entries no
  longer carries `summary`, `storyline`, `url` or `checksum`. Swagger and the generated client
  wrapper change; `server-handoff.md` documents the contract for `game-node-clients`.
- Database: new `library_view` table; one index on `collection_entry (libraryUserId, createdAt)`.
- MCP `library.tools.ts` reads `entry.game?.name` only and keeps working.
