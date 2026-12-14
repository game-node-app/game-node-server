# Spec Delta

## ADDED Requirements

### Requirement: Platform evidence in the unmapped list
`list_unmapped_games` SHALL return the provider-reported platforms of each entry and, when candidates are requested, the platform names of each suggested game, so that same-title games on different consoles can be told apart.

#### Scenario: Same title on two consoles
- **WHEN** an unmapped entry has platforms `Genesis/Mega Drive` and two catalog games share its title
- **THEN** each suggested game lists its platforms next to the entry's platforms
