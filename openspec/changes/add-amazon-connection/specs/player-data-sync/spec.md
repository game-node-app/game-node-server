# Spec Delta

## ADDED Requirements

### Requirement: Refresh stages follow provider capabilities
A connection's full refresh SHALL run only the stages its provider declares: the playtime stage only when playtime import is viable, and the discovery stage only when importer watch is viable. Undeclared stages SHALL NOT be scheduled, run or reported as failed, and SHALL NOT block success of the declared ones.

#### Scenario: Library-only provider
- **WHEN** an Amazon Games connection becomes eligible for a full refresh
- **THEN** only library discovery runs, its success advances the connection's next eligibility, and no playtime stage is attempted or reported

#### Scenario: Providers with playtime and discovery
- **WHEN** a Steam, PSN, Xbox, Epic Games, GOG or Nintendo connection becomes eligible
- **THEN** both the playtime and discovery stages run as before

#### Scenario: Existing synchronization state
- **WHEN** a connection already has persisted state for a stage its provider does not declare
- **THEN** that stage is ignored for scheduling, status and outcome, without resetting the declared stages' success timestamps
