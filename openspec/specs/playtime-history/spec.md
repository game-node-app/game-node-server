# Playtime History Specification

## Purpose

Maintains consistent observed cumulative playtime and honest period estimates while avoiding redundant database work and polling-dependent session statistics.

## Requirements

### Requirement: Atomic cumulative observations
The system SHALL persist a changed playtime observation and its current aggregate consistently, distinguish observation time from provider played dates, and avoid duplicate history observations when identical work is retried.

#### Scenario: Current-row update fails
- **WHEN** persistence fails between preparing a history observation and updating the current playtime row
- **THEN** the attempt leaves no committed partial pair and a retry does not duplicate the observation

#### Scenario: Identical successful observations
- **WHEN** the same unchanged cumulative values are observed repeatedly
- **THEN** no redundant changed-history entry is created

### Requirement: Provider stream identity and aliases
The system SHALL track playtime by stable provider counter identity `(profileUserId, source, streamKey)` with per-platform/counter aliases, rather than by local game or platform rows alone. A stream MAY sum into a local game and MAY move its `gameId` or canonical `platformId` without becoming a new counter. Different sources SHALL remain independent additive streams even for the same local game, except `desktop` and `retroachievements` on one platform, of which only one counts. Within one source, independent counters SHALL be additive; a copied or continued history of the same counter SHALL share one logical stream and count only incremental growth per alias, never duplicate lifetime. Mirrored updates to multiple aliases at the same total SHALL count once. When continuation versus independent history is ambiguous, the conservative baseline SHALL prefer not summing duplicate history. The current `user_playtime` projection SHALL represent active streams, and a transferred stream SHALL keep only its new canonical platform row current while retaining prior history. For the `desktop` source, a known stream that changes its canonical `(gameId, platformId)` SHALL move its `user_playtime_history` rows to the new key with their `createdAt`, totals and dates unchanged only when all hold: the old key has no stream state left (withdrawn zero streams included); every stream leaving the old key in that request goes to one new key; no `desktop` history exists yet at the new key; and `retroachievements` has no time at the old or new key. Otherwise the history SHALL stay where it was. When two old keys move to the same new key in one request, only the first moves; the second finds history and stays. Store sources SHALL keep their history where it was. Moved rows SHALL keep the game they were recorded for in `observedGameId`, set once so the first game survives later moves, while new rows at the new key leave it NULL. Guild playtime objectives SHALL attribute increments and days to `COALESCE(observedGameId, gameId)`; summaries, recaps, awards and journal SHALL use the present `gameId`.

#### Scenario: Desktop stream rematch
- **WHEN** a desktop stream moves to another game or platform and every desktop rematch condition holds
- **THEN** its history rows move to the new key with their `createdAt`, totals and dates unchanged, while a store source or any failed condition leaves history where it was

#### Scenario: Moved desktop history attribution
- **WHEN** a desktop series is rematched to another game, is moved again, or grows after the move
- **THEN** moved rows keep the first game in `observedGameId`, guild playtime objectives credit their time to that game, and summaries credit the present game while new growth belongs to the new game

#### Scenario: Same game across different sources
- **WHEN** the same local game has playtime from PSN and Xbox
- **THEN** both source streams remain additive and the game total is their sum

#### Scenario: Newly mapped Steam app with historical playtime
- **WHEN** a Steam app is newly mapped into a local game that already has history
- **THEN** the new stream establishes its baseline without creating a period delta or Wrapped playtime

#### Scenario: Nintendo title continued on another generation
- **WHEN** the same Nintendo title id reports copied/continued history on Switch and Switch 2 with the same start date or overlapping history
- **THEN** the records consolidate into one logical stream with per-platform aliases, only real growth counts, the current projection has only the canonical platform, and prior platform history remains without double counting

#### Scenario: Nintendo title with independent generation histories
- **WHEN** the same title id reports clearly different start dates and non-overlapping histories on two platforms
- **THEN** the platform histories remain additive independent streams

#### Scenario: Mirrored alias updates
- **WHEN** two aliases of one stream are updated to the same new total
- **THEN** the increment is counted once rather than once per alias

#### Scenario: Independent alias growth after a shared baseline
- **WHEN** two aliases of one stream start from the same saved total and later grow independently
- **THEN** each alias's new increment is counted from its own checkpoint, without treating the absolute totals as independent lifetimes

#### Scenario: Xbox preferred platform change
- **WHEN** the preferred Xbox device changes for the same title id
- **THEN** the stream platform moves without restarting lifetime, duplicating history, or counting the baseline as a session

#### Scenario: PSN multiple titles and cross-generation copies
- **WHEN** multiple PSN title ids map to one concept and platform
- **THEN** independent title streams sum instead of overwriting; overlapping cross-generation copies consolidate without double counting

#### Scenario: Alternate platforms of one stream
- **WHEN** a stream alternates activity between its platform aliases
- **THEN** each alias keeps its own checkpoint and only newly observed increments enter the logical stream once

### Requirement: Mapping and platform changes do not create period playtime
The system SHALL persist history as the cumulative attributed total of each local series `(profileUserId, gameId, source, platformId)` without adding a second trusted-seconds column. Stream growth SHALL produce a delta row whose total equals the series' last attributed history total plus the sum of stream deltas; zero-delta observations, mapping jumps, consolidation, corrections down, and removed streams SHALL NOT write a delta row. When a known stream arrives at a new local series with real growth, persistence SHALL write a zero baseline row followed by the delta row in the same observation so first-observation spreading cannot see the old lifetime. A desktop history series moved by a rematch under Provider stream identity and aliases is the same series at its new key, so growth in the same observation SHALL append to the moved series instead. Stream state SHALL update on corrections down without negative period values, and retained/removed streams SHALL NOT recreate false growth if they return. Legacy history rows SHALL remain readable without automatic regeneration.

#### Scenario: Mapping change into a game with history
- **WHEN** an external title starts mapping into a local game that already has history
- **THEN** its lifetime updates the baseline/current projection as applicable but creates neither a period delta nor a recap jump

#### Scenario: Known stream moves to another platform or game with real growth
- **WHEN** a stream already seen on another platform/game reports a new total with a positive increment
- **THEN** the new local series records a zero baseline row and a delta row for the real increment, while the old series keeps its past history and loses only its current projection row, except a moved desktop history series which appends the delta to its moved rows

#### Scenario: Zero-delta platform move
- **WHEN** a known stream changes platform with the same total
- **THEN** no history delta or new session is created

#### Scenario: Stream removed while another grows
- **WHEN** one stream disappears from a game while another stream grows so the aggregate total stays equal
- **THEN** the growing stream's positive delta is still counted and the removed stream's state is retained without creating growth

#### Scenario: Cumulative correction down
- **WHEN** a provider reports a lower cumulative total
- **THEN** the alias baseline updates downward with zero delta and later growth counts from the corrected baseline

### Requirement: Period estimates include a baseline and first-observation spreads
Period playtime SHALL use the latest trusted observation at or before the period start and non-negative increments through its end. An increment SHALL be attributed to its ending observation for existing period responses and documented as an estimate. A first-ever cumulative sample SHALL NOT be invented as historical playtime. The first persisted observation for a playtime identity SHALL instead be spread uniformly over an interval, counting only its overlap with the period, when that interval is known: for Steam with a provider recent total, the recent total over the 14 days before the observation; for an observation with a provider first-played date (PSN, Nintendo), the lifetime total from that date to the earlier of its last-played date and the observation; for Xbox, the lifetime total from the user's previous Xbox sync to the earlier of its last-played date and the observation, only when an earlier Xbox sync exists, the last-played date is not before it, and the game has no earlier Xbox observation on another platform. For Steam, once a first-played date of the game is known, also when it arrives after that observation, the lifetime total without the recent part SHALL be spread from that date to the last play before the observation; a first observation of the Steam sync without a date of its own ends that interval at the start of its 14 recent days. Any other first observation, including Epic Games and GOG, SHALL contribute zero. An empty interval SHALL attribute the whole amount to its end. Overlap SHALL round the cumulative weight at both period edges so adjacent windows conserve the estimate. Negative or invalid recent time SHALL contribute zero, and recent time SHALL be capped to the non-negative lifetime total. Read-time estimates SHALL NOT create synthetic history, sessions, migrations, or daily calendars, and SHALL disclose that the uniform spread is a provider-window approximation rather than exact play dates. Summary period responses SHALL expose the first-observation part additively while keeping it included in the window total.

#### Scenario: One observation inside the period
- **WHEN** the baseline is 100 seconds before the period and one later observation is 160 seconds inside it
- **THEN** the period contains an estimated 60 seconds rather than zero

#### Scenario: First-ever lifetime sample
- **WHEN** the first known observation reports 160 lifetime seconds without a trusted prior baseline and no provider recent total
- **THEN** that sample establishes a baseline without asserting that all 160 seconds were played during the period

#### Scenario: First Steam observation inside a rolling window
- **WHEN** the first Steam observation reports 50,400 recent seconds 2 days before the end of a 7-day window
- **THEN** the window includes 18,000 seconds, the 5 of 14 recent days that overlap it

#### Scenario: First Steam observation after the window end
- **WHEN** the first Steam observation ends after a previous window's end but its 14-day recent interval still overlaps that window
- **THEN** the previous window includes its rounded overlap instead of losing the estimate because the observation itself is outside the window

#### Scenario: First sample with a provider first-played date
- **WHEN** a Nintendo game's first observation reports 7,200 lifetime seconds first played and last played inside a 7-day window
- **THEN** the window includes all 7,200 seconds as estimated playtime

#### Scenario: Steam time from before the connection
- **WHEN** the first Steam observation had 276,600 lifetime seconds and no recent time, and the desktop later submits the same total with a first-played date in March
- **THEN** a period that holds March to 14 days before that observation includes all 276,600 seconds as estimated playtime, and the 14 days before it include none

#### Scenario: Xbox game new to a syncing connection
- **WHEN** an Xbox game first appears after an earlier Xbox sync of the same user, with no earlier observation on another platform and a last-played date after that sync
- **THEN** its lifetime total is spread from the earlier sync to its last-played date

#### Scenario: First sample without a known interval
- **WHEN** the first observation is an initial Xbox import, or any Epic Games, GOG or other identity without a provider first-played date
- **THEN** it contributes zero period playtime

#### Scenario: Invalid or inflated first Steam recent total
- **WHEN** the first Steam observation reports negative recent time or more recent time than its non-negative lifetime total
- **THEN** negative recent contributes zero and recent is capped to the lifetime total

#### Scenario: Adjacent windows conserve the estimate
- **WHEN** one first Steam observation overlaps two adjacent windows
- **THEN** their rounded contributions sum to the rounded contribution of the combined window without double counting

#### Scenario: Provider cumulative correction
- **WHEN** cumulative totals change from 100 to 80 and later to 90
- **THEN** the correction starts a new baseline and subsequent growth contributes 10 seconds without a negative or inflated period value

### Requirement: Rolling totals expire without new play
The system SHALL recalculate derived recent playtime as the observation window advances, even when cumulative provider values are unchanged. Provider-supplied recent totals SHALL retain their documented platform semantics.

#### Scenario: Last observed play leaves the recent window
- **WHEN** a game's last counted increment falls outside the rolling 14-day window and no new play is observed
- **THEN** its derived recent playtime expires rather than remaining frozen behind an unchanged checksum

#### Scenario: Old checksum match
- **WHEN** unchanged current values were last checked more than 14 days ago
- **THEN** the record is not incorrectly classified as updated within the last 14 days

#### Scenario: Xbox statistics are absent for an existing game
- **WHEN** a complete Xbox library still contains a mapped game but its MinutesPlayed statistics are missing or have no value
- **THEN** existing cumulative totals, played dates, and play count are preserved while derived recent time is recalculated
- **AND** absent statistics create neither an invented zero cumulative total nor a new history observation

### Requirement: Polling-independent play counts
The system SHALL preserve authoritative provider play counts and SHALL NOT infer new sessions solely from cumulative changes detected by polling. Existing inferred counts SHALL remain preserved unless an authoritative replacement is available.

#### Scenario: Same playtime with different refresh frequencies
- **WHEN** otherwise identical Steam or Xbox histories are refreshed once or four times per day
- **THEN** refresh count does not increase totalPlayCount

#### Scenario: Authoritative PSN count
- **WHEN** PSN provides a valid play count
- **THEN** the imported value is preserved independently of scheduler cadence

### Requirement: Bounded local reads per refresh
The system SHALL batch existing playtime lookups and reuse one consistent period window for derived recent calculations, without performing a full-user history aggregation separately for every game.

#### Scenario: Multi-game PSN or Xbox import
- **WHEN** a connection refresh imports many games for the same source and platform
- **THEN** existing state and recent-period aggregates are retrieved in bounded batches and reused across the games

### Requirement: Preserve legacy history and manual validation
The system SHALL preserve existing history rows and enforce validation of manually submitted playtime. It SHALL disclose the precision limits of legacy observations and SHALL NOT manufacture missing sessions or exact dates during migration.

#### Scenario: Migration of legacy inferred history
- **WHEN** existing observations lack reliable observation timestamps
- **THEN** migration preserves their data and documents the estimation limit rather than rewriting them into invented exact sessions

### Requirement: Validated manual submissions
Manual HTTP submissions SHALL require positive safe-integer game/platform IDs, a supported UserPlaytimeSource value other than `desktop`, and integer seconds from 0 through 2,147,483,647. Played dates MAY be absent or null; supplied dates SHALL be valid. The persisted user identity SHALL come from the authenticated session.

#### Scenario: Manual submission
- **WHEN** a user submits invalid playtime through an existing manual endpoint
- **THEN** the endpoint rejects the request with HTTP 400 before persistence, while unauthenticated submissions remain unauthorized


#### Scenario: Optional date and authenticated ownership
- **WHEN** an authenticated user submits valid playtime with an absent or null played date and includes another user identity in the body
- **THEN** persistence accepts the date and uses only the authenticated session identity

### Requirement: Submitted store totals join the store sync
A submitted total of a store that the server also syncs SHALL count as an observation of the same counter. Only growth over the current total SHALL become period playtime, also when history and the current total differ. For a game with one store id, the next sync SHALL NOT count the submitted growth again. A submitted last-played date SHALL replace a later one that the server only guessed. A submission without a first-played date SHALL keep the known one.

#### Scenario: Desktop and sync see the same session
- **WHEN** the desktop submits 5,400 seconds after a sync saw 3,600, and the next sync also reads 5,400
- **THEN** the period has 1,800 seconds and the last-played date is the submitted one

#### Scenario: Only dates are new
- **WHEN** a submission repeats the current total and adds played dates to a game whose history is lower than its current total
- **THEN** no increment is created

### Requirement: Emulated time counts once
GameNode Desktop and RetroAchievements both measure an emulated game. For the same user, game and platform the system SHALL count only the larger total of the sources `desktop` and `retroachievements`, and `retroachievements` when they are equal. This SHALL be settled when playtime is written: only the source that counts SHALL have a current row, history SHALL grow only by the growth of the larger total, and readers SHALL need no rule of their own. The raw totals of both sources SHALL stay stored, so that the other source counts again after a correction, a withdrawal or a move to another game.

#### Scenario: Both sources measured a game
- **WHEN** the desktop total is 12 hours and the RetroAchievements total is 10 hours for one game and platform
- **THEN** only the row of the desktop is current with 12 hours, whichever arrived first

#### Scenario: The other source grows larger
- **WHEN** the desktop total is 12 hours and the RetroAchievements total grows from 11 to 13 hours
- **THEN** the current row is of RetroAchievements with 13 hours, and the period gets 1 hour

#### Scenario: Different platforms
- **WHEN** the two sources measured the game on different platforms
- **THEN** both totals count

#### Scenario: New RetroAchievements connection
- **WHEN** a connection imports a first lifetime total larger than the desktop total
- **THEN** the total of the game is the imported one, and the period keeps only the time that the desktop measured in it

#### Scenario: The larger total is withdrawn
- **WHEN** the desktop withdraws its counter of a game that RetroAchievements also measured
- **THEN** the RetroAchievements total is current again, and the period gets no time

### Requirement: Playtime measured by GameNode Desktop
The system SHALL accept playtime that GameNode Desktop measured itself under the source `desktop`, through an authenticated `PUT /v1/playtime/desktop` with one opaque device id and 1 to 100 counters. Each counter SHALL have an opaque key, a game, a platform, a lifetime total and optional played dates. Every pair of device and key SHALL be its own additive stream, so devices and local copies of one game add up. A request SHALL change only the counters it names and SHALL answer for each counter, so one unknown game does not refuse the others. A total of zero SHALL withdraw the counter from the current total without a negative or later invented period value. Writes of one user SHALL be serialized. `GET /v1/playtime/desktop` SHALL return only the counters of the signed-in user. A desktop counter rematched to another game or platform SHALL move its history with it only under the desktop rematch conditions of Provider stream identity and aliases; otherwise the history stays where it was.

#### Scenario: Two installations
- **WHEN** two devices of one user report 1,000 and 500 seconds for the same game and the first then reports 1,200
- **THEN** the current total is 1,700 seconds and the second device's counter is unchanged

#### Scenario: Repeated request
- **WHEN** a device sends the same totals again after a lost answer
- **THEN** no total changes and no history observation is created

#### Scenario: New match
- **WHEN** a counter arrives with another game and the same total and the desktop rematch conditions of Provider stream identity and aliases hold
- **THEN** its time and history move to that game, the other devices' time stays, and no new period playtime is created
- **AND** when any desktop rematch condition fails, the history stays on the old game

#### Scenario: Withdrawn counter
- **WHEN** the only counter of a game is sent with a total of zero
- **THEN** the current row of that game and source is removed while its history stays, and the withdrawal is accepted even when its game no longer exists

#### Scenario: Unknown game in a batch
- **WHEN** one of several counters reports a positive total and names a game that does not exist
- **THEN** that counter is answered with `unknown_game` and the others are stored
