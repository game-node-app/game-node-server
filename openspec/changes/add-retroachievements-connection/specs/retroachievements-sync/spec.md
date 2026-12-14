# Spec Delta

## ADDED Requirements

### Requirement: RetroAchievements account connection
The system SHALL connect a RetroAchievements account from a username, validated with the server API key, and SHALL store the ULID as the source user ID and the canonical username as the source username.

#### Scenario: Valid username
- **WHEN** a user submits an existing RetroAchievements username
- **THEN** the connection is stored with the account ULID and canonical username

#### Scenario: Unknown username
- **WHEN** a user submits a username that does not exist or has an invalid length
- **THEN** the request fails with a client error and no connection is stored

#### Scenario: Server key missing or rejected
- **WHEN** the server has no API key or RetroAchievements rejects it
- **THEN** the request fails, the server logs a configuration error, and neither the log nor the response contains the key

### Requirement: Paced RetroAchievements calls
All RetroAchievements calls SHALL go through the shared provider budget and SHALL hold their permit long enough to stay under the provider's rate limit.

#### Scenario: Large library
- **WHEN** a sync needs one call per game for many games
- **THEN** the calls are spread at no more than about 1.3 calls per second across processes

### Requirement: RetroAchievements library scope
The library SHALL contain the games with progress on a supported console, and SHALL leave out `[Subset - ...]` entries, which are extra achievement sets of another game.

#### Scenario: Subset
- **WHEN** the account progress contains a `[Subset - ...]` entry
- **THEN** it is neither listed nor registered as unmapped

### Requirement: RetroAchievements playtime and achievements
The system SHALL store playtime in seconds under the `retroachievements` source and the console's platform, and SHALL persist unlocked achievements with their UTC unlock date.

#### Scenario: Unchanged game
- **WHEN** a game was not played since its stored playtime and its progress did not change
- **THEN** no per-game call is made for it

#### Scenario: Softcore unlock
- **WHEN** an achievement was earned only in softcore
- **THEN** it counts as obtained at its softcore date
