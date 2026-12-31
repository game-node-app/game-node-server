# Unified content reports — client hand-off

Server change: `unify-content-reports`. Every reportable thing (reviews, posts,
profiles, comments and captures, including capture comments) now enters one
staff queue, and each report stores a snapshot of what was reported. The staff
routes under `/v1/report` change shape; the two routes released apps call keep
working. Client work is a separate change in `game-node-clients`.

All of this was checked against the regenerated `server_swagger.json` in this
change. Regenerate the wrapper before starting: copy the server's
`server_swagger.json` to `packages/wrapper/input/server_swagger.json` and run
`packages/wrapper/generate.js` (`pnpm --filter @repo/wrapper wrapper:generate`),
then fix the compile errors it causes. Generated method names follow the
`operationId`, so the capture report call is now
`CapturesService.captureReportControllerReportCaptureV1` (tag `captures`) in
`packages/wrapper/src/server/services/CapturesService.ts`; do not trust this
name, use what the regeneration produces. The broken call site is
`useReportCaptureMutation` in
`packages/ui/src/components/captures/hooks/useCaptureMutations.ts`.

## HTTP contract

Every route below needs the normal session (cookie or `Authorization: Bearer`)
and answers 401 without one. The staff routes answer 403 for a signed-in user
without the `mod` or `admin` role.

### `POST /v1/report` — file a report (unchanged shape, new values)

```json
{
    "sourceType": "post",
    "sourceId": "<content id, uuid>",
    "category": "spam",
    "reason": "optional plain text"
}
```

`sourceType`: `review`, `profile`, `post`, `review_comment`,
`activity_comment`, `post_comment`, `capture`, `capture_comment`.

`category`, the same six for every type: `spam`, `personal`, `nudity`,
`spoiler`, `sensitive`, `other`. `nudity` is sexual content; `sensitive` is
violent or shocking content. They are distinct on purpose, and both stay
because released builds send one or the other.

`sourceId` must be exactly 36 characters (the content or user UUID). For
`profile` it is the user id (`targetProfileUserId`).

| Status | When                                                                                                                                                  |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 201    | Stored. Also returned when the same user already has an open report on that target: the request succeeds and no second report is created. Empty body. |
| 400    | Validation failed, unknown source type, or the user reports their own content. Nothing is stored.                                                     |
| 401    | No valid session.                                                                                                                                     |
| 403    | No `user` role.                                                                                                                                       |
| 404    | The target does not exist, or it is a capture or comment the reporter cannot currently see. Nothing is stored.                                        |

### `POST /v1/captures/:id/report` — released apps (unchanged)

Same body as before, and the same response: HTTP 200 with

```json
{ "reported": true }
```

`category` now accepts all six values
(`spam`, `personal`, `nudity`, `spoiler`, `sensitive`, `other`); `reason` is
optional and at most 500 characters. The route files into the same queue with
source type `capture`, so a capture report now closes with the rest of them.
400 for an unknown category or the reporter's own capture, 401, 404 for a
missing or invisible capture.

### `GET /v1/report` — the staff queue

Query: `includeClosed` (boolean, default `false`), `offset` (default 0, at most
10000), `limit` (default 20, capped at 100). These are the existing pagination
semantics; anything above the caps is clamped or rejected with 400 by the
global validator.

One entry per reported target and open/closed state, not per report. The newest
report of the group represents it, so its `id` is what staff open and handle.
A target reported again after a decision appears twice when closed reports are
included: one open entry and one closed entry.

```json
{
    "data": [
        {
            "id": 42,
            "reportCount": 3,
            "sourceType": "post",
            "targetId": "<post id>",
            "targetSnapshot": {
                "text": "<p>reported text</p>",
                "gameId": 123
            },
            "targetProfileUserId": "<author id>",
            "category": "spam",
            "reason": "optional text or null",
            "profileUserId": "<reporter of the newest report>",
            "isClosed": false,
            "createdAt": "2026-12-12T18:00:00.000Z"
        }
    ],
    "pagination": {
        "totalItems": 1,
        "totalPages": 1,
        "hasNextPage": false
    }
}
```

- `reportCount` counts the reports in that group. `pagination` counts entries,
  not reports.
- `category`, `reason` and `profileUserId` come from the representative
  (newest) report of the group.
- `targetProfileUserId` is the author of the reported content, not the
  reporter.
- `targetSnapshot` is `null` only for reports filed before this change. Those
  have no snapshot; do not invent one.
- Ordering is newest report first; the id breaks ties so pages are stable.

### `GET /v1/report/:id` — one report with everything needed to decide

`id` may be any report in the group; the response describes that report's
group (`sourceType` + `targetId` + open/closed state).

```json
{
    "id": 42,
    "sourceType": "post",
    "targetId": "<post id>",
    "targetProfileUserId": "<author id>",
    "targetSnapshot": { "text": "<p>reported text</p>", "gameId": 123 },
    "contentExists": true,
    "isClosed": false,
    "contentAction": null,
    "userAction": null,
    "closeProfileUserId": null,
    "decidedAt": null,
    "reports": [
        {
            "id": 42,
            "profileUserId": "<reporter id>",
            "category": "spam",
            "reason": null,
            "createdAt": "2026-12-12T18:00:00.000Z"
        }
    ]
}
```

- `contentExists` is `false` when the content is gone, including migrated
  reports whose target had already been deleted. It is the only signal the
  client needs for "show the evidence, no link".
- `reports` holds every report on the same target in the same open or closed
  state, oldest first, each with its reporter, category, reason and date.
- `contentAction` and `userAction` are `null` while open. After a decision they
  are `keep`/`remove` and `none`/`alert`/`suspend`/`ban`.
- `closeProfileUserId` is the staff member; `decidedAt` is the decision date
  and is `null` while open.
- Unknown id: 404.

### `POST /v1/report/:id/handle` — decide

```json
{
    "contentAction": "keep",
    "userAction": "none"
}
```

`contentAction` and `userAction` are required and have no default. Independent choices: content is
kept or removed, and separately the author is not sanctioned, alerted,
suspended for 14 days, or banned. `keep` + `none` dismisses the report.
`remove` + `none` removes the content without sanctioning anyone. Every other
combination is allowed. One decision closes every open report on that target
with the same values.

Two optional fields:

- `profileFields`: `bio`, `avatar`, `banner`, `username`. Required for `remove`
  on a `profile`, which clears only those parts. `username` is replaced with a
  generated one.
- `authorMessage`: plain text, at most 240 characters, delivered as
  `preview.reason` in the author's notification.

| Status    | When                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 201       | Applied and every open report on the target is closed. Empty body.                                                                                                                                |
| 400       | A choice is missing, the report is already closed (including the loser of two concurrent decisions), `remove` for a `profile` without `profileFields`, `profileFields` in any other decision, `authorMessage` on a dismissal, or `ban` by a moderator without the `admin` role. Nothing changes. |
| 401 / 403 | As above.                                                                                                                                                                                         |
| 404       | Unknown report id.                                                                                                                                                                                |

Retrying after a failed request is safe: a decision is applied atomically with
the removal, the report closure and the notification intent.

## The snapshot

`targetSnapshot` is what staff see instead of loading the content. It was
written when the report was filed and does not follow later edits or deletion.

| Field      | Type             | Present for                                           | Contents                                                     |
| ---------- | ---------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| `text`     | string, nullable | reviews, posts, all comment types, captures, profiles | See below                                                    |
| `username` | string, nullable | profiles                                              | The reported username                                        |
| `images`   | string array     | profiles, captures                                    | Stored file keys, never copies                               |
| `gameId`   | number, nullable | reviews, posts, comments, captures                    | The game page the content belongs to                         |
| `rootId`   | string, nullable | review, activity, post and capture comments           | The review, activity, post or capture the comment belongs to |

Fields that do not apply to a type are absent, and a migrated report has no
snapshot at all. Treat every field as optional.

### Snapshot text is user content: render it safely

- Reviews, posts and comments are written with a rich-text (Tiptap) editor and
  stored as HTML. The server does not sanitize them on write.
- A profile's `text` is the bio: plain text, at most 240 characters.
- A capture's `text` is its caption: plain text, at most 280 characters.
- `username` and a report's `reason` are plain text.

Never pass the raw string to `dangerouslySetInnerHTML`. For review, post and
comment HTML use the existing schema-rebuilding path in
`packages/ui/src/components/general/editor/RichTextContent.tsx`
(`renderRichTextHtml`), the same one `ReviewListItem` and `CommentsListItem`
use; it drops unknown tags and attributes. For bio, caption, username and
reason render as text. The admin app has no rich-text reader today, so a plain
text preview (strip the markup or use the same helper) is the safe minimum.

### Snapshot images

- Profiles: `{filename}.{extension}` keys for the reported avatar and banner.
  Build the URL with the existing uploads helper
  (`getS3StoredUpload` in `packages/ui/src/util/getServerStoredImages.ts`).
- Captures: the raw storage key, the same value the capture API returns in
  `imageUrl` and that `getCaptureImageUrl` in
  `packages/ui/src/components/captures/util/captureConstants.ts` turns into a
  URL.

These are keys, not copies. A capture's file is deleted when its owner or staff
removes the capture, and an avatar or banner can be replaced at any time, so a
key may point to a file that no longer exists. Handle a failed image with a
placeholder; do not treat a missing image as a broken page.

## Admin: queue, detail and the decision form

Files: `apps/admin/src/pages/dashboard/report/index.tsx`,
`apps/admin/src/components/report/ReportsTable.tsx`,
`apps/admin/src/pages/dashboard/report/[id]/index.tsx`,
`apps/admin/src/components/report/details/ReportItemDetails.tsx`,
`apps/admin/src/components/report/modal/ReportHandleConfirmModal.tsx`, and the
hooks `packages/ui/src/components/report/hooks/useReport.ts` and
`useReports.ts`.

### Queue (`ReportsTable.tsx`)

The response is still `{ data, pagination }`, but each row is a group. Show:

- `reportCount` (how many people reported it) next to the category. The row's
  `id` is the representative report, and it is the id used for the detail link.
- `sourceType` and a preview from `targetSnapshot` (for types without text,
  the image or the username).
- `category` with the labels below.
- `targetProfileUserId` (author) and `profileUserId` (newest reporter) with
  `UserAvatarGroup`.
- `isClosed` and `createdAt` as today.

`useReports` always asks with `includeClosed = true`. Its query key
`["reports", "all", offset, limit]` omits `includeClosed`, so two lists with
different values would share a cache entry; include the flag in the key when
you touch it.

### Detail (`ReportItemDetails.tsx`)

`getSourceUrl` must go: it reads removed fields (`targetReviewId`,
`targetPostId`, …), calls the API again and gives up when the content is gone.
Replace it with a pure function of the detail response (below). Also show:

- `targetSnapshot` as the reported content (safe-text rules above), with the
  content type in the same card.
- `contentExists` false: a "content no longer exists" line instead of the
  link. `targetSnapshot` may still be `null` (migrated reports) even when the
  content exists; users cannot link those except for profiles.
- The decision when closed: `contentAction`, `userAction`,
  `closeProfileUserId`, `decidedAt`.
- `reports`: one row per reporter in the group with `profileUserId`, `category`,
  `reason` and `createdAt`. The old screen showed a single report per target;
  `reportCount` in the queue should match this list.

### Decision form (`ReportHandleConfirmModal.tsx`)

The old form has one select (`discard`/`alert`/`suspend`/`ban`) and a
`deleteReportedContent` checkbox that starts checked. Both are gone. Replace it
with two independent choices and no preselected value:

- Content: `keep` or `remove`. For `sourceType: "profile"`, `remove`
  also needs the profile parts to clear (`profileFields`).
- Author: `none`, `alert`, `suspend` (14 days), `ban` (admin only). Hide or
  disable `ban` for a moderator who is not an admin; the server answers 400.

Keep Confirm disabled until both choices are made, and describe the selected
outcome (the old `actionDescription` switch can stay, reworded: `keep` +
`none` = dismiss, `remove` + `none` = remove content without sanction,
`keep` + `alert` = alert and keep, and so on). There is no undo for `remove`.
The body posted to `POST /v1/report/:id/handle` is the two enum fields plus
`profileFields` and `authorMessage` when they apply.
Invalidate both the queue (`useReports`) and the detail (`useReport`) after
success, since handling closes every report on the target.

## Links from the snapshot

Build the link from the response, not from a second API call, and only when
`contentExists` is true and the snapshot has the field the link needs. If the
content is gone, or a migrated report has no snapshot, show the snapshot
instead of the link. The admin app links into the main website
(`MainAppLink`); the paths below exist in `apps/web/src/pages`:

| `sourceType`       | Link                                 | Needs                        |
| ------------------ | ------------------------------------ | ---------------------------- |
| `review`           | `/game/{gameId}?reviewId={targetId}` | `gameId`                     |
| `profile`          | `/profile/{targetId}`                | — (works without a snapshot) |
| `post`             | `/posts?postId={targetId}`           | —                            |
| `review_comment`   | `/game/{gameId}?reviewId={rootId}`   | `gameId` and `rootId`        |
| `activity_comment` | `/activity/detail/{rootId}`          | `rootId`                     |
| `post_comment`     | `/posts?postId={rootId}`             | `rootId`                     |
| `capture`          | `/captures/{targetId}`               | —                            |
| `capture_comment`  | `/captures/{rootId}`                 | `rootId`                     |

This fixes two existing wrong links. `activity_comment` used
`/activity/detail/{comment.id}` instead of the activity id, and `post_comment`
used `/posts?postId={comment.id}` instead of the post id; `rootId` is the right
id for both. Links for comments open the thread, not the exact comment: the
website has no comment anchor parameter, and the old screen had the same
limitation. `gameId` on a comment is the root's game, so the review page opens
on the right game.

## Labels

`reportCategoryToString` and `reportCategoryToDescription` in
`packages/ui/src/components/report/util/reportCategoryToString.ts` know only
`spam`, `personal` and `nudity` and return "Not available" for the rest. Add
`spoiler`, `sensitive` and `other` to both, and keep the existing meanings:

| Value       | Label     | Description                                              |
| ----------- | --------- | -------------------------------------------------------- |
| `spam`      | Spam      | Any kind of spam                                         |
| `personal`  | Personal  | Personal attacks, including racism, sexism, etc.         |
| `nudity`    | Nudity    | Sexual content                                           |
| `spoiler`   | Spoiler   | Reveals plot or gameplay the reader may not have reached |
| `sensitive` | Sensitive | Violent or shocking content                              |
| `other`     | Other     | Anything that does not fit the other categories          |

`reportSourceTypeToString` only knows profile, review and review comment. Add
`post`, `activity_comment`, `post_comment`, `capture` and `capture_comment`.
The strings are hardcoded English today; the report form's labels and messages
come from `reports.*` in `packages/locales/src/translations/json/en.json` and
`pt-BR.json`. If you move the category labels to i18n, use those files and keep
the same wording (`nudity` is sexual; `sensitive` is violent or shocking).

## Report forms

- `packages/ui/src/components/report/form/ReportCreateForm.tsx` builds its
  options from `CreateReportRequestDto.category` and `sourceType`, so the new
  values arrive with the regenerated wrapper. Its default category is `spam`;
  that is fine for a new report. Check that the six categories are all offered
  and that the description of the selected one is one of the new descriptions
  (today the switch in `reportCategoryToDescription` only fills three).
- `packages/ui/src/components/captures/viewer/CaptureReportModal.tsx` hardcodes
  five categories. `ReportCaptureDto.category` now also has `nudity`, and the
  order is the server's (`spam`, `personal`, `nudity`, `spoiler`, `sensitive`,
  `other`); add the missing option and update the `sensitive` label to violent
  or shocking. The form can keep using `POST /v1/captures/:id/report`, which is
  unchanged.
- Capture comments have no report action today: `CaptureCommentRow` in
  `packages/ui/src/components/captures/viewer/CaptureViewerComments.tsx` only
  offers delete on your own comment. Add a report action next to it that posts
  to `POST /v1/report` with `sourceType: "capture_comment"` and the comment id
  as `sourceId`, reusing the same category list. Do not report your own
  comment (server 400). The reporter does not have to be the capture owner.

## Moderation notifications

The server sends `moderation.applied` at version 1 with:

- `preview.action`: `alert`, `suspension`, `ban`, `content_removed` (new,
  used when staff removed content and applied no user action).
- `preview.contentRemoved`: a boolean saying whether the outcome removed
  content. Optional, and absent on notifications written before this change.

For a removal without a sanction the preview looks like:

```json
{
    "text": "Moderation notice: content removed",
    "action": "content_removed",
    "contentRemoved": true,
    "reason": "optional plain text"
}
```

Rendering lives in `packages/ui/src/components/notifications/util/getNotificationContent.ts`,
case `"moderation.applied"` (shared by web and mobile). Today it picks the
title from `action` and always appends
`reports.messages.contentDeleted` ("The reported content may have been
deleted."). Change it to:

- Add a title for `content_removed` (for example "Content removed") to
  `notifications.moderation.*` in both locale files. Keep `alert` as the
  fallback for an unknown action, as the released clients do.
- Show the content-deleted text only when `contentRemoved === true`; show a
  "no content was removed" line when it is `false`; keep the reason and the
  appeal text.
- When `contentRemoved` is absent (old notifications already in the inbox), do
  not guess: keep today's rendering (title from `action`, the content-deleted
  text). That is exactly what those notifications said before the change.

The notification never contains reporter data, and the client must not add any.

## Deploy order and compatibility

Deploy the server first, then the admin app, then the other clients in any
order. The admin app cannot handle reports between the server deploy and its
own deploy: the old form sends `action` and `deleteReportedContent`, and the
old detail page reads the removed `targetReviewId`/`targetPostId`/… fields, so
it gets 400s and broken screens until it updates. Users can still file reports
the whole time.

What stays compatible for released apps:

- `POST /v1/captures/:id/report` keeps its path, body (`category`, `reason`),
  response (`{ "reported": true }`, HTTP 200) and accepted categories. Reports
  filed by older builds land in the same staff queue.
- `POST /v1/report` keeps its body and status codes; every category and source
  type an old client can send is still accepted. Old builds do not send
  `capture`/`capture_comment`, `spoiler`, `sensitive` or `other` through this
  route, and they do not need to.
- The moderation notification keeps its version and event type. Older clients
  ignore `content_removed` and `contentRemoved`; an unknown action falls back to
  the alert title, which is the right title for a removal.
- No report response is read by released mobile or web apps; only the admin app
  and the MCP tools read the staff routes.

Not in this change: hiding or restoring content, appeals, and notifying reporters of the outcome.
A profile is cleared in parts, never removed. Every removal is permanent.
