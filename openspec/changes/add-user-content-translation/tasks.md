# Tasks

## 1. Storage and registry

- [x] 1.1 Add `src/translation/entity/content-translation.entity.ts`, following the design §1 table:
  - one nullable `@ManyToOne(..., { onDelete: "CASCADE" })` plus an id column per source
  - `sourceType`, `targetLocale`, `sourceLanguage`, `sourceChecksum`, `content`, `model` and timestamps

  Verify: `npm run build` compiles.
- [x] 1.2 Add migration `src/migrations/1796900000000-AddContentTranslation.ts` that creates the table, with:
  - seven cascading FKs
  - unique `(<fkColumn>, targetLocale)` indexes
  - the exactly-one-FK `CHECK`
  - a `down` that drops the table

  Verify: `src/migrations/migration-glob.spec.ts` and the migration-chain integration spec pass, and running the migration on the local test DB succeeds.
- [x] 1.3 Add `src/translation/translation.registry.ts` with the seven source types from design §2 and `SUPPORTED_LOCALES = ["en", "pt-BR"]`. Put a header comment with the three steps for adding a content type: registry entry, FK column in a migration, `enqueue` call after commit. Verify: a unit test asserts each entry's entity has the named text and FK columns, using TypeORM metadata from the test DataSource.

## 2. Workers AI client and pure helpers

- [x] 2.1 Add `src/translation/workers-ai.ts`:
  - `runWorkersAi(model, body)` posts with `axios` to `/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/run/{model}`
  - throws on non-2xx or `success: false`, including the Cloudflare error code in the message
  - exports constants for the detect model (`@cf/meta/llama-3.1-8b-instruct-fp8-fast`) and the translate model (`@cf/google/gemma-4-26b-a4b-it`)

  Verify: a unit test with mocked axios covers the success response, a 3040 capacity error, and HTTP 410 for a retired model.
- [x] 2.2 Add pure helpers in `src/translation/translation.text.ts`:
  - `hasVisibleText`
  - `sha256Hex`
  - `tagSignature` (regex `<\/?[A-Za-z](?:[^>"']|"[^"]*"|'[^']*')*>`, a `>` inside a quoted attribute value does not end the tag, and an opening tag that never closes counts as its own entry, attributes included)
  - `normalizeLanguage` (`pt*` → `pt`, `en*` → `en`, else `other`)
  - `targetLocalesFor`
  - `stripCodeFence`

  Verify with a unit spec using the cases from the provider test:
  - an image-only post has no visible text
  - `\"\p>` in a translation changes the tag signature
  - a `<script>` in a plain-text bio translation changes the signature
  - `pt-BR` → `[en]`, `en` → `[pt-BR]`, `es` → `[en, pt-BR]`
  - `sha256Hex` equals MySQL `SHA2(…, 256)` for a string with accents and emoji: an integration assertion that queries `SELECT SHA2(?, 256)` on the test DB

## 3. Queue, processor and worker logic

- [x] 3.1 Register the `content-translation` queue in a new `TranslationModule` (`attempts: 5`, exponential backoff with a 60 s delay, `removeOnComplete`/`removeOnFail`). Add `ContentTranslationQueueService.enqueue(sourceType, sourceId)`, which adds the job without a `jobId` and catches and logs errors. Export the service. Verify: a unit test shows that a rejected `queue.add` does not throw from `enqueue`.
- [x] 3.2 Implement `ContentTranslationService.process({ sourceType, sourceId })` following design §4 (load → visible-text check → checksum skip → credentials check → length cap at `MAX_USER_HTML_LENGTH` → detect → targets → translate with `chat_template_kwargs.enable_thinking=false` → tag validation → upsert and delete in one transaction). Add `ContentTranslationProcessor` (`@Processor(..., { concurrency: 1 })` extending `WorkerHostProcessor`). Verify with an integration spec against the test DB, with `runWorkersAi` stubbed:
  - a Portuguese review stores only `en`
  - an `es` post stores both locales
  - re-processing unchanged text makes zero provider calls
  - edited text replaces the row with a new checksum
  - a language switch removes the old locale
  - clearing the text deletes the rows
  - a tag-mismatched output throws and stores nothing
  - missing credentials make zero calls and store nothing
- [x] 3.3 Verify that the processor only runs on the worker role: with `APP_ROLE=api`, the module boots (existing `manualRegistration: !RUNS_BACKGROUND_WORK`) and `enqueue` still adds jobs. Check with a boot test, or by inspecting the existing role test pattern if there is one.

## 4. Enqueue from every write path

- [x] 4.1 `ReviewsService.createOrUpdate`: call `enqueue("review", id)` in both the update branch (before its early `return`) and after the create transaction. Verify: `reviews.service.spec.ts` asserts `enqueue` is called on create and on update.
- [x] 4.2 `PostsService.create`: call `enqueue("post", createdPost.id)` after the transaction. Verify: `posts` spec asserts the call.
- [x] 4.3 `CommentService.create` and `update`: enqueue `review_comment` / `activity_comment` / `post_comment` according to `sourceType`. On update, enqueue only when the update affected a row owned by the user. Verify: `comment.service.integration.spec.ts` asserts the call for each source type, and no call for an update to another user's comment.
- [x] 4.4 `ProfileService.update`: call `enqueue("profile_bio", userId)` when `dto.bio` is provided. Verify: a profile service test asserts the call. The MCP `update_my_profile` path goes through the same method; `profile-social.tools.spec.ts` still passes.
- [x] 4.5 `CollectionsService.create` (return the saved entity's id from the transaction) and `update`: call `enqueue("collection_description", id)` after the commit. Verify: collection service tests assert the call on both paths.
- [x] 4.6 Inject `ContentTranslationQueueService` into each service, and add `TranslationModule` to the imports of the reviews, posts, comment, profile and collections modules. Fix every test fixture that constructs these services directly: search with `grep -rn "new ReviewsService\|new PostsService\|new CommentService\|new ProfileService\|new CollectionsService" src test`. Verify: `npm test` and the affected integration specs pass.

## 5. Read endpoint

- [x] 5.1 Add `FindTranslationsRequestDto`:
  - `sourceType` enum from the registry
  - `sourceIds`: 1–50 strings, max length 36
  - `targetLocale`: `IsIn(SUPPORTED_LOCALES)`

  Add `TranslationResponseDto` with `sourceId`, `sourceLanguage`, `targetLocale`, `content`, both with Swagger decorators. Verify: OpenAPI generation includes both DTOs.
- [x] 5.2 Add `POST /v1/translations` (`@Public`, a strict `ValidationPipe` with `whitelist` + `forbidNonWhitelisted`). It runs one query: the translation table joined to the registry source table on the FK, `IN (sourceIds)`, matching `targetLocale`, and `sourceChecksum = SHA2(src.<textColumn>, 256)`. For `collection_description`, first narrow the ids with `visibleIds` via `CollectionsService.findOneByIdWithPermissions`. The endpoint never enqueues anything. Verify with an integration spec:
  - a stored translation is returned
  - a missing one is absent, and no job is added
  - an edited source (checksum mismatch) is absent
  - another user's private collection is absent; the owner's is present
  - 51 ids gives 400
  - an unknown body property gives 400

## 6. Recovery sweep

- [x] 6.1 Add `ContentTranslationSweepService`:
  - runs on `onApplicationBootstrap` when `RUNS_BACKGROUND_WORK`, and on `@Cron("30 0 * * *", { timeZone: "UTC" })`
  - for each registry type, pages 500 ids at a time where the text is non-empty and there is no translation row or a row's checksum ≠ `SHA2(text, 256)`
  - adds them with `addBulk`

  Verify with an integration spec:
  - an untranslated review is enqueued
  - a review with a matching translation is not
  - a review with a stale checksum is
  - a review with null content is not
- [x] 6.2 Deletion cascade check: in the processor's integration spec, delete a translated review that has a translated review comment, and assert both translation rows are gone.

## 7. Configuration and docs

- [x] 7.1 Add `CLOUDFLARE_ACCOUNT_ID=` and `CLOUDFLARE_AI_TOKEN=` to `.env.example` with a one-line comment: worker only, optional, translation is skipped when unset. Verify: the app boots locally without them, and a content write logs no error.

## 8. Integration check

- [x] 8.1 End-to-end check on a local stack (`APP_ROLE=all`) with real Workers AI credentials:
  - create a Portuguese review, an English comment and a bio
  - confirm the rows appear in `content_translation` within a few seconds
  - confirm `POST /v1/translations` returns them
  - edit the review and confirm the old translation is not returned until the new one lands
  - check the neuron usage per item in the Cloudflare dashboard against the design numbers (about 1 + 6 per review)

## Workflow follow-up

- Set `CLOUDFLARE_ACCOUNT_ID` and a **new** `CLOUDFLARE_AI_TOKEN` on the Coolify worker service before deploying. Revoke the token that was pasted into chat during exploration.
- After deploy, check the worker logs for the boot sweep and confirm existing reviews have translations (read-only `SELECT COUNT(*) FROM content_translation` on production).
- Update the privacy policy: user text is processed by Cloudflare Workers AI for translation.
- Client repo: regenerate `@repo/wrapper`, and add the Translate button. Show it when `POST /v1/translations` returns an entry for the viewer's locale.
