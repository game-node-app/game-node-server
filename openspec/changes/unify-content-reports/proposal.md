# Proposal

## Why

Reports follow two unrelated paths. Reviews, posts, profiles and comments go to `report`, which staff can list and handle. Captures go to `capture_report`, which no endpoint, admin screen or MCP tool reads: on 2026-12-12 production held two `sensitive` capture reports from 2026-12-08 that no moderator could see, while `report` was empty.

Handling a report is also hard to reason about. One `action` describes what happens to the user, a separate boolean that defaults to `true` deletes the content, and there is no way to remove content without sanctioning its author. Deleting the content also erases the evidence, because the report's reference to it becomes null. Several reports on the same content must be closed one by one.

## What Changes

- All reportable content enters one queue. Captures and capture comments become report source types next to reviews, posts, profiles and the existing comment types.
- `POST /v1/captures/:id/report` keeps working for released clients and files into the same queue. `capture_report` is migrated and dropped.
- One category list for every type: `spam`, `personal`, `nudity`, `spoiler`, `sensitive`, `other`.
- Each report stores a snapshot of what was reported, so the evidence survives edits and deletion.
- The queue shows one entry per reported item with the number of open reports. One decision closes all of them.
- **BREAKING** (staff API): `POST /v1/report/:id/handle` takes two required, independent choices instead of `action` and `deleteReportedContent`:
  - `contentAction`: `keep` or `remove`
  - `userAction`: `none`, `alert`, `suspend` or `ban`

  `keep` with `none` dismisses the report. `remove` with `none` removes the content without a sanction.
- **BREAKING** (staff API): report responses identify the target with `sourceType` and `targetId` plus the snapshot, instead of one nullable id column per type.
- Removing content through a report behaves exactly like its author deleting it. Today a moderated post is hard-deleted, while a post deleted by its author is soft-deleted.
- The author's notification says whether content was removed. Today the client always says it was, even when it was kept.
- The MCP tools `list_reports`, `get_report`, `handle_report` and `report_content` follow the new contract.
- Generate a hand-off (`handoff-clients.md`) for `game-node-clients`, which holds the admin app and the report forms. Client work is a separate change there.

Not included:

- **Hiding content or restoring it after removal.** Removal stays permanent for staff, as it is today. See design.md, decision 4.
- Clearing a profile's username, bio or images from a report. `remove` is rejected for profiles.
- Reporting collections, capture albums or awards suggestions.
- Appeals, notifying reporters of the outcome, and automatic action based on report counts.

## Capabilities

### New Capabilities

- `content-moderation`: what can be reported, how reports are stored and grouped for staff, and how a decision affects the content, its author and the open reports.

### Modified Capabilities

- `notification-delivery`: moderation notifications also cover content removed without a sanction, and state whether content was removed.
- `mcp-moderation-tools`: the report queue and handling tools use grouped entries, snapshots and the two-part decision. This capability is still in the unarchived change `expand-mcp-capabilities`.
- `mcp-profile-social-tools`: `report_content` accepts captures, capture comments and the shared categories. Also still in `expand-mcp-capabilities`.

## Impact

- **Data**: `report` replaces five nullable foreign keys with `targetId` and gains `targetSnapshot`, `contentAction` and `userAction`. `capture_report` rows are copied into `report` and the table is dropped.
- **APIs**: staff routes under `/v1/report` change shape. `POST /v1/report` only gains accepted values. `POST /v1/captures/:id/report` is unchanged for callers.
- **Code**: `report`, `captures` (report route, removal), `reviews`, `posts` and `comment` (deletion inside a caller's transaction), `notifications` (moderation payload), `mcp` tools.
- **Clients**: the admin app in `game-node-clients/apps/admin` cannot handle reports between the server deploy and its own deploy.
- **Order**: archive `expand-mcp-capabilities` before this change, because this change modifies two capabilities it introduces.
