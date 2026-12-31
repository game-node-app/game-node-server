# Spec Delta

## MODIFIED Requirements

### Requirement: Moderation alerts follow committed outcomes
Moderation notifications SHALL be generated only for committed alert, suspension, ban, or content removal outcomes and SHALL target the affected user. Each SHALL state whether content was removed and SHALL include the message staff wrote to the author, if any. Discarded reports SHALL NOT notify that user. One decision SHALL produce at most one notification, however many reports it closes. Alert payloads SHALL exclude reporter identity, internal notes, and other privileged report data.

#### Scenario: Moderation close rolls back
- **WHEN** applying and recording a moderation outcome fails before commit
- **THEN** no notification is delivered for that uncommitted outcome

#### Scenario: System alert is delivered
- **WHEN** a committed moderation outcome is materialized
- **THEN** it uses a system actor and only recipient-safe outcome information

#### Scenario: Content removed without a sanction
- **WHEN** staff remove reported content and apply no user action
- **THEN** its author receives one notification saying that content was removed

#### Scenario: Alert that keeps the content
- **WHEN** staff alert a user and keep the reported content
- **THEN** the notification states that no content was removed
