/**
 * Facets the library summary can return. Grouped facets return `{ value, count }` rows;
 * scalar facets return one number; collections return id, count and cover game ids.
 */
export enum LibrarySummaryFacet {
    Statuses = "statuses",
    Favorites = "favorites",
    Platforms = "platforms",
    Genres = "genres",
    Categories = "categories",
    Collections = "collections",
    OutsideAnyCollection = "outsideAnyCollection",
    Visibility = "visibility",
    ReleaseYears = "releaseYears",
    FinishYears = "finishYears",
    HasCustomCover = "hasCustomCover",
    HasReview = "hasReview",
    Unrated = "unrated",
    InCommon = "inCommon",
    TotalPlaytime = "totalPlaytime",
}

export const LIBRARY_SUMMARY_FACETS = Object.values(LibrarySummaryFacet);

export const GROUPED_LIBRARY_SUMMARY_FACETS = [
    LibrarySummaryFacet.Statuses,
    LibrarySummaryFacet.Platforms,
    LibrarySummaryFacet.Genres,
    LibrarySummaryFacet.Categories,
    LibrarySummaryFacet.Collections,
    LibrarySummaryFacet.Visibility,
    LibrarySummaryFacet.ReleaseYears,
    LibrarySummaryFacet.FinishYears,
] as const;

export type GroupedLibrarySummaryFacet =
    (typeof GROUPED_LIBRARY_SUMMARY_FACETS)[number];

export function isGroupedLibrarySummaryFacet(
    facet: LibrarySummaryFacet,
): facet is GroupedLibrarySummaryFacet {
    return (
        GROUPED_LIBRARY_SUMMARY_FACETS as readonly LibrarySummaryFacet[]
    ).includes(facet);
}
