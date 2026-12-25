# RetroAchievements Lookup Specification

## Purpose

Lets GameNode Desktop recognise game files on the user's computer and show the progress of one game, without an API key in the app and without sending hashes of the user's files to the server.

## Requirements

### Requirement: Hash table of a console
The system SHALL serve, to signed-in users, the RetroAchievements games of one console that have achievements, with their id, title and file hashes, and SHALL leave out subsets. It SHALL read the table of a console from RetroAchievements at most once a day and only after a request for it. The order SHALL be stable, so an unchanged table answers a conditional request with 304.

#### Scenario: Unchanged table
- **WHEN** a client repeats the request with the `ETag` that it has and the table is the same
- **THEN** the answer is 304 without the table

#### Scenario: RetroAchievements does not answer
- **WHEN** the table is older than a day and the refresh fails
- **THEN** the older table is served, and RetroAchievements is not asked again for 15 minutes

#### Scenario: Unknown console
- **WHEN** the console is not one of the mapped RetroAchievements consoles
- **THEN** the answer is 404 and RetroAchievements is not asked

### Requirement: Progress of one game
The system SHALL serve the achievements of one RetroAchievements game for the account that the signed-in user connected, with the identity of that account. It SHALL use the shared provider budget, share an answer for a minute, and SHALL NOT need a match with the game catalog.

#### Scenario: No connection
- **WHEN** the user has no RetroAchievements connection
- **THEN** the answer is 409 with `code: "not_connected"` and RetroAchievements is not asked

#### Scenario: Busy queue
- **WHEN** the request waits longer than 20 seconds, or RetroAchievements throttles
- **THEN** the answer is 429 with `Retry-After`

#### Scenario: Game without achievements
- **WHEN** the game exists and has no achievements
- **THEN** the answer is 200 with an empty list
