# Spec Delta

## Purpose

Lets a signed-in user's AI assistant browse and manage game libraries, collections, imports, playtime, covers, platforms and the user's own reviews and posts, beyond the original library tools.

## ADDED Requirements

### Requirement: Browse library tool
With `library:read`, `list_library` SHALL accept an optional `user_id` (default the acting user), optional `status`, `collection_id`, favorites filter and pagination, and return entries with game id, name, status, platforms, favorite flag and dates. Another user's library SHALL respect that user's library visibility and per-entry visibility toward the acting user.

#### Scenario: Followers-only library
- **WHEN** the acting user lists the library of a user with `followers` visibility whom they do not follow
- **THEN** the tool returns an error stating the library is not visible, and no entries

#### Scenario: Own library with filter
- **WHEN** the acting user calls `list_library` with `status: "playing"`
- **THEN** only the acting user's entries with status `playing` are returned

### Requirement: Collection management tools
With `library:write`, `create_collection`, `update_collection` and `delete_collection` SHALL create, change and delete the acting user's collections (name, plain-text description, public flag, default status) with the same rules as `/v1/collections`. A collection owned by another user SHALL be refused. `delete_collection` SHALL be annotated destructive and keep the library entries themselves.

#### Scenario: Delete another user's collection
- **WHEN** `delete_collection` is called with a collection id owned by a different user
- **THEN** the tool returns an error and the collection still exists

#### Scenario: Delete own collection
- **WHEN** `delete_collection` is called for the acting user's collection holding three games
- **THEN** the collection is gone and the three games remain in the library

### Requirement: Library entry management tools
With `library:write`, `remove_game_from_library` SHALL delete the acting user's entry for a game and be annotated destructive. `set_library_favorite`, `set_library_entry_visibility` and `reorder_collection_entries` SHALL apply the same changes as the matching website routes, only to the acting user's entries.

#### Scenario: Remove a game
- **WHEN** `remove_game_from_library` is called for a game in the library
- **THEN** the entry is deleted with the same side effects as a website removal

#### Scenario: Game not in library
- **WHEN** `set_library_favorite` is called for a game the user has not added
- **THEN** the tool returns an error saying to add it with `add_game_to_library` first

### Requirement: Importer tools
With `library:read`, `list_importable_games` SHALL return, for a connected source, the importable games the website importer shows. With `library:write`, `import_games` SHALL import the selected items with the same selection rules and result counts as `POST /v1/importer/:source/import`. A source the user has not connected SHALL return an error.

#### Scenario: Import selected games
- **WHEN** `import_games` is called for a connected Steam account with two importable item ids
- **THEN** both games are added and the result reports the imported and skipped counts

#### Scenario: Source not connected
- **WHEN** `list_importable_games` is called for a source the user has not connected
- **THEN** the tool returns an error naming the source and no data

### Requirement: Connections and playtime reads
With `library:read`, `list_connections` SHALL return the acting user's connected platforms and their sync settings, without tokens or credentials. `get_playtime` SHALL return a user's playtime per game or for one game, respecting library visibility. With `library:write`, `update_connection_settings` SHALL change a connection's sync settings as the website does.

#### Scenario: No secrets in connections
- **WHEN** `list_connections` returns a PSN connection
- **THEN** the result has the platform, the linked account name and the settings, and no token or credential field

### Requirement: Cover, platform and recommendation tools
With `library:read`, `list_cover_options` SHALL return a game's available covers. With `library:write`, `manage_game_cover` SHALL accept `action` (`set` or `reset`) and change or reset the acting user's custom cover for a game. With `profile:write`, `set_preferred_platforms` SHALL add or remove preferred platforms. With `games:read`, `get_recommendations` SHALL return recommendations under the website's limit of 10 calls per 60 seconds.

#### Scenario: Cover option from another game
- **WHEN** `manage_game_cover` is called with `action: "set"` and a cover option that is not listed for that game
- **THEN** the tool returns an error stating the option is not available for the game, and nothing changes

### Requirement: Own review and post management
With `reviews:write`, `delete_review` SHALL delete one of the acting user's reviews. With `posts:write`, `delete_post` SHALL delete one of the acting user's posts. Both SHALL be annotated destructive, refuse items owned by others and remove the related activity as the website does.

#### Scenario: Delete another user's post
- **WHEN** `delete_post` is called with a post id written by a different user
- **THEN** the tool returns an error and the post still exists
