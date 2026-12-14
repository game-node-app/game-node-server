# Proposal

## Why

RetroAchievements is where emulator and retro-hardware players track progress. GameNode users cannot connect that account, so their retro library, achievements and playtime stay outside GameNode.

## What Changes

- Add a `retroachievements` provider with `authMode: "public_identifier"`, the same pattern as PSN: the user types a username and the server validates it with its own `RETROACHIEVEMENTS_API_KEY`. RetroAchievements has no OAuth. The stable ULID is stored as `sourceUserId` and the username as `sourceUsername`.
- Import games with progress (importer and importer watch), sync playtime, and sync achievements.
- Add the GameNode-only external category `RetroAchievements = 1003`. IGDB has no RetroAchievements IDs, so games enter the existing unmapped curation queue and are mapped by the daily AI curation job, as for the other providers.
- Store the platforms the provider reports on each unmapped entry, for every provider that knows them, and show them to curators next to the platforms of the suggested games. The same retro title often exists on several consoles as different catalog games.
- Expose points and rarity in the achievement DTO, and the new values in connection, importer, playtime and notification enums and in the MCP mapping tools.
- Out of scope: proof of account ownership (not offered by RetroAchievements, same limit as PSN), automatic title mapping (rejected: it would be a second, uncurated flow), hardcore/softcore distinction per unlock, subset games, leaderboards and user-supplied API keys.

## Capabilities

### New Capabilities

- `retroachievements-sync`: account validation, progress retrieval, playtime and achievement sync.

### Modified Capabilities

- `connection-provider-registry`: RetroAchievements discovery flags and shared matching.
- `unmapped-external-games`: register RetroAchievements games and keep the provider-reported platforms of every entry.
- `mcp-mapping-tools`: expose those platforms and the platforms of suggested games.

## Impact

- New `src/sync/retroachievements/`.
- New environment variable `RETROACHIEVEMENTS_API_KEY` (API and worker). Without it the server starts normally and the provider reports itself unavailable when used.
- Additive API enums; `server_swagger.json` is regenerated. One migration: a nullable `platforms` column on `unmapped_external_game`.
