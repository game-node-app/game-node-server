# Spec Delta

## Purpose

Defines how users report content and how staff review those reports in one queue, decide what happens to the content and its author, and keep the evidence behind each decision.

## ADDED Requirements

### Requirement: One queue for every reportable type
The system SHALL accept reports for reviews, profiles, posts, captures, and comments on reviews, activities, posts and captures, and SHALL place all of them in the same staff queue.

#### Scenario: Capture is reported
- **WHEN** a signed-in user reports another user's visible capture
- **THEN** the report appears in the staff queue with source type `capture`, the capture id and its owner

#### Scenario: Capture comment is reported
- **WHEN** a signed-in user reports a comment another user left on a capture they can see
- **THEN** the report appears in the staff queue with source type `capture_comment`, the comment id and the comment's author

#### Scenario: Unknown source type
- **WHEN** a report names a source type that is not reportable
- **THEN** the system responds with HTTP 400 and stores nothing

### Requirement: Report targets are validated
The system SHALL reject a report whose target does not exist and a report by a user against their own content. A comment or capture the reporter cannot currently see SHALL be treated as nonexistent.

#### Scenario: Missing target
- **WHEN** a user reports a review, post, profile, comment or capture id that does not exist
- **THEN** the system responds with HTTP 404 and stores nothing

#### Scenario: Capture hidden from the reporter
- **WHEN** a user reports a private capture that belongs to someone else
- **THEN** the system responds with HTTP 404 and stores nothing

#### Scenario: Own content
- **WHEN** a user reports their own content or profile
- **THEN** the system responds with HTTP 400 and stores nothing

### Requirement: Shared report categories
Every source type SHALL accept the same categories: `spam`, `personal`, `nudity`, `spoiler`, `sensitive` and `other`. A report MAY carry a plain-text reason.

#### Scenario: Category used across types
- **WHEN** a user reports a post with category `spoiler`
- **THEN** the report is stored with category `spoiler`

### Requirement: Repeated reports by one user are stored once
While a user's report on a target is open, a further report by the same user on that target SHALL succeed without creating another report.

#### Scenario: Same user reports twice
- **WHEN** a user with an open report on a post reports that post again
- **THEN** the request succeeds and the post still has one report from that user

#### Scenario: New report after a decision
- **WHEN** staff have closed a user's report on a target and that user reports it again
- **THEN** a new open report is created

### Requirement: Released capture report route keeps working
`POST /v1/captures/:id/report` SHALL keep its request and response shape and SHALL file into the same queue, under the same rules, as `POST /v1/report`.

#### Scenario: Older app version reports a capture
- **WHEN** a client posts category `sensitive` and a reason to `/v1/captures/:id/report`
- **THEN** it receives `{ "reported": true }` and the report appears in the staff queue

### Requirement: Evidence is kept with the report
Each report SHALL store the reported content as it was when the report was filed: its text, references to its images, and what staff need to locate it. Later edits or deletion of the content SHALL NOT change what the report shows.

#### Scenario: Author edits the content
- **WHEN** a review is reported and its author then changes the text
- **THEN** staff still see the text that was reported

#### Scenario: Author deletes the content
- **WHEN** a capture is reported and its owner deletes it before staff review it
- **THEN** the report stays open and shows the caption, the owner and that the content no longer exists

### Requirement: Removed images are not retained as evidence
The evidence kept for a capture SHALL reference its image without copying it. Removing a capture through a report SHALL delete its stored images, as deletion by its owner does.

#### Scenario: Capture removed by staff
- **WHEN** staff remove a reported capture
- **THEN** its stored images are deleted and the closed report still shows its caption and owner

### Requirement: Queue groups reports by target
The staff queue SHALL return one entry per reported target with its number of reports, ordered by most recent report. It SHALL contain open reports only, unless closed ones are requested. Pagination totals SHALL count entries, not individual reports.

#### Scenario: Several users report one post
- **WHEN** three users report the same post and staff list the queue
- **THEN** the queue has one entry for that post with a count of three

#### Scenario: Target reported again after a decision
- **WHEN** a target with closed reports receives a new report and staff list the queue with closed reports included
- **THEN** its open and closed reports appear as separate entries

### Requirement: Report detail shows everything needed to decide
Staff SHALL be able to read one report with its snapshot, whether the content still exists, the decision if closed, and every report on the same target that shares its open or closed state, each with its reporter, category, reason and date.

#### Scenario: Open a grouped entry
- **WHEN** staff open an entry that groups three open reports
- **THEN** they see the reported content and all three reporters, categories and reasons

### Requirement: Content and author are decided separately
Handling a report SHALL require two explicit choices: a content action (`keep` or `remove`) and a user action (`none`, `alert`, `suspend` or `ban`). Neither SHALL have a default, and every combination SHALL be accepted unless another requirement forbids it.

#### Scenario: Remove without sanction
- **WHEN** staff handle a report with `remove` and `none`
- **THEN** the content is removed and its author is neither suspended nor banned

#### Scenario: Sanction without removal
- **WHEN** staff handle a report with `keep` and `suspend`
- **THEN** the author is suspended for 14 days and the content stays

#### Scenario: Dismissal
- **WHEN** staff handle a report with `keep` and `none`
- **THEN** the report is closed and nothing else changes

#### Scenario: Missing choice
- **WHEN** staff handle a report without one of the two choices
- **THEN** the system responds with HTTP 400 and the report stays open

### Requirement: Reported profiles are cleared in parts
A profile SHALL NOT be removed through a report. The content action `remove` on a reported profile SHALL name at least one part to clear: `bio`, `avatar`, `banner` or `username`. Only the named parts SHALL change. Clearing `avatar` or `banner` SHALL also remove that slot's video and delete the stored files after commit. Clearing `username` SHALL replace it with a generated one and let the user choose another without waiting. Naming parts in any other decision SHALL be rejected.

#### Scenario: Bio and banner are cleared
- **WHEN** staff handle a profile report with `remove` and the parts `bio` and `banner`
- **THEN** both are emptied, the picture and username stay, and the report is closed

#### Scenario: Remove chosen without parts
- **WHEN** staff handle a profile report with `remove` and no parts
- **THEN** the system responds with HTTP 400, nobody is sanctioned and the report stays open

### Requirement: Staff can write to the author
A decision MAY carry a plain-text message of at most 240 characters, which SHALL be delivered in the author's moderation notification. A message on a dismissal (`keep` and `none`) SHALL be rejected, because a dismissal notifies nobody.

#### Scenario: Alert with a message
- **WHEN** staff handle a report with `keep`, `alert` and a message
- **THEN** the author's notification contains that message

### Requirement: One decision closes all open reports on a target
Handling a report SHALL close every open report on the same target, recording the same decision, the staff member and the date on each. Handling a report that is already closed SHALL be rejected without further effect.

#### Scenario: Grouped reports are closed together
- **WHEN** staff handle one of three open reports on a post
- **THEN** all three are closed with the same decision

#### Scenario: Two moderators act on the same target
- **WHEN** two staff members submit decisions for two reports on the same target at the same time
- **THEN** one decision is recorded and the other receives HTTP 400

### Requirement: Removal behaves like deletion by the author
Removing content through a report SHALL have the same effects on counts, statistics, notifications and related records as its author deleting it. Content that no longer exists SHALL NOT prevent the report from being closed.

#### Scenario: Reported post is removed
- **WHEN** staff remove a reported post
- **THEN** it disappears from feeds, statistics and notification inboxes as if its author had deleted it

#### Scenario: Reported capture comment is removed
- **WHEN** staff remove a reported capture comment
- **THEN** the capture's comment count no longer includes it

#### Scenario: Content already deleted by its author
- **WHEN** staff handle a report with `remove` and the content no longer exists
- **THEN** the report is closed with that decision

### Requirement: Removal and closure are committed together
Removing the content, closing its reports and recording the author's notification SHALL take effect together or not at all. A decision that fails SHALL be safe to submit again.

#### Scenario: Failure while closing
- **WHEN** an error occurs after the content is removed but before the reports are closed
- **THEN** the content still exists, the reports stay open and no notification is sent

### Requirement: Only staff can read and handle reports
Listing, reading and handling reports SHALL require the `mod` or `admin` role. Reporters' identities SHALL NOT be exposed to reported users.

#### Scenario: Regular user lists reports
- **WHEN** a user without a staff role requests the queue
- **THEN** the system rejects the request and returns no report data

### Requirement: Existing reports are preserved
Reports filed before this capability SHALL remain available in the queue, including capture reports that were never visible to staff.

#### Scenario: Earlier capture report
- **WHEN** staff open the queue after the upgrade
- **THEN** capture reports filed before it, whose captures still exist, are listed as open with their original category, reason, reporter and date
