# Spec Delta

## Purpose

Imports the games an authenticated user owns in the Amazon Games launcher while maintaining renewable per-connection device credentials and preserving local data on upstream failures.

## ADDED Requirements

### Requirement: Renewable per-connection Amazon Games credentials
The system SHALL encrypt the Amazon Games access token, refresh token and device identifiers per connection, reuse fresh access tokens and serialize refreshes for one connection. A definitively rejected or missing refresh grant SHALL require re-authentication. Temporary failures SHALL preserve credentials and stay retryable. Tokens, codes and verifiers SHALL NOT appear in API responses or logs.

#### Scenario: Concurrent refreshes
- **WHEN** two workers need to refresh one Amazon Games connection
- **THEN** only the lock owner refreshes and persists the access token, and the other worker rereads the saved credentials before refreshing

#### Scenario: Refresh returns a new access token
- **WHEN** Amazon returns a valid access token and expiry
- **THEN** both are stored together before further authenticated calls, and the existing refresh token is kept unless a replacement is returned

#### Scenario: Grant is no longer usable
- **WHEN** Amazon definitively rejects the refresh grant, or the connection has no refresh token
- **THEN** the connection becomes `reauth_required` and automatic synchronization stops until reconnection

#### Scenario: Transient refresh failure
- **WHEN** a refresh times out, is throttled, receives an upstream server error or returns a malformed body
- **THEN** stored credentials and authentication status remain unchanged and synchronization can retry

### Requirement: Local-only Amazon Games disconnect
Deleting an Amazon Games connection SHALL remove the connection and its stored credentials locally without contacting Amazon. The device registered on the user's Amazon account SHALL remain until the user removes it from Amazon.

#### Scenario: Disconnect
- **WHEN** the user deletes an Amazon Games connection
- **THEN** the connection and its encrypted credentials are removed locally and no request is sent to Amazon

#### Scenario: Reconnect after disconnect
- **WHEN** the user links Amazon Games again after deleting the connection
- **THEN** a new device is registered and stored, and the earlier device is not contacted or reused

### Requirement: Complete Amazon Games entitlement library
The system SHALL retrieve every page of the account's Amazon Games entitlements and deduplicate them by product ID. Owned games that were never installed or launched SHALL remain eligible for import. An invalid page, a repeated continuation token or unfinished pagination SHALL fail without treating the partial library as complete.

#### Scenario: Paginated library
- **WHEN** Amazon returns more than one entitlement page
- **THEN** all pages are read before matching or committing import results

#### Scenario: Never-launched game
- **WHEN** the account owns an entitlement for a game it has never installed
- **THEN** that game is offered for import like any other owned game

#### Scenario: Later page fails or cursor cycles
- **WHEN** a later page fails or a continuation token has already been visited
- **THEN** discovery fails as incomplete without advancing library success, importing a subset or removing existing games

#### Scenario: Confirmed empty library
- **WHEN** a complete valid response contains no entitlements
- **THEN** discovery succeeds as empty

### Requirement: Amazon Games product identity and import behavior
The system SHALL match Amazon Games product IDs against the existing `AmazonAdg` category and import them on PC. Manual and automatic imports SHALL honor existing processed/ignored entries and destination-collection ownership rules. Unmapped IDs SHALL enter curation without title-based guesses or new categories.

#### Scenario: Existing mapping
- **WHEN** an owned product has an `AmazonAdg` mapping from IGDB or GameNode
- **THEN** the mapped game is a PC import candidate unless already processed or ignored

#### Scenario: Automatic import destination
- **WHEN** an Amazon Games connection has automatic import enabled with a valid destination collection
- **THEN** mapped unprocessed games enter that collection through the existing import lifecycle

#### Scenario: Entitlement that is not a game
- **WHEN** an entitlement is verified as a non-game item (for example in-game content) by a recorded provider field
- **THEN** it is excluded from candidates and curation; an entitlement without that verified field is treated as a game

### Requirement: No Amazon Games playtime or achievements
The system SHALL NOT import playtime or achievements for Amazon Games and SHALL NOT fabricate them from entitlement or sync data.

#### Scenario: Discovery flags
- **WHEN** a client reads Amazon Games capabilities
- **THEN** playtime import and achievement import are reported as not viable

#### Scenario: Imported Amazon game
- **WHEN** an Amazon Games entitlement is imported
- **THEN** no playtime record and no achievement synchronization is created for it from the Amazon source

### Requirement: Account-scoped Amazon Games failure handling
Amazon Games requests SHALL use account-scoped throttling, finite request timeouts and the shared synchronization deadlines. A throttle on one Amazon account SHALL NOT pause unrelated accounts. Cancelled or incomplete work SHALL NOT advance success or overwrite existing data with empty results.

#### Scenario: One account is throttled
- **WHEN** Amazon returns HTTP 429 for one account
- **THEN** its retry observes the cooldown while other Amazon accounts remain eligible

#### Scenario: Attempt expires
- **WHEN** the synchronization deadline expires during entitlement retrieval
- **THEN** no later writes from that attempt are accepted and the unfinished work remains retryable
