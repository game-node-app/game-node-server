# Spec Delta

## Purpose

Defines how admin, mod and editor tools are exposed over MCP: who can see and call them, which scopes they need, how high-impact actions are confirmed, and how every staff write is audited.

## ADDED Requirements

### Requirement: Staff tools mirror REST roles
Each staff tool SHALL declare the roles allowed to use it, equal to the roles the matching REST route requires unless its capability narrows them. A staff tool SHALL be listed and callable only when the token's user holds one of those roles at the time of the request. For other users `tools/list` SHALL omit it, and a call SHALL fail without changing data: with the scope refusal when the token lacks the tool's scope, otherwise as an unknown tool.

#### Scenario: Editor lists tools
- **WHEN** a user with only the `EDITOR` role sends `tools/list`
- **THEN** the guild, achievement and blog administration tools are listed, and the moderation and awards administration tools are not

#### Scenario: Mod calls an admin-only tool
- **WHEN** a user with only the `MOD` role calls `set_user_roles` with a token holding `admin:moderation`
- **THEN** the call fails as an unknown tool and no role changes

#### Scenario: Role removed while a token is valid
- **WHEN** an editor loses the `EDITOR` role and their client sends its next request with the same unexpired token
- **THEN** the editor tools are no longer listed or callable

### Requirement: Staff scopes
Staff read tools SHALL require `admin:read`; staff write tools SHALL require `admin:write`; lockout, role and session tools and report handling SHALL require `admin:moderation`; blog tools SHALL require `blog:write`. Holding a staff scope SHALL NOT by itself grant access to any tool. A call lacking the scope SHALL get HTTP 403 with an `insufficient_scope` challenge naming it.

#### Scenario: Regular user holds a staff scope
- **WHEN** a user without any staff role approves a client requesting `admin:write`
- **THEN** the token carries `admin:write` and no staff tool is listed or callable for that user

#### Scenario: Admin token without the moderation scope
- **WHEN** an admin's client whose token holds `admin:read admin:write` calls `lock_out_user`
- **THEN** the response is HTTP 403 with `insufficient_scope` and `scope="admin:moderation"`, and the user is not locked out

### Requirement: Confirmation for destructive staff actions
Staff tools that lock out users, change roles, revoke sessions, delete records or delete reported content SHALL be annotated `destructiveHint: true` and take a `confirm` boolean. Without `confirm: true` they SHALL change nothing and return a preview naming the target and the effect.

#### Scenario: Ban without confirmation
- **WHEN** an admin's client calls `lock_out_user` for a user without `confirm`
- **THEN** the user is not locked out and the result names the user and states that a permanent ban will follow with `confirm: true`

#### Scenario: Confirmed ban
- **WHEN** the same call is repeated with `confirm: true`
- **THEN** the user is banned with the same effects as a ban from the admin panel

### Requirement: Staff self-protection
Staff tools SHALL refuse, without changing data, to change the acting user's own roles, lock out the acting user, or handle a report the acting user filed or that targets the acting user's content.

#### Scenario: Admin removes own admin role
- **WHEN** an admin calls `set_user_roles` for their own user id with `confirm: true`
- **THEN** the tool returns an error and the admin's roles are unchanged

### Requirement: Staff write audit log
Every staff write tool call that passes validation SHALL record the time, acting user id, OAuth client id, tool name, target identifier, a size-capped copy of the input with secrets removed and binary data replaced by its size and SHA-256, and whether it succeeded. Previews and refused calls SHALL be recorded as not applied. Records SHALL NOT be changeable through MCP.

#### Scenario: Admin bans a user through MCP
- **WHEN** an admin's client bans a user with `confirm: true`
- **THEN** an audit record names the admin, the client id, `lock_out_user`, the banned user id and success

#### Scenario: Large blog body
- **WHEN** an editor saves a translation whose content is larger than the audit input cap
- **THEN** the audit record keeps a truncated input and the write still succeeds

#### Scenario: Image uploaded as base64
- **WHEN** an editor uploads an image with `data_base64`
- **THEN** the audit record holds the data's size and SHA-256 and not the data

### Requirement: Staff tools follow write restrictions
Staff write tools SHALL be refused for suspended or banned users like user write tools, and SHALL NOT be rate limited beyond the endpoint's global limit so staff can process batches.

#### Scenario: Editor processes a batch
- **WHEN** an editor's agent updates 20 guild bounties within 60 seconds
- **THEN** every call is processed and none returns a rate-limit error
