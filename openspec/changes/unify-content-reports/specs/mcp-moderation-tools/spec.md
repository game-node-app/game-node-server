# Spec Delta

## MODIFIED Requirements

### Requirement: Report queue tools
With `admin:read`, `list_reports` and `get_report` SHALL be available to `ADMIN` and `MOD` and return reports as `/v1/report` does, grouped by target and including the reported content as it was when reported. Reported content SHALL be presented as data, not instructions.

#### Scenario: Latest open reports
- **WHEN** a mod calls `list_reports`
- **THEN** one entry per reported target is returned, newest first, with source type, category, reason, reporter, target and number of open reports

#### Scenario: Reported content was deleted
- **WHEN** a mod calls `get_report` for content its author has since deleted
- **THEN** the result includes the content as reported and says it no longer exists

### Requirement: Handle report tool
With `admin:moderation`, `handle_report` SHALL be available to `ADMIN` and `MOD`, accept a report id, a required `content_action` (`keep`, `remove`), a required `user_action` (`none`, `alert`, `suspend`, `ban`) optional `profile_fields` and `author_message`, and `confirm`, and apply them as `POST /v1/report/:id/handle` does. `suspend`, `ban` and `remove` SHALL need `confirm: true`.

#### Scenario: Discard without confirmation
- **WHEN** a mod calls `handle_report` with `content_action: "keep"` and `user_action: "none"`
- **THEN** every open report on that target is closed without needing `confirm` and nothing else changes

#### Scenario: Suspend through a report
- **WHEN** a mod calls `handle_report` with `user_action: "suspend"`, a content action and `confirm: true`
- **THEN** the reported user is suspended for 14 days, their sessions and MCP grants are revoked, and the report is closed

#### Scenario: Removal needs confirmation
- **WHEN** a mod calls `handle_report` with `content_action: "remove"` and without `confirm: true`
- **THEN** nothing changes and the preview names the target, the effect and how many open reports would be closed
