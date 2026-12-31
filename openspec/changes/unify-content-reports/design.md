# Design

## Context

See proposal.md for motivation. What shapes the approach:

- `ReportService.handle` (`src/report/report.service.ts`) deletes content itself, repeating the cleanup of `ReviewsService.delete`, `PostsService.delete` and `CommentService.delete`. The copies have diverged: posts are hard-deleted here and soft-deleted there.
- Each of those `delete` methods opens its own transaction. Removal, report closure and the notification intent must share one, and `report.service.integration.spec.ts` checks the rollback.
- `CapturesService.remove` deletes the row in a transaction, then cleans up storage and the showcase. Storage deletion cannot be rolled back.
- Released mobile apps call `POST /v1/captures/:id/report` and `POST /v1/report`. Only the admin app and the MCP tools call the staff routes.
- In production (2026-12-12) `report` has 0 rows and `capture_report` has 2. Other environments may have more.

## Goals / Non-Goals

**Goals:**

- Adding a reportable type needs one enum value and one handler, with no schema change. A type without a handler does not compile.
- Report ids keep working as the address for staff actions in REST and MCP.

**Non-Goals:**

- A general moderation framework: case assignment, internal notes, configurable policies.
- Changing lockouts, the admin-only ban rule, or MCP's refusal to let staff handle their own reports.

## Decisions

### 1. Keep one `report` table and group by target; no case table

Columns after the change:

| Column | Notes |
| --- | --- |
| `sourceType` | Existing, plus `capture` and `capture_comment` |
| `targetId` varchar(36), not null | Replaces the five `target*Id` foreign keys. For profiles it is the user id |
| `targetSnapshot` json, nullable | Null only for rows that existed before this change |
| `contentAction`, `userAction` varchar, nullable | Null while open. Replace `closeHandleAction` |

`targetProfileUserId`, `profileUserId`, `closeProfileUserId`, `isClosed`, `category`, `reason` and the dates stay. An index on (`sourceType`, `targetId`) replaces the one on `sourceType`.

The queue is a `GROUP BY sourceType, targetId, isClosed` that takes the newest report of each group as its representative. Handling a report updates every open row with the same `sourceType` and `targetId`.

*Alternative:* a `report_case` table holding the decision, with reports as children. It normalizes the decision, but adds a second id for staff, a race when two first reports arrive together and a new lifecycle. Repeating two short columns on a few rows costs less. Case-level data such as notes or assignment would be the reason to revisit.

*Alternative:* add nullable foreign keys for captures. This is the pattern that led captures to build their own table, and `ON DELETE SET NULL` is what loses the target today.

Without a foreign key, `targetId` may point to deleted content. That is intended: the snapshot and `targetProfileUserId` still describe it.

### 2. One handler per source type

`ReportService` uses a `Record<ReportSourceType, ReportTargetHandler>` with two operations:

- `find(id, viewerId?)` returns the author id and the snapshot, or null. Creation passes the reporter as viewer, which keeps today's visibility checks for comments and captures. Staff detail passes none, and only checks that the content exists.
- `remove(manager, authorId, id)` removes it inside the caller's transaction and may return a cleanup to run after commit. Profiles have no `remove`, which is what makes `remove` a 400 for them.

This replaces the `switch` in `create`, the entity list in `handle` and `reportedContent` in `moderation.tools.ts`.

Snapshot shape, shared by all types: `text`, `username` (profiles), `images` (stored file keys), `gameId` and `rootId` (the review, activity, post or capture a comment belongs to). Clients build links from `sourceType`, `targetId`, `rootId` and `gameId`, so the admin app no longer needs a lookup that fails once the content is gone.

### 3. Removal reuses each service's own delete

`ReviewsService.delete`, `PostsService.delete` and `CommentService.delete` take an optional `EntityManager` and run on it when given. Other callers do not change. `CapturesService` splits `remove` into the row deletion, which joins the caller's transaction, and the storage and showcase cleanup, which runs after commit. Capture comment removal recomputes `commentsCount` in the same transaction.

If the cleanup fails after commit, the database result stands and the failure is logged, as `deleteStorageObject` already does. `ReviewsService.delete` throws 404 for a missing review, so the handler checks existence first and treats an absent target as already removed.

*Alternative:* add captures to the deletion loop in `handle`. It would be a fourth copy of cleanup that has already drifted once.

The lockout still runs before the transaction, for the reason given in the existing comment: a failure leaves the reports open and a retry applies the same lockout. The check that a profile `remove` names the parts to clear and the admin-only ban check run before the lockout.

### 4. `keep` or `remove`, with no "hide"

Hiding needs a moderation state that every read honours: feeds, profiles, search, counts, statistics, notifications, translation, MCP. Recent fixes (#323, #329, #341) closed visibility leaks in exactly those reads, and each missed filter would show content staff believe is hidden. It also creates edge cases such as a hidden review blocking a new one for the same game.

The snapshot covers the need to see what was removed and why. It does not allow one-click restoration. `contentAction` is an enum so that `hide` can be added later without another contract change.

### 5. The capture route moves to the report module

`CapturesModule` cannot depend on `ReportModule`, which needs `CapturesService` for removal. `POST captures/:id/report` therefore moves to a small controller in `src/report`, keeping its path, `ReportCaptureDto` and response, and calls `ReportService.create`. `CaptureReportCategory` is replaced by the extended `ReportCategory`.

`nudity` and `sensitive` both stay: released clients send one or the other depending on the form. `nudity` is sexual content and `sensitive` is violent or shocking content. Labels are a client concern, covered in the hand-off.

### 6. Moderation notification payload

`moderation.applied` stays at version 1. `action` gains `content_removed`, used when the user action is `none`, and `contentRemoved: boolean` is added as optional so that events already in the outbox stay valid. Both are copied to the preview. Released clients show an unknown action with the alert title and always add the "content was deleted" text, which is right for `content_removed`. For an alert that keeps the content they stay wrong, as now, until the client change ships.

### 7. `closeProfileUserId` becomes `ON DELETE SET NULL`

It is `CASCADE` today, so deleting a moderator's account deletes every report they closed. The migration already rewrites this table's keys and the records now hold evidence.

## Risks / Trade-offs

- [Staff remove something by mistake and cannot restore it] → Same as today. The admin form must choose explicitly, since `remove` is no longer the default, and MCP requires `confirm`. Posts are now soft-deleted and can be recovered in the database.
- [A removed capture's image cannot be reviewed afterwards] → Deliberate: keeping the file would leave reported images reachable by URL. Caption, owner and reasons remain.
- [The admin app cannot handle reports until it is updated] → Deploy it right after the server. Users can still file reports.
- [Reports filed while the migration runs may fail against dropped columns] → The table is nearly empty, so the window is short. The user sees an error and can retry.
- [Snapshots keep text its author deleted] → Staff-only, and removed with the author's or reporter's account through the existing cascades.
- [Two reports by one user arrive at the same time and both are stored] → Harmless: they share an entry and close together. No unique key, because closed reports must not block new ones.

## Migration Plan

One migration, with each step guarded so it can be rerun, because MySQL commits DDL implicitly:

1. Add the new columns.
2. Backfill `targetId` from whichever `target*Id` is set, or from `targetProfileUserId` for profiles. Rows whose content was already deleted get `lost-<id>`, which keeps each in its own group.
3. Backfill decisions on closed rows. `discard` becomes `keep` and `none`. Other actions are copied to `userAction` and `contentAction` stays null, because the old table did not record it.
4. In one transaction, copy `capture_report` joined to `capture` into `report`, with a snapshot and the original date, and empty `capture_report`.
5. Make `targetId` not null, add the index, change the `closeProfileUserId` key, and drop the old columns, their keys and `capture_report`.

Deploy the server, then the admin app, then the other clients in any order.

Rollback: `down` recreates the old columns and `capture_report`, restores the ids whose content still exists and moves capture reports back. Snapshots and capture comment reports are lost.
