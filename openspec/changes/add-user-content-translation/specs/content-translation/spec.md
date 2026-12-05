# Spec Delta

## Purpose

Produce and store machine translations of user-written content (reviews, posts, comments, profile bios, collection descriptions) into the supported locales. Translation happens in the background, and clients only ever read stored results.

## ADDED Requirements

### Requirement: Content writes enqueue translation without waiting
Creating or editing translatable content SHALL enqueue a background translation job for that content after the write commits. The write SHALL NOT wait for the job, and a failure to enqueue SHALL NOT fail the write. Only the worker role SHALL process translation jobs.

#### Scenario: Review is created
- **WHEN** a user creates a review with text
- **THEN** the review is saved and returned without waiting for translation, and a translation job for that review is queued

#### Scenario: Queue is unavailable
- **WHEN** enqueueing the translation job fails after a comment is saved
- **THEN** the comment write still succeeds and the failure is logged

#### Scenario: API-only process
- **WHEN** the application runs with `APP_ROLE=api`
- **THEN** it enqueues translation jobs but does not process them

### Requirement: Covered content types
The system SHALL translate the following:
- review content
- post content
- review, activity and post comment content
- profile bios
- collection descriptions

Each write path that creates or changes one of these texts SHALL enqueue a translation job, including the MCP tools.

#### Scenario: Bio edited through MCP
- **WHEN** a user changes their bio with the MCP `update_my_profile` tool
- **THEN** a translation job for that bio is queued

#### Scenario: Collection description created
- **WHEN** a user creates a collection with a description
- **THEN** a translation job for that collection description is queued

### Requirement: Translation targets follow the detected source language
The job SHALL detect the source language. It SHALL then translate into every supported locale (`en`, `pt-BR`) whose language differs from the source, and SHALL store the detected language with each translation. A source in another language SHALL be translated into both supported locales.

#### Scenario: Portuguese review
- **WHEN** a review is detected as `pt-BR`
- **THEN** only an `en` translation is stored

#### Scenario: English comment
- **WHEN** a comment is detected as `en`
- **THEN** only a `pt-BR` translation is stored

#### Scenario: Spanish post
- **WHEN** a post is detected as `es`
- **THEN** both `en` and `pt-BR` translations are stored

### Requirement: Translations are replaced only when content changes
Each stored translation SHALL record a checksum of the exact source text it was made from. A job whose source text has the same checksum as the stored translations SHALL NOT call the translation provider. A job whose source text has a different checksum SHALL replace the stored translations, and SHALL remove any locale that is no longer a target.

#### Scenario: Re-save with identical text
- **WHEN** a review is saved again with only its rating changed
- **THEN** the job finds an unchanged checksum and makes no language-detection or translation calls

#### Scenario: Text edited
- **WHEN** a review's text changes after it was translated
- **THEN** the job re-detects and re-translates it and replaces the stored translation

#### Scenario: Edit changes the language
- **WHEN** an English bio translated to `pt-BR` is rewritten in Portuguese
- **THEN** the `pt-BR` translation is removed and an `en` translation is stored

### Requirement: Content without visible text is not translated
When the source text is null, empty, or contains only markup (for example, only an image), the job SHALL remove any stored translations for that content and SHALL NOT call the provider.

#### Scenario: Image-only post
- **WHEN** a post contains only an `<img>` element and empty paragraphs
- **THEN** no translation is requested or stored

#### Scenario: Review text cleared
- **WHEN** a translated review is edited to have no text
- **THEN** its stored translations are removed

### Requirement: Translated markup must match the source
A translation SHALL be stored only if its sequence of HTML tags, including attributes, is identical to the source's. Plain-text sources SHALL only accept output that contains no tags. A translation that fails this check SHALL NOT be stored, and the job SHALL fail so that it is retried.

#### Scenario: Model corrupts a closing tag
- **WHEN** the model returns `\p>` where the source has `</p>`
- **THEN** the translation is rejected and not stored

#### Scenario: Model injects a tag into a bio
- **WHEN** the translation of a plain-text bio contains a `<script>` or `<a>` tag
- **THEN** the translation is rejected and not stored

### Requirement: Translations are deleted with their content
Deleting translatable content SHALL delete its stored translations. This includes content removed by cascading deletes.

#### Scenario: Review with comments deleted
- **WHEN** a review that has translated comments is deleted
- **THEN** the translations of the review and of its comments are deleted

### Requirement: Clients read stored translations only
The system SHALL provide a batch read that takes a content type, up to 50 content identifiers and a target locale, and returns the stored translations among them. Each returned translation SHALL include the detected source language. The read SHALL NOT enqueue jobs or call the provider. Unknown request properties SHALL be rejected.

#### Scenario: Translation exists
- **WHEN** a client requests `en` translations for three reviews and one of them has a stored `en` translation
- **THEN** the response contains that one translation and nothing for the other two

#### Scenario: Translation missing
- **WHEN** a client requests a translation that has not been produced yet
- **THEN** that item is absent from the response and no translation work is started

#### Scenario: Too many identifiers
- **WHEN** a request contains more than 50 identifiers
- **THEN** it is rejected with 400

### Requirement: Stale translations are never returned
The read SHALL return a translation only when its recorded checksum matches the current source text.

#### Scenario: Read between an edit and its job
- **WHEN** a review was edited and its new translation job has not finished
- **THEN** the read returns no translation for that review instead of the old one

### Requirement: Translation reads respect content visibility
The read SHALL return translations only for content the viewer can read through the existing content endpoints. A collection description translation SHALL be returned only when the collection is visible to the viewer.

#### Scenario: Another user's private collection
- **WHEN** a viewer requests the translation of another user's private collection description
- **THEN** the response does not include it

#### Scenario: Owner's private collection
- **WHEN** the owner requests the translation of their private collection description
- **THEN** the response includes it

### Requirement: Provider failures are retried and recovered
Provider errors, including capacity errors, unavailable models and exhausted quota, SHALL fail the job so that it is retried with backoff. They SHALL never affect content reads or writes. A recovery sweep SHALL re-enqueue content that has visible text but has no stored translations, or only stale ones. The sweep SHALL run when the worker starts and daily after the provider's free allowance resets.

#### Scenario: Capacity error
- **WHEN** the provider responds "Capacity temporarily exceeded"
- **THEN** the job is retried later and the content stays readable

#### Scenario: Retries exhausted
- **WHEN** a job fails on every attempt
- **THEN** the next sweep re-enqueues that content

#### Scenario: Existing content at launch
- **WHEN** the feature is deployed and the worker starts
- **THEN** all existing content with visible text is enqueued for translation

### Requirement: Missing provider configuration disables translation safely
When the provider credentials are not configured, translation jobs SHALL complete without calling the provider and without storing anything. The application SHALL start normally.

#### Scenario: Local development without credentials
- **WHEN** a developer runs the app without `CLOUDFLARE_ACCOUNT_ID` or `CLOUDFLARE_AI_TOKEN`
- **THEN** content writes work and translation jobs complete as no-ops with a warning
