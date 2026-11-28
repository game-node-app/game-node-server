# Spec Delta

## MODIFIED Requirements

### Requirement: GameNode scopes
The server SHALL define `games:read`, `library:read`, `library:write`, `reviews:write`, `posts:write`, `mappings:write`, `profile:read`, `profile:write`, `social:read`, `social:write`, `play:read`, `play:write`, `admin:read`, `admin:write`, `admin:moderation` and `blog:write`, alongside `openid`, `profile` and `offline_access`. Issued tokens SHALL carry only scopes the user approved. Holding `mappings:write` or any `admin:*` or `blog:write` scope SHALL NOT by itself grant access to any tool; the staff capabilities also require a staff role.

#### Scenario: User approves a subset
- **WHEN** a client requests `games:read posts:write` and the user approves
- **THEN** the issued access token's `scope` claim contains exactly the approved scopes

#### Scenario: Regular user approves the mappings scope
- **WHEN** a user without the `ADMIN` role approves a client requesting `mappings:write`
- **THEN** the token carries `mappings:write` and the user still cannot see or call any mapping tool

#### Scenario: Discovery lists the new scopes
- **WHEN** an MCP client requests `/.well-known/oauth-protected-resource/v1/mcp`
- **THEN** `scopes_supported` includes `social:write`, `play:read`, `admin:moderation` and `blog:write`

#### Scenario: Existing token keeps working
- **WHEN** a client holding a token issued before this change with `games:read library:write` calls `add_game_to_library`
- **THEN** the call succeeds without re-consent
