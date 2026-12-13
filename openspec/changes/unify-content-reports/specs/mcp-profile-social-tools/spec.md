# Spec Delta

## MODIFIED Requirements

### Requirement: Report tool
With `social:write`, `report_content` SHALL accept a source type (`review`, `profile`, `post`, `capture` or a comment type, including `capture_comment`), the source id, a category (`spam`, `personal`, `nudity`, `spoiler`, `sensitive`, `other`) and an optional plain-text reason, and file a report as `POST /v1/report` does.

#### Scenario: Report a post
- **WHEN** `report_content` is called for an existing post with category `spam`
- **THEN** a report is created and appears in the moderation queue

#### Scenario: Report a capture
- **WHEN** `report_content` is called for a visible capture with category `sensitive`
- **THEN** a report is created and appears in the moderation queue
