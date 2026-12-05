# Design

## Context

See proposal.md for the motivation. The constraints that shape the approach:

- **Content shape.**
  - Reviews, posts and comments are stored as HTML (`longtext`). Posts can contain `<img>`.
  - Profile bios (`varchar(240)`) and collection descriptions are plain text.
  - All of these are read through public endpoints. Collections are the exception: they go through `CollectionsService.findOneByIdWithPermissions`.
- **Write paths.** Each has a single service method, and the MCP tools call the same methods:
  - `ReviewsService.createOrUpdate`: its update branch uses `repository.update` and returns early.
  - `PostsService.create`: posts are never edited.
  - `CommentService.create` / `update`
  - `ProfileService.update`
  - `CollectionsService.create` / `update`
- **Roles.** `APP_ROLE` splits the API and the worker. `BullModule` registers processors only when `RUNS_BACKGROUND_WORK` (`app.module.ts`). `ScheduleModule` crons only run on the worker. There is exactly one worker process.
- **Measurements from the provider test** (16 production reviews, see the exploration notes):
  - Llama 3.1 8B fp8-fast detects the language correctly 16/16, at about 1 neuron and 0.3 s per item.
  - Gemma 4 26B, with `chat_template_kwargs.enable_thinking=false`, translates well at about 6 neurons and about 4 s (16 s at most) per review. With thinking on, it takes 15–28 s and 3–5× the cost.
  - Asking for JSON output corrupted a long translation (`\"\p>`).
  - One "Capacity temporarily exceeded" (code 3040) error occurred during the test.
- **Volume today:** all user text adds up to about 31k characters, and the free allowance is 10,000 neurons per day.

## Goals / Non-Goals

**Goals:**
- Adding a new content type is mechanical: a registry entry, an FK column and an `enqueue` call. Reads need no per-type code.
- A stale translation of edited text is never served, even while jobs are delayed or failing.
- No translation work can be triggered from a client request.

**Non-Goals:**
- Embedding translations in existing content responses (feed, review lists and so on).
- Per-user language preferences on the server. The client picks the locale.
- Handling quota exhaustion beyond retries and the daily sweep.

## Decisions

### 1. Storage: one table with nullable cascading FK columns per source

The `content_translation` table has these columns:

| Column | Type / notes |
|---|---|
| `id` | primary key |
| `sourceType` | enum |
| `reviewId`, `postId`, `reviewCommentId`, `activityCommentId`, `postCommentId`, `profileUserId`, `collectionId` | nullable FKs, `ON DELETE CASCADE` |
| `targetLocale` | `en` \| `pt-BR` |
| `sourceLanguage` | detected BCP-47 code, `varchar(16)` |
| `sourceChecksum` | `char(64)`: SHA-256 hex of the exact source text |
| `content` | `longtext` |
| `model` | `varchar(128)` |
| `createdAt`, `updatedAt` | timestamps |

Constraints:
- A unique index on `(<fkColumn>, targetLocale)` for each FK column. MySQL allows multiple NULLs, and each index also serves as that FK's index.
- A `CHECK` that exactly one FK column is set.

**Why:** cascades remove translations together with their content, including indirect deletes (review → review comments, profile → everything). No application delete hooks or orphan sweeps are needed, so translations of deleted content can't outlive it. This copies the existing `Activity` entity pattern (nullable `reviewId` / `postId` / … FKs).

**Alternatives:**
- A polymorphic `(sourceType, sourceId)` key with no FKs: deletes would need a hook on every delete path plus a sweep for cascades, and translations of deleted text would linger in between.
- A translation table per content type: seven entities, and every read would need its own code.

### 2. A registry is the single extension point

`translation.registry.ts` maps each `sourceType` to `{ entity, textColumn, fkColumn, visibleIds? }`:

| `sourceType` | Entity | Text column | FK column |
|---|---|---|---|
| `review` | `Review` | `content` | `reviewId` |
| `post` | `Post` | `content` | `postId` |
| `review_comment` | `ReviewComment` | `content` | `reviewCommentId` |
| `activity_comment` | `ActivityComment` | `content` | `activityCommentId` |
| `post_comment` | `PostComment` | `content` | `postCommentId` |
| `profile_bio` | `Profile` | `bio` | `profileUserId` (keyed by `userId`) |
| `collection_description` | `Collection` | `description` | `collectionId` |

Only collections define `visibleIds(viewerId, ids)`, which reuses `CollectionsService.findOneByIdWithPermissions`. The worker, the read endpoint and the sweep all work from this registry. A comment at the top of the file lists the three steps for adding a type.

**Alternative:** a TypeORM subscriber that enqueues automatically on insert or update. Rejected for two reasons:
- `repository.update()` (used by reviews and comments) gives subscribers no entity id.
- Subscribers run inside the transaction, so a job could start before the commit, or after a rollback.

An explicit call after the commit is one line per write path.

### 3. Enqueue API and job shape

`ContentTranslationQueueService.enqueue(sourceType, sourceId)`:
- adds `{ sourceType, sourceId }` to the `content-translation` queue
- catches and logs any error, following the `ActivitiesQueueService.register` pattern
- is called after the transaction commits, so a write never waits or fails because of it

The job carries **no text**. The worker loads the current text when it runs, so whichever job runs last always translates the latest version.

Job settings:
- **No `jobId`.** BullMQ ignores an add whose `jobId` matches an active job, which would drop an edit made during processing.
- **Concurrency 1.** Duplicate jobs then run in order, and the ones after the first see an unchanged checksum and skip. This also stays far below Workers AI rate limits.
- **Retries:** `attempts: 5` with exponential backoff starting at 60 s; `removeOnComplete` and `removeOnFail` set.

### 4. Worker algorithm

1. Load the source text through the registry. If the row is gone, finish (the cascade already removed the translations).
2. If the text has no visible content (tags stripped, whitespace trimmed, nothing left), delete the source's translation rows and finish.
3. Compute `checksum = sha256(text)` as hex, with `node:crypto` over the UTF-8 string. This matches MySQL `SHA2(col, 256)` on `utf8mb4` columns, which decisions 6 and 7 rely on. The existing `generateChecksum` hashes a JSON serialization, so it can't be used here.
4. If translation rows exist and all of them carry this checksum, finish without calling the provider.
5. If credentials are missing, log a warning and finish.
6. Skip text longer than `MAX_USER_HTML_LENGTH` (20,000 characters, the write-side limit), so anything a write accepts is translated.
7. Detect the language with `@cf/meta/llama-3.1-8b-instruct-fp8-fast`: temperature 0, `max_tokens` 8, prompt "reply with only the BCP-47 code". Normalize by the primary subtag: `pt*` → `pt`, `en*` → `en`, anything else → other.
8. The targets are the locales in `[en, pt-BR]` whose primary language differs from the detected one.
9. For each target, translate with `@cf/google/gemma-4-26b-a4b-it`:
   - settings: `chat_template_kwargs: { enable_thinking: false }`, temperature 0.2, `max_tokens = min(8192, ceil(len/2) + 256)`
   - system prompt as tested: keep tone, slang and profanity; keep names; keep every HTML tag; reply with the translation only
   - strip a single surrounding code fence if there is one
   - throw if `finish_reason` is `length`
10. Validate each output: its list of tags (regex `<\/?[A-Za-z](?:[^>"']|"[^"]*"|'[^']*')*>`, a `>` inside a quoted attribute value does not end the tag, and an opening tag that never closes counts as its own entry, attributes included) must equal the source's. Throw if not, which triggers a retry.
11. In one transaction, upsert one row per target `(fkColumn, targetLocale)` with the checksum, language and model, and delete the source's rows for locales that are no longer targets.

The provider is called through a small `runWorkersAi(model, body)` function using the installed `axios`, against `POST https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai/run/{model}`. A non-2xx response or `success: false` throws, so capacity errors (3040), quota errors and 5xx all go through BullMQ retries. There is no SDK and no provider interface.

### 5. Output validation instead of sanitizing

If the translated tags, including attributes, are byte-identical to the source's, the output can only differ from the source in its text nodes. It is then exactly as safe as the original, which clients already render. A plain-text source has zero tags, so any tag in its output is rejected.

**Alternative:** `sanitize-html` with an allowlist. It would accept some corrupted output (it repairs or removes broken tags rather than refusing them) and needs an allowlist kept in sync with the editor. The equality check is stricter and shorter.

### 6. Read endpoint: a stored-only batch, filtered by checksum

`POST /v1/translations`, marked `@Public`, takes a body validated with `whitelist` + `forbidNonWhitelisted`, following the `strictValidation` pattern in `statistics.controller.ts`:

```
{ sourceType, sourceIds: string[1..50], targetLocale }
```

It returns `[{ sourceId, sourceLanguage, targetLocale, content }]`.

The query runs once per request: the translation table joined to the registry's source table on the FK, filtered by `sourceIds` and `targetLocale`, with `t.sourceChecksum = SHA2(src.<textColumn>, 256)`. For collections, `sourceIds` is first narrowed by `visibleIds`.

**Why this endpoint instead of embedding translations in every content response:** one endpoint covers all types, and no feed, DTO or cache needs to change. The client fetches when the user presses Translate, or prefetches a page's ids in one call.

**Why the checksum join:** it ensures a stale translation is never served, even while a job is queued or failing, without loading the text into Node.

The endpoint is public because it only returns stored data that is already as public as the content itself. The global throttler applies.

### 7. A recovery sweep handles both backfill and failed jobs

`ContentTranslationSweepService` runs on worker boot (`onApplicationBootstrap`, guarded by `RUNS_BACKGROUND_WORK`) and on `@Cron("30 0 * * *", { timeZone: "UTC" })`. The daily run comes 30 minutes after Workers AI's daily allowance resets at 00:00 UTC.

For each registry type, it pages through source ids (500 at a time). It selects sources whose text is non-empty and that either have no translation rows or have a row whose checksum ≠ `SHA2(text, 256)`, and adds them to the queue with `addBulk`.

This also covers backfilling existing content, so no separate script is needed.

Content whose text is only markup always passes the SQL "non-empty" filter, so it is re-enqueued daily. The worker drops it at step 2 without calling the provider, which costs one cheap job per such item per day. Shortcut: if image-only posts become numerous, filter them in SQL.

### 8. Configuration

The worker reads `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_AI_TOKEN` through `ConfigService.get` (optional). The API role doesn't need them, because it only enqueues.

## Risks / Trade-offs

- **Every content write now enqueues a job, even when the text didn't change.** The checksum check makes that job one primary-key read. Volume is low.
- **Free allowance exhausted.** At 10,000 neurons/day, that would take about 1,600 average reviews in a day. → Jobs exhaust their retries, and the 00:30 UTC sweep re-enqueues them. Upgrading to Workers Paid needs no code change.
- **Gemma quality on rare cases** (mixed-language posts, slang outside the test set). → Translations are replaceable: improving the prompt or model and clearing the table re-runs everything through the sweep.
- **Workers AI retires models** (seen with `qwen3-30b-a3b-fp8`, which returned 410). → Model ids are constants in one file. A 410 makes jobs fail visibly in the worker logs.
- **The tag-equality check may reject good translations** when the model reformats tags (for example, `<br>` → `<br/>`). → The job fails and is retried. If this turns out to be common, normalize self-closing tags before comparing.
- **Privacy.** → User text is sent to Cloudflare; the proposal flags the privacy policy update. Cascades delete translations with their content.
- **The CHECK constraint lists every FK column.** → Adding a content type means a migration that replaces the CHECK. That is part of the documented three steps.

## Migration Plan

1. Deploy the migration (an additive table) and the code.
2. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_AI_TOKEN` on the worker service in Coolify. Use a new token, because the one used for testing was pasted into chat.
3. On boot, the worker's sweep backfills all existing content (about 330 items, about 500 neurons).
4. **Rollback:** revert the code. The table can stay or be dropped by the migration's `down`. Content tables are untouched.

## Open Questions

- Should the client prefetch translations for whole lists, or fetch only on button press? This is a client decision; the endpoint supports both.
