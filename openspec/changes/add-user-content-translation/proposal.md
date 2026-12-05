# Proposal

## Why

GameNode users write in Brazilian Portuguese and English, and a reader who doesn't know the author's language can't use their review, post, comment, bio or collection description. Sites in the same space show translations at the touch of a button.

A test on production reviews showed that Cloudflare Workers AI can produce good translations within its free daily allowance:
- Llama 3.1 8B detects the language: 16/16 correct, about 0.3 s.
- Gemma 4 26B, with thinking off, translates: keeps slang and HTML, about 4 s.

Doing all of this in the background, and only reading stored results, keeps translation cheap and gives bad actors nothing to trigger.

## What Changes

- **Background production of translations:**
  - Every create or edit of user text enqueues a background job. Only the worker role processes these jobs.
  - The write never waits for the job, and never fails because enqueueing failed.
- **What the job does:**
  - It detects the source language with Llama, then translates with Gemma (thinking disabled) into each supported locale (`en`, `pt-BR`) that differs from the source language.
  - It stores each translation together with the detected language and a SHA-256 checksum of the source text.
- **When translations are replaced:** a stored translation is replaced only when the checksum of the source text changes. If the text is unchanged, the job makes no provider calls.
- **Validation:**
  - A translation is stored only if its HTML tags are identical to the source's.
  - Content without visible text (for example, an image-only post) is not translated.
- **Reading translations:**
  - A new read endpoint returns stored translations in batches.
  - It never triggers translation work.
  - It never returns a translation whose checksum no longer matches the current text.
  - It respects collection visibility.
- **Deletion:** translations are deleted along with their content, including content removed by cascades (for example, comments of a deleted review).
- **Recovery:** a sweep finds content that has no translations or only stale ones and re-enqueues it. It runs on worker boot and daily after the free allowance resets. This also backfills existing content.
- **Covered content:**
  - review content
  - post content
  - review, activity and post comments
  - profile bios
  - collection descriptions
- **Adding a new content type** takes:
  - one registry entry and one foreign-key column (in a migration)
  - one `enqueue` call in the content type's write path

  Reads need no per-type code.

Out of scope:
- translating at client request
- locales other than `en`/`pt-BR`
- the client UI (button, language toggle), which belongs to the client repo
- a provider abstraction or fallback provider

## Capabilities

### New Capabilities
- `content-translation`: background machine translation of user-written content into the supported locales. Covers which content is covered, how changes are detected, deletion, output validation, the stored-only read contract, visibility, and recovery from failures.

### Modified Capabilities
<!-- None. Existing content endpoints and their responses are unchanged. -->

## Impact

- **New module** `src/translation/`:
  - entity, registry, queue service, processor, Workers AI client function, read controller, sweep scheduler
  - registered in `app.module.ts`
- **Migration:** a `content_translation` table with one nullable, cascading foreign key per content table. The FK columns are `reviewId`, `postId`, `reviewCommentId`, `activityCommentId`, `postCommentId`, `profileUserId` and `collectionId`.
- **Write paths gain one enqueue call each.** The MCP tools go through these same services, so they are covered too.
  - `ReviewsService.createOrUpdate`
  - `PostsService.create`
  - `CommentService.create` / `update`
  - `ProfileService.update`
  - `CollectionsService.create` / `update`
- **Config:** add `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_AI_TOKEN` (worker role only) to `.env.example` and set them in Coolify. If they are missing, the jobs complete without calling the provider.
- **Cost:** all user text in production today is about 31k characters. Translating all of it costs about 500 neurons once, against a free allowance of 10,000 neurons per day.
- **Privacy:**
  - User text is sent to Cloudflare Workers AI. The privacy policy needs to say so.
  - Translations of deleted content are deleted with it.
- **OpenAPI:** one new endpoint. Clients regenerate `@repo/wrapper`.
