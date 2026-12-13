# Tasks

## 1. Data model

- [x] 1.1 Extend `ReportSourceType` (`capture`, `capture_comment`) and `ReportCategory` (`spoiler`, `sensitive`, `other`), and replace `ReportHandleAction` with the content and user action enums. Update the `Report` entity per design decisions 1 and 7, and remove `CaptureReport` and `CaptureReportCategory` with their module, service and spec references. Verify `bun run test:typecheck` reports errors only in code rewritten by groups 2 to 4.
- [x] 1.2 Write the migration per design.md "Migration Plan". Add an integration test that seeds open, dismissed and sanctioned reports, one report whose content was deleted and two capture reports, then checks `targetId`, decisions, the capture rows with snapshot and original date, a rerun of `up`, and `down`. Verify it and `migration-chain.integration.spec.ts` pass.

## 2. Removal inside a caller's transaction

- [x] 2.1 Add the optional `EntityManager` to `ReviewsService.delete`, `PostsService.delete` and `CommentService.delete`. Verify with an integration test that each deletion rolls back with an outer transaction, and that their existing specs pass.
- [x] 2.2 Split `CapturesService.remove` into row deletion and after-commit cleanup, and add capture comment removal that updates `commentsCount` on the given manager. Verify with tests that storage is untouched when the outer transaction rolls back and deleted once after commit, and that existing capture specs pass.

## 3. Reporting

- [x] 3.1 Add the handler record with `find` and `remove` for every source type (design decision 2). Verify with tests that each type returns the right author and snapshot, including `gameId` and `rootId` for comments, and that a missing target returns null.
- [x] 3.2 Rewrite `ReportService.create` on the handlers: snapshot, 404 for a missing or hidden target, 400 for own content, and no second open report by the same user. Verify with tests for the scenarios of "Report targets are validated" and "Repeated reports by one user are stored once".
- [x] 3.3 Move `POST captures/:id/report` to a controller in `src/report` that calls `ReportService.create`. Verify with a controller test that path, body and `{ "reported": true }` are unchanged and that the report is in the queue.

## 4. Staff queue and decisions

- [x] 4.1 Return one entry per target with its report count from `GET /v1/report`, and the snapshot, content existence, decision and sibling reports from `GET /v1/report/:id`, with response DTOs. Verify with an integration test covering three reports on one post, open and closed entries of the same target, and pagination totals.
- [x] 4.2 Extend the `moderation.applied` payload, its validation and its projection with `content_removed` and `contentRemoved` (design decision 6). Verify with tests that events without `contentRemoved` are still accepted and that no reporter data reaches the preview.
- [x] 4.3 Rewrite `ReportService.handle` with required `contentAction` and `userAction`: checks before the lockout, removal through the handlers, closing every open report on the target, and one notification unless dismissed. Verify by updating `report.service.integration.spec.ts` to cover every decision scenario, including rollback and retry, `remove` on a profile, a ban by a mod, already deleted content and two concurrent decisions.

## 5. MCP tools

- [x] 5.1 Update `list_reports`, `get_report` and `handle_report` to the new contract, reading content from the snapshot instead of `reportedContent`. Show the number of open reports in the preview and keep the refusal of staff's own reports. Verify with `moderation.tools.spec.ts`.
- [x] 5.2 Update the `report_content` description and confirm it accepts the new source types and categories. Verify with `profile-social.tools.spec.ts`.

## 6. Client hand-off

- [x] 6.1 Regenerate `server_swagger.json` and verify the diff contains only report and capture-report changes.
- [x] 6.2 Write `handoff-clients.md` for `game-node-clients`: the HTTP contract; admin queue, detail and two-choice form; links built from the snapshot, replacing `getSourceUrl`, which uses wrong ids for activity and post comments; labels for the new categories; a report action on capture comments; and `contentRemoved` in the moderation notification. Verify every field and enum in it against `server_swagger.json`.

## 7. Integration checks

- [ ] 7.1 Run `bun run test`, `bun run test:integration`, `bun run test:typecheck` and `bun run lint`. Verify all pass.

## Workflow follow-up

- Archive `expand-mcp-capabilities` before this change, because the MCP deltas here modify requirements it introduces.
- After the deploy, confirm with read-only queries that the production capture reports are in `report`, then have staff review them.
- Deploy the admin app from `game-node-clients` right after the server.
