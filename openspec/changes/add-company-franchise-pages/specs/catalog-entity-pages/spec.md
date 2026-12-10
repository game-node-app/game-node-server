# Spec Delta

## Purpose

Lets anyone browse catalog entities other than games, starting with companies and franchises, together with their eligible games and their relations to each other, using only data the IGDB catalog sync already stores.

## ADDED Requirements

### Requirement: Catalog entity reads are public
Company and franchise reads SHALL be available without authentication and SHALL address entities by their numeric IGDB ID. An ID that is not a positive integer SHALL be rejected as a bad request, and an ID with no stored entity SHALL return not found. Reads SHALL NOT change catalog data.

#### Scenario: Anonymous visitor opens a company
- **WHEN** an unauthenticated request asks for an existing company ID
- **THEN** the company details are returned

#### Scenario: Unknown ID
- **WHEN** a request asks for a company or franchise ID that does not exist
- **THEN** the response is not found

#### Scenario: Malformed ID
- **WHEN** the requested ID is not a positive integer
- **THEN** the response is a bad request and no catalog query runs

### Requirement: Eligible games
A game SHALL be eligible for listing and counting when its category is main game, standalone expansion, remake, remaster or expanded game, and it does not carry the mature theme. DLCs, expansions, bundles, packs, ports, forks, mods, episodes, seasons and updates SHALL NOT be listed or counted.

#### Scenario: Company has a port and a DLC
- **WHEN** a company developed a main game, a port of it and a DLC for it
- **THEN** only the main game is listed and counted

#### Scenario: Mature-themed game
- **WHEN** an otherwise eligible game carries the mature theme
- **THEN** it is not listed or counted in any company or franchise read

### Requirement: Company details
Company details SHALL include ID, name, slug, description, country code, founding date and its precision category, IGDB URL and logo when stored. They SHALL include the parent company and the subsidiaries (companies whose parent is this company) as ID, name, slug and logo, ordered by name and capped at 50.

#### Scenario: Subsidiary links both ways
- **WHEN** company B's stored parent is company A
- **THEN** A's details list B among its subsidiaries and B's details name A as its parent

#### Scenario: Missing optional data
- **WHEN** a company has no description, logo, country, founding date or parent
- **THEN** those fields are null and the subsidiaries list is empty when no company names it as parent

### Requirement: Company role counts
Company details SHALL report how many distinct eligible games the company developed and how many it published. A game for which the company has both roles SHALL count once in each.

#### Scenario: Developer and publisher of the same game
- **WHEN** a company both developed and published one eligible game and only published another
- **THEN** the developed count is 1 and the published count is 2

#### Scenario: Company with only ineligible games
- **WHEN** every game linked to a company is a DLC, port or mature-themed game
- **THEN** both counts are 0 and the details are still returned

### Requirement: Company franchises
Company details SHALL list up to 12 franchises that contain at least two distinct eligible games the company developed or published, each with ID, name, slug and that game count. They SHALL be ordered by game count descending, then name.

#### Scenario: One-off licensed game
- **WHEN** a company developed one eligible game in a franchise and several in another
- **THEN** only the franchise with two or more of its eligible games is listed

#### Scenario: Many franchises
- **WHEN** a company qualifies for more than 12 franchises
- **THEN** the 12 with the most of its eligible games are returned

### Requirement: Company games by role
The company games read SHALL return a page of the company's distinct eligible games and the total for the selected role: developer, publisher, or either (the default). An unsupported role SHALL be rejected as a bad request.

#### Scenario: Developer filter
- **WHEN** a company developed game A and only published game B, and the request selects the developer role
- **THEN** the page contains A and not B and the total is 1

#### Scenario: Both roles on one game
- **WHEN** a company developed and published the same game and no role is selected
- **THEN** that game appears once and counts once

### Requirement: Franchise details and games
Franchise details SHALL include ID, name, slug, IGDB URL and the number of its eligible games. The franchise games read SHALL return a page of its eligible games and their total.

#### Scenario: Franchise with DLC
- **WHEN** a franchise contains three main games and two DLCs
- **THEN** its game count is 3 and the games read lists those three games

### Requirement: Game list ordering and shape
Company and franchise game lists SHALL order games by IGDB combined rating count (`COALESCE(totalRatingCount, aggregatedRatingCount, 0)`) descending, then first release date descending with unknown dates last, then ID descending. Each game SHALL include ID, name, slug, category, status, first release date and IGDB cover.

#### Scenario: Unrated catalog behind rated games
- **WHEN** a company has hundreds of unrated games and a few rated ones
- **THEN** the rated games come first, most rated first

#### Scenario: Same rating count
- **WHEN** two games have the same rating count
- **THEN** the more recently released one comes first

### Requirement: Game list pagination
Company and franchise game lists SHALL use the API's standard page bounds: limit default 20, values above 100 capped at 100; offset default 0, values above 10,000 rejected as a bad request. They SHALL return the page with the total item count and whether a next page exists, in the standard pagination format.

#### Scenario: Last page
- **WHEN** a company has 45 eligible games and the request asks for offset 40 and limit 20
- **THEN** 5 games are returned and there is no next page

#### Scenario: Oversized limit
- **WHEN** a request asks for a limit of 500
- **THEN** at most 100 games are returned

#### Scenario: Offset too deep
- **WHEN** a request asks for offset 20,000
- **THEN** it is rejected as a bad request
