# Spec Delta

## ADDED Requirements

### Requirement: Unmapped RetroAchievements games
When a RetroAchievements sync or import sees a game without a `RetroAchievements` mapping, the system SHALL register it as an unmapped entry under its game ID, with its title, owner and console name. The system SHALL NOT map it automatically.

#### Scenario: Game without a mapping
- **WHEN** a library contains Game Boy Advance game `2538` and no mapping exists
- **THEN** an active unmapped entry exists for ID `2538` and category `RetroAchievements` with its title and platforms `Game Boy Advance`

### Requirement: Provider-reported platforms on unmapped entries
The system SHALL store the platforms a provider reports for an unmapped entry. A new value SHALL replace the stored one, and a registration without platforms SHALL keep it.

#### Scenario: Provider reports platforms
- **WHEN** a sync registers an unmapped entry and the provider reports its platforms
- **THEN** the entry stores those platform names

#### Scenario: Provider reports no platform
- **WHEN** an entry with stored platforms is registered again without platforms
- **THEN** the stored platforms are kept
