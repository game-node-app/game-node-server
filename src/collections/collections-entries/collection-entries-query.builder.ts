import { HttpException, HttpStatus } from "@nestjs/common";
import { Brackets, EntityManager, SelectQueryBuilder } from "typeorm";
import { CollectionEntry } from "./entities/collection-entry.entity";
import { FindCollectionEntriesDto } from "./dto/find-collection-entries.dto";
import { FindCollectionEntriesOrderBy } from "./dto/collection-entries-order-by.dto";
import { Game } from "../../game/game-repository/entities/game.entity";
import { Review } from "../../reviews/entities/review.entity";
import { EGameCategory } from "../../game/game-repository/game-repository.constants";
import { LibraryVisibility } from "../../libraries/library-visibility.constants";
import { normalizeGameSearchQuery } from "../../search/search.service";
import type { ObjectLiteral } from "typeorm";
import type { LibraryAccess } from "../../libraries/library-visibility.constants";
import { countedPlaytimeSql } from "../../playtime/counted-playtime";

const DEFAULT_GAME_FILTER_CATEGORIES = [
    EGameCategory.Main,
    EGameCategory.Remaster,
    EGameCategory.Remake,
    EGameCategory.ExpandedGame,
];

const LAST_ACTIVITY_SQL = `GREATEST(
    ce.createdAt,
    COALESCE(ce.plannedAt, ce.createdAt),
    COALESCE(ce.startedAt, ce.createdAt),
    COALESCE(ce.finishedAt, ce.createdAt),
    COALESCE(ce.droppedAt, ce.createdAt),
    COALESCE(pt.lastPlayed, ce.createdAt)
)`;

export type CollectionEntriesScope =
    | { type: "library" | "favorites"; ownerId: string }
    | { type: "collection"; ownerId: string; collectionId: string };

export type CollectionEntriesQueryParams = {
    scope: CollectionEntriesScope;
    access: LibraryAccess;
    viewerId: string | undefined;
    dto: FindCollectionEntriesDto;
};

type FilterGroup = { sql: string; params?: ObjectLiteral };

/**
 * WHERE-only query over the target library's entries, shared by the listings, the summary and
 * bulk selection so their counts always agree. Add sort joins with `applyCollectionEntriesSort`
 * after counting.
 */
export function buildCollectionEntriesQuery(
    manager: EntityManager,
    params: CollectionEntriesQueryParams,
): SelectQueryBuilder<CollectionEntry> {
    const { scope, access, viewerId, dto } = params;
    const isVisitor = viewerId !== scope.ownerId;

    if (dto.orderBy?.userCustom !== undefined && scope.type !== "collection") {
        throw new HttpException(
            "userCustom ordering is only available in a collection listing.",
            HttpStatus.BAD_REQUEST,
        );
    }

    const query = manager
        .createQueryBuilder(CollectionEntry, "ce")
        .innerJoin(Game, "g", "g.id = ce.gameId");

    query.andWhere("ce.libraryUserId = :ceOwnerId", {
        ceOwnerId: scope.ownerId,
    });

    const levels = resolveListingVisibilityLevels(access, dto);
    if (levels.length === 0) {
        query.andWhere("1 = 0");
    } else {
        query.andWhere("ce.visibility IN (:...ceVisibleLevels)", {
            ceVisibleLevels: levels,
        });
    }

    if (scope.type === "favorites") {
        query.andWhere("ce.isFavorite = 1");
    }
    if (scope.type === "collection") {
        query.andWhere(
            "EXISTS (SELECT 1 FROM collection_entry_collections_collection scopeMap WHERE scopeMap.collectionEntryId = ce.id AND scopeMap.collectionId = :scopeCollectionId)",
            { scopeCollectionId: scope.collectionId },
        );
    }

    addSearch(query, dto.search);

    // Default content types always narrow, even in `match=any` mode (spec: Filters).
    // Favorites list every favorited game, including DLCs and other add-ons.
    if (scope.type !== "favorites" && isDefaultGameFilter(dto.gameFilters)) {
        query.andWhere("g.category IN (:...defaultGameCategories)", {
            defaultGameCategories: DEFAULT_GAME_FILTER_CATEGORIES,
        });
    }

    const groups: FilterGroup[] = [];
    const addGroup = (sql: string, groupParams?: ObjectLiteral) =>
        groups.push({ sql, params: groupParams });

    if (dto.status?.length) {
        addGroup("ce.status IN (:...filterStatuses)", {
            filterStatuses: dto.status,
        });
    }

    if (dto.platformIds?.length) {
        addGroup(
            "EXISTS (SELECT 1 FROM collection_entry_owned_platforms_game_platform filteredPlatform WHERE filteredPlatform.collectionEntryId = ce.id AND filteredPlatform.gamePlatformId IN (:...filterPlatformIds))",
            { filterPlatformIds: dto.platformIds },
        );
    }

    if (dto.genreIds?.length) {
        addGroup(
            "EXISTS (SELECT 1 FROM game_genres_game_genre filteredGenre WHERE filteredGenre.gameId = ce.gameId AND filteredGenre.gameGenreId IN (:...filterGenreIds))",
            { filterGenreIds: dto.genreIds },
        );
    }

    // Collections and "outside any collection" are one group: a caller may want both.
    const collectionParts: string[] = [];
    const collectionParams: ObjectLiteral = {};
    if (dto.collectionIds?.length) {
        collectionParts.push(
            `EXISTS (SELECT 1 FROM collection_entry_collections_collection filteredMap INNER JOIN collection filteredCollection ON filteredCollection.id = filteredMap.collectionId WHERE filteredMap.collectionEntryId = ce.id AND filteredMap.collectionId IN (:...filterCollectionIds)${isVisitor ? " AND filteredCollection.isPublic = 1" : ""})`,
        );
        collectionParams.filterCollectionIds = dto.collectionIds;
    }
    if (dto.notInCollection) {
        collectionParts.push(
            isVisitor
                ? "NOT EXISTS (SELECT 1 FROM collection_entry_collections_collection filteredMap INNER JOIN collection filteredCollection ON filteredCollection.id = filteredMap.collectionId AND filteredCollection.isPublic = 1 WHERE filteredMap.collectionEntryId = ce.id)"
                : "NOT EXISTS (SELECT 1 FROM collection_entry_collections_collection filteredMap WHERE filteredMap.collectionEntryId = ce.id)",
        );
    }
    if (collectionParts.length) {
        addGroup(`(${collectionParts.join(" OR ")})`, collectionParams);
    }

    if (dto.hasCustomCover) {
        addGroup(
            "EXISTS (SELECT 1 FROM user_game_cover filteredCover WHERE filteredCover.userId = :coverOwnerId AND filteredCover.gameId = ce.gameId)",
            { coverOwnerId: scope.ownerId },
        );
    }

    if (dto.inCommon) {
        if (viewerId) {
            addGroup(
                "EXISTS (SELECT 1 FROM collection_entry commonEntry WHERE commonEntry.libraryUserId = :commonViewerId AND commonEntry.gameId = ce.gameId)",
                { commonViewerId: viewerId },
            );
        } else {
            query.andWhere("1 = 0");
        }
    }

    if (dto.isFavorite !== undefined) {
        addGroup("ce.isFavorite = :filterIsFavorite", {
            filterIsFavorite: dto.isFavorite ? 1 : 0,
        });
    }

    if (dto.hasReview !== undefined) {
        addGroup(
            dto.hasReview
                ? "EXISTS (SELECT 1 FROM review filteredReview WHERE filteredReview.collectionEntryId = ce.id)"
                : "NOT EXISTS (SELECT 1 FROM review filteredReview WHERE filteredReview.collectionEntryId = ce.id)",
        );
    }

    const ratingParts: string[] = [];
    const ratingParams: ObjectLiteral = {};
    if (dto.minRating !== undefined) {
        ratingParts.push(
            "EXISTS (SELECT 1 FROM review filteredReview WHERE filteredReview.collectionEntryId = ce.id AND filteredReview.rating >= :filterMinRating)",
        );
        ratingParams.filterMinRating = dto.minRating;
    }
    if (dto.includeUnrated) {
        ratingParts.push(
            "NOT EXISTS (SELECT 1 FROM review filteredReview WHERE filteredReview.collectionEntryId = ce.id)",
        );
    }
    if (ratingParts.length) {
        addGroup(`(${ratingParts.join(" OR ")})`, ratingParams);
    }

    if (
        dto.playtimeMinSeconds !== undefined ||
        dto.playtimeMaxSeconds !== undefined
    ) {
        ensurePlaytimeAggregate(query, scope.ownerId);
        const playtimeParts: string[] = [];
        const playtimeParams: ObjectLiteral = {};
        if (dto.playtimeMinSeconds !== undefined) {
            playtimeParts.push(
                "COALESCE(pt.seconds, 0) >= :filterPlaytimeMinSeconds",
            );
            playtimeParams.filterPlaytimeMinSeconds = dto.playtimeMinSeconds;
        }
        if (dto.playtimeMaxSeconds !== undefined) {
            playtimeParts.push(
                "COALESCE(pt.seconds, 0) <= :filterPlaytimeMaxSeconds",
            );
            playtimeParams.filterPlaytimeMaxSeconds = dto.playtimeMaxSeconds;
        }
        addGroup(`(${playtimeParts.join(" AND ")})`, playtimeParams);
    }

    if (dto.releaseYearFrom !== undefined || dto.releaseYearTo !== undefined) {
        const releaseParts: string[] = [];
        const releaseParams: ObjectLiteral = {};
        if (dto.releaseYearFrom !== undefined) {
            releaseParts.push(
                "YEAR(g.firstReleaseDate) >= :filterReleaseYearFrom",
            );
            releaseParams.filterReleaseYearFrom = dto.releaseYearFrom;
        }
        if (dto.releaseYearTo !== undefined) {
            releaseParts.push(
                "YEAR(g.firstReleaseDate) <= :filterReleaseYearTo",
            );
            releaseParams.filterReleaseYearTo = dto.releaseYearTo;
        }
        addGroup(`(${releaseParts.join(" AND ")})`, releaseParams);
    }

    if (dto.finishYearFrom !== undefined || dto.finishYearTo !== undefined) {
        const finishParts: string[] = [];
        const finishParams: ObjectLiteral = {};
        if (dto.finishYearFrom !== undefined) {
            finishParts.push("YEAR(ce.finishedAt) >= :filterFinishYearFrom");
            finishParams.filterFinishYearFrom = dto.finishYearFrom;
        }
        if (dto.finishYearTo !== undefined) {
            finishParts.push("YEAR(ce.finishedAt) <= :filterFinishYearTo");
            finishParams.filterFinishYearTo = dto.finishYearTo;
        }
        addGroup(`(${finishParts.join(" AND ")})`, finishParams);
    }

    if (dto.addedFrom !== undefined || dto.addedTo !== undefined) {
        const addedParts: string[] = [];
        const addedParams: ObjectLiteral = {};
        if (dto.addedFrom !== undefined) {
            addedParts.push("ce.createdAt >= :filterAddedFrom");
            addedParams.filterAddedFrom = dto.addedFrom;
        }
        if (dto.addedTo !== undefined) {
            addedParts.push("ce.createdAt <= :filterAddedTo");
            addedParams.filterAddedTo = dto.addedTo;
        }
        addGroup(`(${addedParts.join(" AND ")})`, addedParams);
    }

    if (
        scope.type !== "favorites" &&
        dto.gameFilters &&
        !isDefaultGameFilter(dto.gameFilters)
    ) {
        const gameParts: string[] = [];
        const gameParams: ObjectLiteral = {};
        // A bracket filter like gameFilters[category]=1 arrives as a scalar.
        const categories = asList(dto.gameFilters.category);
        if (categories.length) {
            gameParts.push("g.category IN (:...filterGameCategories)");
            gameParams.filterGameCategories = categories;
        }
        const statuses = asList(dto.gameFilters.status);
        if (statuses.length) {
            gameParts.push("g.status IN (:...filterGameStatuses)");
            gameParams.filterGameStatuses = statuses;
        }
        if (gameParts.length) {
            addGroup(`(${gameParts.join(" AND ")})`, gameParams);
        }
    }

    if (groups.length > 0) {
        if (dto.match === "any") {
            query.andWhere(
                new Brackets((brackets) => {
                    groups.forEach((group, index) => {
                        if (index === 0) {
                            brackets.where(group.sql, group.params);
                        } else {
                            brackets.orWhere(group.sql, group.params);
                        }
                    });
                }),
            );
        } else {
            for (const group of groups) {
                query.andWhere(group.sql, group.params);
            }
        }
    }

    return query;
}

/**
 * Visibility levels a listing may return: the viewer's access narrowed by the request's filter.
 * The hydration step reuses it so it cannot return an entry hidden after the id page.
 */
export function resolveListingVisibilityLevels(
    access: LibraryAccess,
    dto: FindCollectionEntriesDto,
): LibraryVisibility[] {
    return dto.visibility
        ? access.visibleEntryLevels.filter((level) =>
              dto.visibility!.includes(level),
          )
        : access.visibleEntryLevels;
}

/**
 * Adds the joins a sort expression needs and orders by it with NULLs last in both directions,
 * breaking ties on `ce.id` so pages never repeat. Call after `getCount()`.
 */
export function applyCollectionEntriesSort(
    query: SelectQueryBuilder<CollectionEntry>,
    params: CollectionEntriesQueryParams,
): void {
    const orderBy = params.dto.orderBy;
    const key = orderBy
        ? (Object.keys(orderBy)[0] as keyof FindCollectionEntriesOrderBy)
        : undefined;
    if (!orderBy || !key) {
        // The id page is LIMIT/OFFSET; without an order MySQL may repeat or skip rows.
        query.addOrderBy("ce.id", "ASC");
        return;
    }

    const direction = orderBy[key]?.toUpperCase() === "DESC" ? "DESC" : "ASC";
    let expression: string;

    switch (key) {
        case "addedDate":
            if (params.scope.type === "collection") {
                ensureSortMapJoin(query, params.scope.collectionId);
                expression = "sortMap.createdAt";
            } else {
                expression = "ce.createdAt";
            }
            break;
        case "releaseDate":
            expression = "g.firstReleaseDate";
            break;
        case "title":
            expression = "g.name";
            break;
        case "rating":
            ensureReviewJoin(query);
            expression = "r.rating";
            break;
        case "playtime":
            ensurePlaytimeAggregate(query, params.scope.ownerId);
            expression = "COALESCE(pt.seconds, 0)";
            break;
        case "lastActivity":
            ensurePlaytimeAggregate(query, params.scope.ownerId);
            expression = LAST_ACTIVITY_SQL;
            break;
        case "userCustom":
            if (params.scope.type !== "collection") {
                throw new HttpException(
                    "userCustom ordering is only available in a collection listing.",
                    HttpStatus.BAD_REQUEST,
                );
            }
            ensureSortMapJoin(query, params.scope.collectionId);
            expression = "sortMap.order";
            break;
    }

    query.addOrderBy(`(${expression} IS NULL)`, "ASC");
    query.addOrderBy(expression, direction);
    query.addOrderBy("ce.id", direction);
}

/** Per-owner playtime aggregate, joined on demand by a playtime filter or sort. */
export function ensurePlaytimeAggregate(
    query: SelectQueryBuilder<CollectionEntry>,
    ownerId: string,
): void {
    if (hasJoin(query, "pt")) return;
    // shortcut: aggregates playtime per request, denormalize onto collection_entry when a library passes 20k entries or listing p95 exceeds 150 ms
    query.leftJoin(
        `(SELECT owned.gameId, SUM(IF(${countedPlaytimeSql("owned")}, owned.totalPlaytimeSeconds, 0)) AS seconds, MAX(owned.lastPlayedDate) AS lastPlayed FROM user_playtime owned WHERE owned.profileUserId = :playtimeOwnerId GROUP BY owned.gameId)`,
        "pt",
        "pt.gameId = ce.gameId",
    );
    query.setParameter("playtimeOwnerId", ownerId);
}

function ensureReviewJoin(query: SelectQueryBuilder<CollectionEntry>): void {
    if (hasJoin(query, "r")) return;
    query.leftJoin(Review, "r", "r.collectionEntryId = ce.id");
}

/** The scope collection's map row, used by custom order and by a collection's added-date sort. */
function ensureSortMapJoin(
    query: SelectQueryBuilder<CollectionEntry>,
    collectionId: string,
): void {
    if (hasJoin(query, "sortMap")) return;
    query.leftJoin(
        "collection_entry_collections_collection",
        "sortMap",
        "sortMap.collectionEntryId = ce.id AND sortMap.collectionId = :sortCollectionId",
        { sortCollectionId: collectionId },
    );
}

function hasJoin(query: SelectQueryBuilder<CollectionEntry>, alias: string) {
    return query.expressionMap.joinAttributes.some(
        (join) => join.alias.name === alias,
    );
}

function addSearch(
    query: SelectQueryBuilder<CollectionEntry>,
    search?: string,
) {
    if (!search || search.trim() === "") return;
    const normalized = normalizeGameSearchQuery(search);
    if (!normalized) {
        query.andWhere("1 = 0");
        return;
    }

    // shortcut: scans the target listing; at ≥20k entries per library, switch to an id-page query or a per-library index and revisit if p95 exceeds 200 ms.
    query.andWhere(
        "(EXISTS (SELECT 1 FROM game searchGame WHERE searchGame.id = ce.gameId AND searchGame.searchName LIKE :librarySearch) OR EXISTS (SELECT 1 FROM game_alternative_name searchAlias WHERE searchAlias.gameId = ce.gameId AND searchAlias.searchName LIKE :librarySearch))",
        { librarySearch: `%${normalized}%` },
    );
}

function isDefaultGameFilter(
    gameFilters: FindCollectionEntriesDto["gameFilters"],
): boolean {
    const categories = asList(gameFilters?.category);
    if (categories.length === 0 || asList(gameFilters?.status).length)
        return false;
    const unique = new Set(categories);
    return (
        unique.size === DEFAULT_GAME_FILTER_CATEGORIES.length &&
        DEFAULT_GAME_FILTER_CATEGORIES.every((category) => unique.has(category))
    );
}

/** A filter sent once instead of as a list still binds as an array for `IN (:...)`. */
function asList<T>(value: T | T[] | undefined | null): T[] {
    if (value === undefined || value === null) return [];
    return Array.isArray(value) ? value : [value];
}
