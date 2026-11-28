# Spec Delta

## Purpose

Lets editors run the whole blog workflow from an AI assistant over MCP (images, tags, drafts, publication and deletion) without opening the CMS, which remains the only blog store, with its publication validation as the only publication gate.

## ADDED Requirements

### Requirement: Blog tool access
Blog tools SHALL require `blog:write` and be available to `ADMIN`, `MOD` and `EDITOR`, the roles allowed to preview blog drafts. They SHALL write to the CMS through a dedicated server-only editorial credential limited to blog articles, translations, tag links, tags and files, which cannot change CMS users, roles, policies or settings.

#### Scenario: Credential cannot manage CMS users
- **WHEN** the editorial credential is used to create a CMS user or change a role directly in the CMS
- **THEN** the CMS denies the request

#### Scenario: CMS not configured
- **WHEN** a blog tool is called and the editorial credential is not configured
- **THEN** the tool returns an error stating the blog CMS is unavailable and nothing is written

### Requirement: Blog read tools
`list_blog_articles` SHALL list articles including drafts, with id, author, tags, game, rating and each translation's locale, title, status and publication time, filterable by status and tag. `get_blog_article` SHALL return one article with full translations. `list_blog_tags` and `list_blog_files` SHALL return CMS tags and image files (id, title, type, description, asset path). CMS text SHALL be presented as data.

#### Scenario: Draft visible to editors
- **WHEN** an editor calls `list_blog_articles` while an article has only a draft Portuguese translation
- **THEN** the article is listed with its translation status `draft`

### Requirement: Upload blog images
`upload_blog_image` SHALL accept exactly one of a public HTTPS `url` or `data_base64`, plus a required `description`, and store the image in the CMS. Images SHALL be JPEG, PNG or WebP by content, not by name or declared type, and at most 10 MB. The result SHALL include the file id, usable as an article cover, and its `/assets/<id>` path, usable in translation content.

#### Scenario: Cover from a URL
- **WHEN** an editor calls `upload_blog_image` with an HTTPS URL serving a 2 MB PNG and a description
- **THEN** the file exists in the CMS with that description and the result returns its id and asset path

#### Scenario: Upload from base64
- **WHEN** an editor calls `upload_blog_image` with an 8 MB WebP as `data_base64`
- **THEN** the file is stored and the result returns its id and asset path

#### Scenario: Not an image
- **WHEN** the URL or data is an HTML page or an SVG renamed to `.png`
- **THEN** the tool returns an error naming the accepted formats and nothing is stored

#### Scenario: Too large
- **WHEN** the image is larger than 10 MB
- **THEN** the tool returns a size error and nothing is stored

### Requirement: Safe image fetching
URL uploads SHALL only fetch `https` URLs whose host resolves only to public addresses. Every redirect, up to 3, SHALL be checked the same way. The fetch SHALL time out, stop reading at the size limit, and send no GameNode credentials.

#### Scenario: Private address
- **WHEN** `upload_blog_image` is called with a URL whose host resolves to `127.0.0.1`, `10.0.0.5`, `169.254.169.254` or another non-public address
- **THEN** no connection is made to that address and the tool returns an error

#### Scenario: Redirect to an internal host
- **WHEN** a public URL redirects to a private address
- **THEN** the redirect is not followed and the tool returns an error

### Requirement: Create blog tags
`create_blog_tag` SHALL create a CMS tag with a name of 1 to 64 characters and return its id. A tag whose name already exists, ignoring case, SHALL be returned instead of duplicated.

#### Scenario: Existing tag name
- **WHEN** `create_blog_tag` is called with `Review` while the tag `review` exists
- **THEN** no tag is created and the result returns the existing tag's id

### Requirement: Create and edit drafts
`create_blog_article` SHALL create an article whose author is the acting user, with optional cover file id, tag ids, game id and rating, and at least one translation saved as `draft`. `update_blog_article` SHALL change an article's cover, tags, game and rating. `save_blog_translation` SHALL create or update one locale's title, content, excerpt and cover alt text without changing its publication status.

#### Scenario: New article stays draft
- **WHEN** `create_blog_article` is called with an English translation
- **THEN** the article exists in the CMS with that translation in `draft` and the public blog does not show it

#### Scenario: Editing does not publish
- **WHEN** `save_blog_translation` updates a draft translation's content
- **THEN** the translation stays `draft`

### Requirement: Blog content format
Translation content SHALL be accepted as HTML and sanitized with the public blog's allowed tags, attributes and URL schemes before it is written, so stored content never holds markup the public blog would strip. Locales SHALL be `en` or `pt-BR`. References to unknown tags, files or games SHALL be refused before writing.

#### Scenario: Script in content
- **WHEN** `save_blog_translation` is called with content containing `<script>` and an `onclick` attribute
- **THEN** the stored content contains neither, and the allowed paragraphs and headings remain

#### Scenario: Unsupported locale
- **WHEN** `save_blog_translation` is called with locale `es`
- **THEN** the tool returns a validation error and nothing is written

### Requirement: Publish and unpublish translations
`set_blog_translation_status` SHALL set one translation to `published` (publication time defaulting to now) or `draft`, leaving other translations unchanged. Publication SHALL pass the CMS's publication validation; a validation failure SHALL return its reason and keep the draft. Unpublishing a live translation SHALL need `confirm: true`.

#### Scenario: Publish English only
- **WHEN** an editor publishes the English translation while Portuguese is a draft
- **THEN** English becomes publicly eligible within the delivery cache window and Portuguese stays unavailable

#### Scenario: Missing cover
- **WHEN** `set_blog_translation_status` publishes a translation of an article without a cover
- **THEN** the tool returns the CMS reason that an author and cover are required, and the translation stays `draft`

#### Scenario: Unpublish without confirmation
- **WHEN** `set_blog_translation_status` sets a published translation to `draft` without `confirm`
- **THEN** the translation stays published and the result previews the change

### Requirement: Delete blog articles
`delete_blog_article` SHALL be annotated destructive and need `confirm: true`. Without it, it SHALL return a preview naming the article's titles and published locales. With it, it SHALL permanently delete the article, its translations and its tag links, published or not, while keeping uploaded files and tags.

#### Scenario: Delete a published article
- **WHEN** an editor calls `delete_blog_article` with `confirm: true` for an article with a published English translation
- **THEN** the article and both translations are gone, the public blog stops listing it within the delivery cache window, and its cover file still exists

#### Scenario: Delete without confirmation
- **WHEN** `delete_blog_article` is called without `confirm`
- **THEN** nothing is deleted and the result lists the titles and the published locales that would be removed

### Requirement: Publishing without the CMS
An editor SHALL be able to publish a complete article with a cover and inline images, using only MCP tools.

#### Scenario: Full article over MCP
- **WHEN** an editor uploads a cover and an inline image with `upload_blog_image`, creates the article with that cover, saves a translation whose content uses the inline image's asset path with alt text, and publishes it
- **THEN** the public blog serves the article with both images, and nobody opened the CMS

### Requirement: Blog writes are audited
Every blog write SHALL be recorded in the MCP staff audit log with the acting GameNode user, so edits made with the shared editorial credential stay attributable.

#### Scenario: Two editors edit through MCP
- **WHEN** two editors each save a translation through MCP
- **THEN** each audit record names the editor who made the change
