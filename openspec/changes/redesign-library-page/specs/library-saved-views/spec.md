# Spec Delta

## Purpose

Stores a user's named library views on their account, so a filter, sort, grouping and layout
combination opens the same way on every device.

## ADDED Requirements

### Requirement: Saved view contents
A saved view SHALL hold a name of 1 to 80 characters, the library page's URL query of at most 2,048 characters, whether it shows in the sidebar, and whether the library opens in it. The server SHALL store the query as given and SHALL NOT interpret it.

#### Scenario: Save the current view
- **WHEN** the owner saves "PC · 10 h ou mais" with query `platforms=6&playtimeMinSeconds=36000&layout=table`
- **THEN** listing their views returns that name and exactly that query

#### Scenario: Query too long
- **WHEN** the owner sends a query of 2,049 characters
- **THEN** the API returns 400 and nothing is stored

### Requirement: Saved views are private to their owner
Only the signed-in owner SHALL list, create, rename, update, reorder or delete their saved views. Views SHALL never appear to other users. Ids of another user's views SHALL behave as not found.

#### Scenario: Another user's view
- **WHEN** a user updates a view id that belongs to someone else
- **THEN** the API returns 404 and the view is unchanged

#### Scenario: Anonymous caller
- **WHEN** an anonymous caller lists saved views
- **THEN** the API returns 401

### Requirement: Saved view limit
A user SHALL have at most 50 saved views. Creating one more SHALL return 400 and store nothing.

#### Scenario: Fifty-first view
- **WHEN** a user with 50 views creates another
- **THEN** the API returns 400

### Requirement: One default view
At most one of a user's views SHALL open the library. Marking a view as the default SHALL clear the flag on the previous default in the same request.

#### Scenario: Switch default
- **WHEN** "Backlog < 10 h" is the default and the owner marks "Para o Steam Deck" as default
- **THEN** only "Para o Steam Deck" is the default

### Requirement: Saved view order
Listing SHALL return views in the owner's chosen order, new views SHALL go last, and the owner SHALL be able to set the full order in one request.

#### Scenario: Reorder views
- **WHEN** the owner sends their three view ids in reverse order
- **THEN** listing returns them in that order
