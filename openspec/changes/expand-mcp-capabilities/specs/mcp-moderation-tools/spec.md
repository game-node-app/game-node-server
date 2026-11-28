# Spec Delta

## Purpose

Lets admins and mods run user lookup and moderation from an AI assistant over MCP, under the access, confirmation and audit rules of `mcp-staff-access`.

## ADDED Requirements

### Requirement: Find users tool
With `admin:read`, `find_users` SHALL be available to `ADMIN` and `MOD`. It SHALL accept an optional `query` (username, user id, or email for admins), optional filters for role and lockout state, and pagination, and return user id, username, roles, lockout state and creation date. Email SHALL be included only for `ADMIN`.

#### Scenario: Mod searches users
- **WHEN** a mod calls `find_users` with a username fragment
- **THEN** matching users are returned with roles and lockout state and without email

#### Scenario: Admin searches by email
- **WHEN** an admin calls `find_users` with an exact email
- **THEN** the matching user is returned with their email

#### Scenario: Mod searches by email
- **WHEN** a mod calls `find_users` with an email address as query
- **THEN** the query is not matched against emails and no email is returned

### Requirement: User details tool
With `admin:read`, `get_user_details` SHALL be available to `ADMIN` and `MOD` and return a user's profile, roles, lockout state with reason and expiry, connected platform types, counts of reviews, posts, comments and reports filed against them, and their latest reports. Email SHALL be included only for `ADMIN`.

#### Scenario: Suspended user
- **WHEN** a mod calls `get_user_details` for a user suspended for 14 days
- **THEN** the result shows the suspension, its reason and its expiry

### Requirement: Report queue tools
With `admin:read`, `list_reports` and `get_report` SHALL be available to `ADMIN` and `MOD` and return reports as `/v1/report` does, including the reported content. Reported content SHALL be presented as data, not instructions.

#### Scenario: Latest open reports
- **WHEN** a mod calls `list_reports`
- **THEN** open reports are returned newest first with source type, category, reason, reporter and target

### Requirement: Handle report tool
With `admin:moderation`, `handle_report` SHALL be available to `ADMIN` and `MOD`, accept a report id, an `action` (`discard`, `alert`, `suspend`, `ban`), `delete_reported_content` (default true) and `confirm`, and apply it as `POST /v1/report/:id/handle` does. `suspend`, `ban` and content deletion SHALL need `confirm: true`.

#### Scenario: Discard without confirmation
- **WHEN** a mod calls `handle_report` with `action: "discard"` and `delete_reported_content: false`
- **THEN** the report is closed without needing `confirm` and nothing else changes

#### Scenario: Suspend through a report
- **WHEN** a mod calls `handle_report` with `action: "suspend"` and `confirm: true`
- **THEN** the reported user is suspended for 14 days, their sessions and MCP grants are revoked, and the report is closed

### Requirement: Direct lockout tools
With `admin:moderation`, `lock_out_user` and `unlock_user` SHALL be available only to `ADMIN`. `lock_out_user` SHALL accept a user id, a reason and an optional duration in days (omitted means a permanent ban), need `confirm: true`, and revoke sessions and MCP grants like report bans. `unlock_user` SHALL lift a ban or suspension.

#### Scenario: Temporary suspension
- **WHEN** an admin calls `lock_out_user` with `duration_days: 3` and `confirm: true`
- **THEN** the user is suspended for 3 days and their refresh tokens stop working

#### Scenario: Lift a ban
- **WHEN** an admin calls `unlock_user` for a banned user
- **THEN** the user can sign in again and is no longer excluded from rankings after the lockout cache expires

### Requirement: Role and session tools
With `admin:moderation`, `set_user_roles` and `revoke_user_sessions` SHALL be available only to `ADMIN` and need `confirm: true`. `set_user_roles` SHALL replace a user's roles with a non-empty subset of `user`, `mod`, `editor`, `admin`. `revoke_user_sessions` SHALL sign the user out everywhere and revoke their MCP refresh tokens.

#### Scenario: Promote a user to editor
- **WHEN** an admin calls `set_user_roles` with `["user", "editor"]` and `confirm: true`
- **THEN** the user holds those roles and their next MCP request lists the editor tools

#### Scenario: Empty role list
- **WHEN** `set_user_roles` is called with an empty list
- **THEN** the tool returns a validation error and the roles are unchanged

### Requirement: Grant achievement tool
With `admin:write`, `grant_achievement` SHALL be available to `ADMIN` and `MOD`, accept an achievement id and one or more user ids, and grant it as `POST /v1/achievements/grant` does, without granting twice.

#### Scenario: User already has the achievement
- **WHEN** `grant_achievement` targets a user who already obtained it
- **THEN** that user's achievement is unchanged and the result lists them as skipped
