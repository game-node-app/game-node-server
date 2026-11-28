# Spec Delta

## MODIFIED Requirements

### Requirement: Per-tool scopes
Each tool SHALL require one scope:
- `games:read` for `search_games` and `get_game`
- `library:read` for `get_library_entry` and `list_collections`
- `library:write` for `add_game_to_library`
- `reviews:write` for `review_game`
- `posts:write` for `create_post`

Tools added by other MCP capabilities SHALL each require the one scope their capability names. A call whose token lacks the scope SHALL be refused with HTTP 403 and an `insufficient_scope` challenge naming it.

#### Scenario: Missing write scope
- **WHEN** a client whose token holds only `games:read` calls `create_post`
- **THEN** the response is HTTP 403 with `WWW-Authenticate` error `insufficient_scope` and `scope="posts:write"`, and no post is created

#### Scenario: Missing scope on a new tool
- **WHEN** a client whose token holds only `games:read library:read` calls `manage_follow`
- **THEN** the response is HTTP 403 with `WWW-Authenticate` error `insufficient_scope` and `scope="social:write"`, and no follow is registered

### Requirement: Acting user identity
Every tool SHALL act as the user in the token's `sub` claim, and no tool SHALL accept an input that changes who acts. Tools that read another user's public data, or staff tools that act on a target user, MAY take that user's id as the target; permissions, visibility and ownership checks SHALL always be evaluated for the acting user.

#### Scenario: Library lookup uses the token's user
- **WHEN** user A's client calls `get_library_entry` for a game
- **THEN** the result reflects user A's library only

#### Scenario: Target user id does not change the actor
- **WHEN** user A's client calls `manage_follow` with `action: "follow"` and user B's id
- **THEN** user A follows user B, and nothing is done on user B's behalf

### Requirement: Write tools are marked as such
Write tools SHALL be annotated `readOnlyHint: false`, and their descriptions SHALL state that they publish or change GameNode data. Tools that delete data, lock out users, change roles or revoke access SHALL also be annotated `destructiveHint: true`; other write tools SHALL be annotated `destructiveHint: false`. Read tools SHALL be annotated `readOnlyHint: true`.

#### Scenario: Client inspects annotations
- **WHEN** a client lists tools
- **THEN** `create_post`, `review_game` and `add_game_to_library` carry `readOnlyHint: false`, and the four read tools carry `readOnlyHint: true`

#### Scenario: Destructive tool annotation
- **WHEN** a client lists tools
- **THEN** `remove_game_from_library` and `delete_post` carry `readOnlyHint: false` and `destructiveHint: true`

### Requirement: Plain-text content storage
User text written through MCP tools SHALL be treated as plain text. For fields the website stores as rich text (reviews, posts, comments), the text SHALL be HTML-escaped and paragraphs separated by blank lines wrapped in `<p>` before storage; fields stored as plain text (bio, names, reasons) SHALL be stored as given. Blog content follows `mcp-blog-tools`.

#### Scenario: Markup in content
- **WHEN** a post's content contains `<img src=x onerror=alert(1)>`
- **THEN** the stored post shows that text literally and contains no `img` element

#### Scenario: Paragraphs
- **WHEN** review content is `Great game.\n\nToo short.`
- **THEN** the stored content is `<p>Great game.</p><p>Too short.</p>`

#### Scenario: Comment markup
- **WHEN** `create_comment` is called with content `<b>hi</b>`
- **THEN** the stored comment is `<p>&lt;b&gt;hi&lt;/b&gt;</p>`

## ADDED Requirements

### Requirement: MCP request size
`/v1/mcp` SHALL accept request bodies up to 14 MB so images can be uploaded as base64; every other route SHALL keep the 1 MB limit. A body larger than 1 MB SHALL be read only after the bearer token has been verified, so an unauthenticated client cannot make the API buffer a large body.

#### Scenario: Large unauthenticated body
- **WHEN** a client without a valid token posts a 10 MB body to `/v1/mcp`
- **THEN** the response is HTTP 401 and the body is not parsed

#### Scenario: Large authenticated upload
- **WHEN** an editor's client with a valid token calls `upload_blog_image` with 8 MB of base64 data
- **THEN** the request is parsed and handled

#### Scenario: Other routes unchanged
- **WHEN** a client posts a 2 MB JSON body to `POST /v1/reviews`
- **THEN** the response is HTTP 413 as before
