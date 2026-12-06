# Spec Delta

## Purpose

Lets a library owner change many entries at once, save a collection's full custom order in one
step and edit an entry's dates and removal without leaving the library page.

## ADDED Requirements

### Requirement: Bulk actions on own entries
The owner SHALL be able to apply one action to many of their entries in one request: set status, add to and remove from collections, set favorite, set visibility, or remove from the library. Only the signed-in user's own entries SHALL ever be changed.

#### Scenario: Change status of three games
- **WHEN** the owner sends status `finished` for three of their entry ids
- **THEN** the three entries have status `finished` and the response reports 3 changed

#### Scenario: Foreign entry id
- **WHEN** the selection contains an entry id of another user's library
- **THEN** that entry is not changed and is not counted, and the owner's entries in the selection are changed

#### Scenario: Anonymous caller
- **WHEN** an anonymous caller sends a bulk action
- **THEN** the API returns 401 and nothing changes

### Requirement: Bulk selection
A bulk request SHALL select entries either by explicit entry ids (at most 1,000) or by the same filters and search the library listing accepts, applied to the owner's library. A selection resolving to more than 5,000 entries SHALL be rejected with 400 and change nothing.

#### Scenario: Select everything matching
- **WHEN** the owner selects "all 248" with filters platform PC and status playing and sends favorite true
- **THEN** every entry the listing returns for those filters becomes a favorite, including entries not loaded on the page

#### Scenario: Ids and filters together
- **WHEN** a request carries both entry ids and filters
- **THEN** the API returns 400

### Requirement: Bulk actions are atomic
A bulk request SHALL either apply to every selected entry or change nothing.

#### Scenario: Failure mid-way
- **WHEN** the database fails while the 600th of 800 entries is being updated
- **THEN** none of the 800 entries keep any change from that request

### Requirement: Bulk status keeps history without feed noise
A bulk status change SHALL set the status dates like an individual edit and record a status history row only for entries whose status changed. It SHALL schedule achievement and guild evaluation once per request and SHALL NOT create feed activities or award XP per entry.

#### Scenario: Mixed selection
- **WHEN** the owner sets `finished` on five entries, two of them already finished
- **THEN** three status history rows are recorded, the two finished entries keep their dates, and no feed activity is created

### Requirement: Bulk collection membership
Adding to collections SHALL append entries not yet in the collection at the end of its custom order and leave existing members untouched. Removing SHALL only delete membership. Neither SHALL change an entry's status, even for a collection with a default status. Collections SHALL belong to the owner.

#### Scenario: Partly already in the collection
- **WHEN** three selected entries are added to "Coop no sofá" and one is already in it
- **THEN** two entries are appended after the collection's last entry and the existing one keeps its position

#### Scenario: Someone else's collection
- **WHEN** the owner adds entries to another user's collection id
- **THEN** the API returns 403 and nothing changes

### Requirement: Bulk visibility protects restricted content
When a bulk action makes entries more restrictive, the same notification and content invalidation as an individual visibility change SHALL run for each affected entry.

#### Scenario: Public to private
- **WHEN** the owner sets ten public entries to private
- **THEN** notifications that exposed those entries are invalidated as for ten individual changes

### Requirement: Bulk removal cleans up dependents
Removing entries in bulk SHALL invalidate notifications and deactivate statistics for their reviews and activities, exactly like removing each entry individually.

#### Scenario: Entry with a review
- **WHEN** the owner removes an entry that has a review
- **THEN** the entry and its review are gone and the review no longer counts in statistics

### Requirement: Entry removal by library owner
Removing a single entry SHALL succeed for the library owner whether or not the entry belongs to any collection.

#### Scenario: Entry outside every collection
- **WHEN** the owner removes an entry that is in no collection
- **THEN** the API returns 204 and the entry is removed

### Requirement: Collection full reorder
The owner SHALL be able to save a collection's complete custom order in one request by sending every entry id of the collection in the new order. A list that is not exactly the collection's current entries SHALL be rejected with 409 and change nothing.

#### Scenario: Save reorder mode
- **WHEN** the owner sends the 24 entry ids of "Zerados em 2026" in a new order
- **THEN** listing the collection by custom order returns them in that order

#### Scenario: Stale order
- **WHEN** an entry was added to the collection after the client loaded it and the client sends the old 24 ids
- **THEN** the API returns 409 and the stored order is unchanged

### Requirement: Start date editing
Creating or updating an entry SHALL accept an optional `startedAt`, kept like `finishedAt`: when sent it is stored, when omitted the stored or inferred date applies.

#### Scenario: Edit start date from the panel
- **WHEN** the owner saves Elden Ring with status finished and `startedAt` 2022-02-02
- **THEN** the entry's start date is 2022-02-02 and its status and finish date are unchanged

### Requirement: Bulk latency
A bulk action over 1,000 entries SHALL complete in under 2 seconds of server time and SHALL write in set-based batches, not one round trip per entry, except for the per-entry invalidation the visibility and removal requirements demand.

#### Scenario: Favorite 1,000 entries
- **WHEN** the owner favorites 1,000 entries
- **THEN** the request completes within 2 seconds and issues a bounded number of update statements
