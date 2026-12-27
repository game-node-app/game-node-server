const resource = [
    "id",
    "name",
    "slug",
    "checksum",
    "url",
    "created_at",
    "updated_at",
];
const image = [
    "id",
    "alpha_channel",
    "animated",
    "height",
    "image_id",
    "url",
    "width",
    "checksum",
];
const platform = [
    "id",
    "abbreviation",
    "alternative_name",
    "category",
    "checksum",
    "generation",
    "name",
    "created_at",
    "updated_at",
];
const company = [
    "id",
    "change_date",
    "change_date_category",
    "checksum",
    "country",
    "created_at",
    "description",
    "name",
    "parent",
    "slug",
    "start_date",
    "start_date_category",
    "updated_at",
    "url",
];
const expand = (prefix: string, fields: readonly string[]) =>
    fields.map((field) => `${prefix}.${field}`);

/** What `resolveReleaseDatePrecision` reads besides `first_release_date`. */
export const RELEASE_DATE_FIELDS = [
    "release_dates.date",
    "release_dates.date_format.format",
];

/** Explicit fields consumed by entity columns and deprecated-field conversion. */
export const IGDB_CATALOG_FIELDS = [
    "id",
    "name",
    "slug",
    "checksum",
    "aggregated_rating",
    "aggregated_rating_count",
    "total_rating",
    "total_rating_count",
    "status",
    "category",
    "game_type",
    "game_status",
    "summary",
    "storyline",
    "url",
    "first_release_date",
    ...RELEASE_DATE_FIELDS,
    "version_parent",
    "version_title",
    "updated_at",
    ...["cover", "screenshots", "artworks"].flatMap((key) =>
        expand(key, image),
    ),
    ...expand("videos", ["id", "game", "name", "video_id", "checksum"]),
    ...[
        "game_modes",
        "themes",
        "player_perspectives",
        "genres",
        "franchises",
        "keywords",
        "game_engines",
    ].flatMap((key) => expand(key, resource)),
    ...expand("game_localizations", [
        "id",
        "name",
        "checksum",
        "created_at",
        "updated_at",
    ]),
    ...expand("platforms", platform),
    ...["expanded_games", "dlcs", "expansions", "similar_games"].flatMap(
        (key) => expand(key, ["id", "name", "slug", "checksum"]),
    ),
    ...expand("alternative_names", ["id", "name", "comment", "checksum"]),
    ...expand("external_games", [
        "id",
        "uid",
        "category",
        "media",
        "checksum",
        "name",
        "url",
        "year",
        "created_at",
        "updated_at",
        "external_game_source",
        "game_release_format",
    ]),
    ...expand("involved_companies", [
        "id",
        "checksum",
        "developer",
        "porting",
        "publisher",
        "supporting",
        "created_at",
        "updated_at",
    ]),
    ...expand("involved_companies.company", company),
    ...expand("involved_companies.company.logo", image),
    ...expand("game_engines.platforms", platform),
    ...expand("game_engines.companies", company),
    ...expand("game_engines.companies.logo", image),
] as const;

export const IGDB_CATALOG_UNUSED_SOURCE_FIELDS = [
    "parent_game",
    "collections.*",
    "language_supports.*",
    "age_ratings.*",
] as const;
