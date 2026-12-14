# Design

## Verified API facts (live, 2026-12-14)

Base `https://retroachievements.org/API/`, key in query param `y`, JSON responses.

| Call | Facts |
| --- | --- |
| `API_GetUserProfile.php?u=` | `u` accepts username or ULID. Returns `User`, `ULID`. Unknown user: HTTP 404 with body `[]`. Invalid length (not 2-20 characters): HTTP 422. |
| `API_GetUserCompletionProgress.php?u=&c=500&o=` | `{Count, Total, Results[]}` with `GameID, Title, ConsoleID, ConsoleName, MaxPossible, NumAwarded, NumAwardedHardcore, MostRecentAwardedDate` (ISO with offset). |
| `API_GetUserRecentlyPlayedGames.php?u=&c=50` | Array with `GameID, LastPlayed` (`YYYY-MM-DD HH:MM:SS`, UTC, confirmed against the ISO date of the same event). |
| `API_GetGameInfoAndUserProgress.php?g=&u=` | `UserTotalPlaytime` in seconds; `NumDistinctPlayers`; `Achievements` object keyed by ID, each with `ID, Title, Description, Points, BadgeName, NumAwarded, DateEarned?, DateEarnedHardcore?` (UTC, no offset). |
| `API_GetGameExtended.php?i=` | Same catalogue without user data. Unknown game: HTTP 200 with body `[]`. |
| Invalid key | HTTP 401. |
| Badges | `https://media.retroachievements.org/Badge/<BadgeName>.png` answers 200. |
| Rate limit | Cloudflare answers 429 (HTML body, no `Retry-After`) after about 15 calls at 4 calls/s. 40 consecutive calls at about 1.3 calls/s all succeed. |

PHP-style JSON: an empty `Achievements` may be `[]` instead of `{}`, and numbers may arrive as strings.

## Decisions

- **D1 Auth.** Public identifier with a server key, as PSN. `sourceUserId` is the ULID because usernames can change; every later call uses the ULID.
- **D2 Pacing.** All calls go through `cancellableProviderCall("retroachievements", ...)`, whose budget allows two concurrent calls globally. Each call holds its permit for at least 1500 ms, which bounds the whole system to about 1.3 calls/s without a new limiter.
- **D3 Errors.** 404 on the profile and 422 mean "user not found" (a 4xx for the client). 401/403 and a missing key mean the provider is unavailable because of our configuration: log an error without the key or the request URL. The key never reaches logs, errors or responses.
- **D4 Library.** One entry per completion-progress result. Titles containing `[Subset - ` are skipped everywhere (they are extra achievement sets of a game that is already listed). Consoles without an IGDB platform are skipped.
- **D5 Mapping.** No automatic mapping. Unmapped games are registered with their title and console name, and the daily AI job maps them permanently through the existing MCP tools. Until then a new user's unmapped games do not show up in the importer, as for any other provider.
- **D5a Platforms on the queue.** `unmapped_external_game.platforms` is a nullable `varchar(255)` with provider-reported names joined by `, ` (`Game Boy Advance`, `PS4, PS5`, `PC`). It is evidence to read, not a key, so there is no normalized table. A new value replaces the stored one and a missing value keeps it, as for `name`. Existing rows fill in on the next sync. The MCP list returns `platforms` per entry and per suggested game.
- **D6 Playtime.** It costs one call per game, so a run only fetches games without a stored row or played after the stored `lastPlayedDate`, most recently played first, at most 150 per run. The next refresh continues with the rest. A failure in the middle keeps what was already fetched.
- **D7 Achievements.** An achievement is obtained when `DateEarned` or `DateEarnedHardcore` exists; `obtainedAt` is `DateEarned`, else the hardcore date. Catalogue details expose `points` and `globalPercentage = NumAwarded / NumDistinctPlayers * 100`. A sync job uses one API call for both the catalogue and the unlocks. Jobs are queued from the playtime handler with a fingerprint of the progress counters, as in the other providers.
