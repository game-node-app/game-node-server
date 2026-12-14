# Spec Delta

## ADDED Requirements

### Requirement: RetroAchievements provider discovery
`GET /v1/connections` SHALL list `retroachievements` with auth mode `public_identifier` and importer, importer-watch, playtime-import and achievement-import flags all true. Its library SHALL use the shared matching path with category `RetroAchievements` and the platform of each game's console.

#### Scenario: Client queries providers
- **WHEN** a client requests `GET /v1/connections`
- **THEN** `retroachievements` is listed with those capabilities and the icon name `retroachievements`
