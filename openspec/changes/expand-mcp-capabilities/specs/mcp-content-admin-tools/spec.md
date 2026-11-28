# Spec Delta

## Purpose

Lets admins and editors manage GameNode's curated content over MCP (guild events, rewards, emporium and bounties, achievements, awards, recap editions and external game mappings) under the access, confirmation and audit rules of `mcp-staff-access`.

## ADDED Requirements

### Requirement: Same rules as the admin routes
Each content administration tool SHALL accept the fields of the matching admin REST route, validate them with the same rules, and produce the same records and side effects, including status transitions and conflict errors. A validation or conflict failure SHALL return a tool error naming the field or state and change nothing.

#### Scenario: Publishing an archived bounty
- **WHEN** `manage_guild_bounty` is called with `action: "publish"` for an archived bounty
- **THEN** the tool returns the same conflict error as `POST /v1/guild/admin/bounties/:id/publish` and the bounty stays archived

### Requirement: Guild administration tools
With `admin:read`, `list_guild_admin_items` SHALL list guild events, rewards, emporium items or bounties by `kind`, and `get_guild_admin_item` SHALL return one event or bounty. With `admin:write`, `manage_guild_event` (`create`, `update`, `publish`, `archive`), `manage_guild_reward` and `manage_guild_emporium_item` (`create`, `update`) and `manage_guild_bounty` (`create`, `update`, `publish`, `archive`) SHALL be available to `ADMIN` and `EDITOR`.

#### Scenario: Editor creates and publishes an event
- **WHEN** an editor calls `manage_guild_event` with `action: "create"` and then `action: "publish"` for the new id
- **THEN** the event is published and appears on players' boards as an event created in the admin panel does

#### Scenario: Archiving keeps accepted contracts
- **WHEN** an editor archives a guild event with accepted contracts
- **THEN** the event is archived and the accepted contracts keep progressing

### Requirement: Achievement administration tools
With `admin:read`, `get_achievement_metrics`, `list_achievement_definitions` and `list_achievement_events` SHALL return the admin data, and with `admin:write`, `manage_achievement_definition` (`create`, `update`, `publish`, `archive`, `simulate`, `delete`) and `manage_achievement_event` (`create`, `update`, `publish`, `archive`, `delete`) SHALL be available to `ADMIN` and `EDITOR`. `delete` SHALL need `confirm: true`.

#### Scenario: Simulate a definition
- **WHEN** an editor calls `manage_achievement_definition` with `action: "simulate"`
- **THEN** the result reports the simulation as the admin route does and no achievement is granted

#### Scenario: Delete without confirmation
- **WHEN** `manage_achievement_event` is called with `action: "delete"` and no `confirm`
- **THEN** the event still exists and the result previews the deletion

### Requirement: Achievement code generation tool
With `admin:write`, `generate_achievement_codes` SHALL be available only to `ADMIN` and generate codes as `POST /v1/achievements/code/generate` does. The result SHALL contain the generated codes.

#### Scenario: Editor tries to generate codes
- **WHEN** an editor calls `generate_achievement_codes`
- **THEN** the call fails as an unknown tool and no code is created

### Requirement: Awards and recap administration tools
With `admin:write`, `create_awards_event`, `upsert_awards_category`, `add_awards_category_suggestion`, `remove_awards_category_suggestion` and `set_recap_edition` SHALL be available only to `ADMIN` and behave as `/v1/awards/admin` and `PUT /v1/recap/admin/editions/:year`. `remove_awards_category_suggestion` SHALL need `confirm: true`.

#### Scenario: Open a recap edition
- **WHEN** an admin calls `set_recap_edition` for a year with an open window
- **THEN** the edition window is saved and users' recap status reflects it

### Requirement: External game mapping administration tools
With `admin:write`, `submit_external_game_mapping` and `start_epic_namespace_fill` SHALL be available only to `ADMIN`. `submit_external_game_mapping` SHALL map a source id and category to a game like `POST /v1/game/external`, refuse when an IGDB mapping exists, and need `confirm: true` to replace a curated or agent mapping to another game. `start_epic_namespace_fill` SHALL queue the Epic fill job once.

#### Scenario: Replacing an existing curated mapping
- **WHEN** `submit_external_game_mapping` targets a source id already curated to another game without `confirm`
- **THEN** the mapping is unchanged and the result names the currently mapped game

#### Scenario: Fill already queued
- **WHEN** `start_epic_namespace_fill` is called while a fill job is queued or running
- **THEN** no second job is queued and the result states a fill is already in progress
