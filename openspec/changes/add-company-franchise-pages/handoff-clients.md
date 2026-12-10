# Handoff: company and franchise pages

Read-only public API for the `game-node-clients` pages. Everything the new pages show
comes from four `GET` routes; the client owns the pages, the links on the game page,
the sitemap and the noindex rules.

- Change: `add-company-franchise-pages`
- Server: `game-node-server`, controller `GameCatalogPagesController`
- Swagger: `server_swagger.json` (`/v1/docs` when the server runs outside production)
- All examples below were captured on 2026-12-09 from a local server (`NODE_ENV=development`,
  port 5055) backed by the local copy of the production catalog. The field names, types and
  values are real responses, not invented ones.

## Routes

All routes are public, unauthenticated and read-only. Base prefix is `/v1`.

| Method | Path | Returns |
| --- | --- | --- |
| `GET` | `/v1/game/companies/:id` | `CompanyDetailsResponseDto` |
| `GET` | `/v1/game/companies/:id/games?role=&offset=&limit=` | `CatalogGamesPaginatedResponseDto` |
| `GET` | `/v1/game/franchises/:id` | `FranchiseDetailsResponseDto` |
| `GET` | `/v1/game/franchises/:id/games?offset=&limit=` | `CatalogGamesPaginatedResponseDto` |

### Parameters

- `:id` — IGDB numeric ID. `ParseIntPipe` plus a positive-integer check: a non-numeric or
  `<= 0` value returns `400` before any query runs.
- `role` (company games only) — `developer`, `publisher` or `any`. Default `any`
  (developer or publisher). Porting and supporting credits are never included.
  An unknown value returns `400`.
- `offset` — default `0`, maximum `10,000`. Above `10,000` returns `400`.
- `limit` — default `20`, values above `100` are silently clamped to `100` (they are not
  rejected). Use `pagination.totalPages` / `hasNextPage` instead of guessing.

Missing entity returns `404`. Error bodies keep the API's standard shape:

```json
{"message":"Company not found.","error":"Not Found","statusCode":404}
```

```json
{"message":["role must be one of the following values: developer, publisher, any"],"error":"Bad Request","statusCode":400}
```

## Company details

`GET /v1/game/companies/1012` (real response):

```json
{
    "id": 1012,
    "name": "FromSoftware",
    "slug": "fromsoftware",
    "description": "FromSoftware is a video game developer headquartered in Sasazuka, Shibuya, Tokyo, Japan, and a subsidiary of Kadokawa Corporation. It is known for the Souls series, Bloodborne, Sekiro: Shadows Die Twice, and Elden Ring.",
    "country": 392,
    "startDate": "1986-11-01T00:00:00.000Z",
    "startDateCategory": null,
    "url": "https://www.igdb.com/companies/fromsoftware",
    "logo": {
        "id": 1136,
        "url": "//images.igdb.com/igdb/image/upload/t_thumb/irwmnrvf0hny5wr0ap0d.jpg",
        "imageId": "irwmnrvf0hny5wr0ap0d",
        "width": 1772,
        "height": 155
    },
    "parent": {
        "id": 7707,
        "name": "Kadokawa Corporation",
        "slug": "kadokawa-corporation",
        "logo": {
            "id": 16391,
            "url": "//images.igdb.com/igdb/image/upload/t_thumb/clcnb.jpg",
            "imageId": "clcnb",
            "width": 1200,
            "height": 491
        }
    },
    "subsidiaries": [],
    "developedCount": 127,
    "publishedCount": 86,
    "franchises": [
        {"id": 1124, "name": "Dark Souls", "slug": "dark-souls", "gameCount": 12},
        {"id": 8190, "name": "Elden Ring", "slug": "elden-ring", "gameCount": 3},
        {"id": 824, "name": "Monster Hunter", "slug": "monster-hunter", "gameCount": 3}
    ]
}
```

Field notes:

- `description`, `country`, `startDate`, `startDateCategory`, `url`, `logo`, `parent` are
  nullable. `startDateCategory` ("precision of the founding date, as stored") is `null`
  throughout the current catalog copy; render the date without a precision label.
- `logo.url` is protocol-relative (`//images.igdb.com/...`); prefix it with `https:`.
  The stored URL uses the small `t_thumb` preset, so it is a fallback, not a hero image.
- `country` is the **IGDB ISO 3166-1 numeric code**, not a name and not an alpha-2 code
  (see "Country codes" below).
- `parent` and every `subsidiaries` entry are `{id, name, slug, logo}`. Subsidiaries are
  ordered by name and capped at 50.
- `developedCount` / `publishedCount` are distinct eligible games per role; a game the
  company both developed and published counts once in each (so they can overlap).
- `franchises` contains at most 12 entries and only franchises with `gameCount >= 2`
  of **this company's** eligible games. `gameCount` is not the franchise's global total;
  call the franchise details route for that. Ordered by `gameCount` desc, then name.

For scale, the same route for Nintendo (`70`) returns
`developedCount: 324`, `publishedCount: 1877`, 8 subsidiaries (HAL Laboratory, Monolith
Soft, Nintendo Australia, Nintendo of America, Nintendo of Europe, Nintendo R&D1, Shiver
Entertainment, The Pokémon Company) and starts its franchise list with Mario 371,
Pokémon 141, Donkey Kong 106. Electronic Arts (`1`) returns
`developedCount: 114`, `publishedCount: 1022`, 29 subsidiaries and FIFA 47 first.

## Franchise details

`GET /v1/game/franchises/1124` (real response):

```json
{
    "id": 1124,
    "name": "Dark Souls",
    "slug": "dark-souls",
    "url": "https://www.igdb.com/franchises/dark-souls",
    "gameCount": 14
}
```

`gameCount` counts the franchise's eligible games and always equals
`/v1/game/franchises/:id/games` `pagination.totalItems`.

## Game lists

`GET /v1/game/companies/70/games?limit=20&offset=0` (real response, `data` truncated
to its first three items; `data` has 20 items):

```json
{
    "data": [
        {
            "id": 7346,
            "name": "The Legend of Zelda: Breath of the Wild",
            "slug": "the-legend-of-zelda-breath-of-the-wild",
            "category": 0,
            "status": 0,
            "firstReleaseDate": "2017-03-03T00:00:00.000Z",
            "cover": {
                "id": 172453,
                "height": 1240,
                "imageId": "co3p2d",
                "url": "//images.igdb.com/igdb/image/upload/t_thumb/co3p2d.jpg",
                "width": 930
            },
            "source": "MYSQL"
        },
        {
            "id": 1029,
            "name": "The Legend of Zelda: Ocarina of Time",
            "slug": "the-legend-of-zelda-ocarina-of-time",
            "category": 0,
            "status": 0,
            "firstReleaseDate": "1998-11-21T00:00:00.000Z",
            "cover": {
                "id": 170637,
                "height": 2000,
                "imageId": "co3nnx",
                "url": "//images.igdb.com/igdb/image/upload/t_thumb/co3nnx.jpg",
                "width": 1500
            },
            "source": "MYSQL"
        },
        {
            "id": 1074,
            "name": "Super Mario 64",
            "slug": "super-mario-64",
            "category": 0,
            "status": 0,
            "firstReleaseDate": "1996-06-23T00:00:00.000Z",
            "cover": {
                "id": 329251,
                "height": 800,
                "imageId": "co721v",
                "url": "//images.igdb.com/igdb/image/upload/t_thumb/co721v.jpg",
                "width": 600
            },
            "source": "MYSQL"
        }
    ],
    "pagination": {
        "totalItems": 1897,
        "totalPages": 95,
        "hasNextPage": true
    }
}
```

`GET /v1/game/franchises/1124/games?limit=20&offset=0` (real response, `data` truncated
to its first three items; this franchise has 14, so `totalPages` is 1):

```json
{
    "data": [
        {
            "id": 11133,
            "name": "Dark Souls III",
            "slug": "dark-souls-iii",
            "category": 0,
            "status": 0,
            "firstReleaseDate": "2016-03-24T00:00:00.000Z",
            "cover": {
                "id": 525397,
                "height": 1160,
                "imageId": "cob9ed",
                "url": "//images.igdb.com/igdb/image/upload/t_thumb/cob9ed.jpg",
                "width": 870
            },
            "source": "MYSQL"
        },
        {
            "id": 2155,
            "name": "Dark Souls",
            "slug": "dark-souls",
            "category": 0,
            "status": 0,
            "firstReleaseDate": "2011-09-22T00:00:00.000Z",
            "cover": {
                "id": 89684,
                "height": 1333,
                "imageId": "co1x78",
                "url": "//images.igdb.com/igdb/image/upload/t_thumb/co1x78.jpg",
                "width": 1000
            },
            "source": "MYSQL"
        },
        {
            "id": 2368,
            "name": "Dark Souls II",
            "slug": "dark-souls-ii",
            "category": 0,
            "status": 0,
            "firstReleaseDate": "2014-03-11T00:00:00.000Z",
            "cover": {
                "id": 558315,
                "height": 808,
                "imageId": "cobysr",
                "url": "//images.igdb.com/igdb/image/upload/t_thumb/cobysr.jpg",
                "width": 604
            },
            "source": "MYSQL"
        }
    ],
    "pagination": {
        "totalItems": 14,
        "totalPages": 1,
        "hasNextPage": false
    }
}
```

The game item is the lean shape: `id`, `name`, `slug`, `category`, `status`,
`firstReleaseDate`, `cover`, `source`. It is **not** the full `Game` entity from other
endpoints: `summary`, `createdAt`, relations and so on are not returned. `cover` is
nullable; `firstReleaseDate` is nullable (unknown release dates sort last).
`source` is `MYSQL` for these lists.

`category` is always one of the eligible values:

| Value | Category |
| --- | --- |
| `0` | Main game |
| `4` | Standalone expansion |
| `8` | Remake |
| `9` | Remaster |
| `10` | Expanded game |

`status` is the IGDB status: `0` Released, `2` Alpha, `3` Beta, `4` Early Access,
`5` Offline, `6` Cancelled, `7` Rumored, `8` Delisted. It is not filtered by these
routes, so check it before showing a release badge.

### Ordering

Every page uses the same order: IGDB combined rating count
(`COALESCE(totalRatingCount, aggregatedRatingCount, 0)`) descending, then first release
date descending with unknown dates last, then ID descending. It is a stable "best known
first" order, not a relevance score; there is no sort parameter yet.

## Eligibility rule (why some games are missing)

A game is listed and counted only when:

- its category is `Main`, `StandaloneExpansion`, `Remake`, `Remaster` or `ExpandedGame`; and
- it does not carry the IGDB mature theme (theme ID 42).

Excluded categories: DLC/add-on, expansion, bundle, mod, episode, season, port, fork,
pack and update. Lists, page totals, company role counts, franchise `gameCount` and the
derived franchise list all use this one rule, so a list and its total always agree.

## Country codes

`country` is the ISO 3166-1 **numeric** code stored by IGDB, or `null` (about 69% of
companies have no country). The API does not translate it. Keep a numeric-to-name table
in the client; do not treat it as an alpha-2 code and do not derive it from the locale.
Values observed in the catalog copy:

| Code | Country |
| --- | --- |
| `392` | Japan |
| `840` | United States |
| `826` | United Kingdom |
| `276` | Germany |
| `250` | France |
| `124` | Canada |
| `76` | Brazil |

## Suggested client URLs

Use the numeric ID as the route key and the returned slug for readability:

- company: `/company/:id/:slug` — e.g. `/company/1012/fromsoftware`, `/company/70/nintendo`
- franchise: `/franchise/:id/:slug` — e.g. `/franchise/1124/dark-souls`
- games: keep the existing `/game/:id/:slug` client route.

Accept `/company/:id` too and `301` to the canonical ID-plus-slug URL when the slug is
missing or different. Do not resolve by slug on the server: it is cosmetic here, and the
ID is the only unique key. Links from the game page (developers, publishers, franchise),
from company details (parent, subsidiaries, franchises) and from franchise pages all live
in `game-node-clients`; this API only returns the IDs and slugs.

## noindex / sitemap suggestion

There is no sitemap endpoint and no page-level SEO logic in the server. For entity pages,
use the counts already returned:

- Company indexable score: `developedCount + publishedCount`. Recommend
  `noindex, follow` below `3`, index at `3` or more, and list only indexable companies
  in the sitemap. The sum can count a game the company both developed and published
  twice, so it is a conservative threshold, not an exact distinct-game count.
- Franchise indexable score: `gameCount`. Recommend `noindex, follow` below `2`, index
  at `2` or more, and sitemap only those.
- Add canonical URLs in the ID-plus-slug form; treat `?role=` filtered company views as
  the same canonical page, and do not add filtered/paginated URLs to the sitemap.
- A company with zero eligible games must still render (the details endpoint returns it)
  but should be `noindex, follow`.

The initial catalog copy has many thin entities (60% of companies have a single game),
so applying the thresholds before submitting sitemaps matters.

## Caching and freshness

Responses are cached server-side for one hour per route, role and page (`offset`/`limit`
included). Catalog rows only change through the IGDB sync, so up to an hour of staleness
is expected. A missing entity (404) is never cached. The client can use normal HTTP
caching on top.

## Swagger check

How the examples above were verified: the local server was started with
`NODE_ENV=development` (which rewrites `server_swagger.json`), the four routes were
called, and every captured response was validated field by field against
`components.schemas` in `server_swagger.json`. The relevant schemas are
`CompanyDetailsResponseDto`, `CompanySummaryDto`, `CompanyLogoDto`,
`CompanyFranchiseDto`, `FranchiseDetailsResponseDto`, `CatalogGamesPaginatedResponseDto`,
`CatalogGameDto`, `CatalogGameCoverDto` and `PaginationInfo`. All fields and types in
the examples match, including the nullable `description`, `country`, `startDate`,
`startDateCategory`, `url`, `logo`, `parent`, `firstReleaseDate` and `cover`. Query
parameters (`role`, `offset`, `limit`, and the `10,000` offset maximum) are also present
in the generated paths; the `limit` maximum of 100 is enforced by a clamp, so Swagger
does not list it as a validation error.
