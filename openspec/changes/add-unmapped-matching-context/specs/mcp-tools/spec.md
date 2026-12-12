# Spec Delta

## MODIFIED Requirements

### Requirement: Game details tool
`get_game` SHALL accept a game `id` and return a compact summary. The summary SHALL contain id, name, summary, first release date, game category name, alternative names, genres, platforms (id and name), developer and publisher names, cover image URL, GameNode review score, website URL and the game's external mappings (category name, source ID, store URL when known, and origin). Alternative names SHALL be limited to 20 and external mappings to 50. An unknown id SHALL return a not-found tool error.

#### Scenario: Known game
- **WHEN** `get_game` is called with an existing game id
- **THEN** the result includes the game's platforms with their ids, usable as `platform_ids` in `add_game_to_library`

#### Scenario: Unknown game
- **WHEN** `get_game` is called with an id that does not exist
- **THEN** the tool returns a not-found error

#### Scenario: Game with external mappings
- **WHEN** `get_game` is called for a game mapped to Steam app `367520` and GOG product `1511350928`
- **THEN** the result lists both mappings with their category, source ID and store URL

#### Scenario: Edition of a main game
- **WHEN** `get_game` is called for an edition, DLC or remaster catalog entry
- **THEN** the result reports its category name so it is not mistaken for the main game
