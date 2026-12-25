import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, Repository } from "typeorm";
import { CollectionEntry } from "../entities/collection-entry.entity";
import { FindLibrarySummaryDto } from "./dto/find-library-summary.dto";
import {
    LibrarySummaryCollectionDto,
    LibrarySummaryFacetCountDto,
    LibrarySummaryResponseDto,
} from "./dto/library-summary-response.dto";
import {
    isGroupedLibrarySummaryFacet,
    LibrarySummaryFacet,
} from "./library-summary.constants";
import { buildCollectionEntriesQuery } from "../collection-entries-query.builder";
import { LibraryAccessService } from "../../../libraries/library-access.service";
import { normalizeGameSearchQuery } from "../../../search/search.service";
import type { CollectionEntriesQueryParams } from "../collection-entries-query.builder";
import { countedPlaytimeSql } from "../../../playtime/counted-playtime";

@Injectable()
export class LibrarySummaryService {
    constructor(
        @InjectRepository(CollectionEntry)
        private readonly collectionEntriesRepository: Repository<CollectionEntry>,
        private readonly libraryAccessService: LibraryAccessService,
    ) {}

    async findSummary(
        viewerId: string | undefined,
        targetUserId: string,
        dto: FindLibrarySummaryDto,
    ): Promise<LibrarySummaryResponseDto> {
        const facets = Array.from(new Set(dto.facets ?? []));

        // Same short-circuits as the listing: an unmatchable search and anonymous in-common
        // match nothing, even before the library access read.
        if (
            this.isUnmatchableSearch(dto.search) ||
            (dto.inCommon && !viewerId)
        ) {
            return emptySummary(facets);
        }

        const access = await this.libraryAccessService.resolve(
            viewerId,
            targetUserId,
        );
        if (!access.canViewLibrary) return emptySummary(facets);

        const params: CollectionEntriesQueryParams = {
            scope: { type: "library", ownerId: targetUserId },
            access,
            viewerId,
            dto,
        };

        // One connection for every facet: a burst of popover requests cannot hold more than
        // one pool slot each.
        const queryRunner =
            this.collectionEntriesRepository.manager.connection.createQueryRunner();
        await queryRunner.connect();
        try {
            return await this.querySummary(queryRunner.manager, params, facets);
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * One filtered materialization feeds every facet branch in a single statement: grouped
     * facets are one `GROUP BY` branch each, and collection previews are a window over the
     * entry-to-collection map. Sparse scalar facets start from the owner's own rows (covers,
     * reviews, playtime, collections) and `STRAIGHT_JOIN` the materialized entries, so they
     * probe the small owner set instead of every filtered entry.
     */
    private async querySummary(
        manager: EntityManager,
        params: CollectionEntriesQueryParams,
        facets: LibrarySummaryFacet[],
    ): Promise<LibrarySummaryResponseDto> {
        const requested = new Set(facets);
        const isOwner = params.viewerId === params.scope.ownerId;
        const isVisitor = !isOwner;

        const query = buildCollectionEntriesQuery(manager, params);
        query
            .select("ce.id", "id")
            .addSelect("ce.gameId", "gameId")
            .addSelect("ce.status", "status")
            .addSelect("ce.visibility", "visibility")
            .addSelect("ce.isFavorite", "isFavorite")
            .addSelect("g.category", "category")
            .addSelect("YEAR(g.firstReleaseDate)", "releaseYear")
            .addSelect("YEAR(ce.finishedAt)", "finishYear");
        const [filteredSql, filteredParameters] = query.getQueryAndParameters();

        const extraParameters: unknown[] = [];
        const branches: string[] = [];
        const countBranch = (facet: string, from: string) =>
            `SELECT '${facet}' AS facet, CAST(NULL AS CHAR CHARACTER SET utf8mb4) AS value, COUNT(*) AS count, CAST(NULL AS CHAR CHARACTER SET utf8mb4) AS gameIds ${from}`;
        const groupedBranch = (
            facet: LibrarySummaryFacet,
            expression: string,
            where = "",
        ) =>
            `SELECT '${facet}' AS facet, CAST(${expression} AS CHAR CHARACTER SET utf8mb4) AS value, COUNT(*) AS count, CAST(NULL AS CHAR CHARACTER SET utf8mb4) AS gameIds FROM filtered${where} GROUP BY ${expression}`;

        // Without it MySQL merges the CTE into every UNION branch and re-runs the library scan per facet.
        branches.push(
            `SELECT /*+ SET_VAR(optimizer_switch='derived_merge=off') */ 'total' AS facet, CAST(NULL AS CHAR CHARACTER SET utf8mb4) AS value, COUNT(*) AS count, CAST(NULL AS CHAR CHARACTER SET utf8mb4) AS gameIds FROM filtered`,
        );

        if (requested.has(LibrarySummaryFacet.Favorites)) {
            branches.push(
                countBranch(
                    LibrarySummaryFacet.Favorites,
                    "FROM filtered WHERE isFavorite = 1",
                ),
            );
        }
        if (requested.has(LibrarySummaryFacet.HasCustomCover)) {
            extraParameters.push(params.scope.ownerId);
            branches.push(
                countBranch(
                    LibrarySummaryFacet.HasCustomCover,
                    "FROM user_game_cover summaryCover STRAIGHT_JOIN filtered f ON f.gameId = summaryCover.gameId WHERE summaryCover.userId = ?",
                ),
            );
        }
        if (
            requested.has(LibrarySummaryFacet.HasReview) ||
            requested.has(LibrarySummaryFacet.Unrated)
        ) {
            extraParameters.push(params.scope.ownerId);
            branches.push(
                countBranch(
                    LibrarySummaryFacet.HasReview,
                    "FROM review summaryReview STRAIGHT_JOIN filtered f ON f.id = summaryReview.collectionEntryId WHERE summaryReview.profileUserId = ?",
                ),
            );
        }
        if (requested.has(LibrarySummaryFacet.OutsideAnyCollection)) {
            // Bounded by the owner's collections (and public ones for a visitor); never a
            // DISTINCT over every membership row in the database.
            const visibleCollectionFilter = isVisitor
                ? " AND summaryCollection.isPublic = 1"
                : "";
            extraParameters.push(params.scope.ownerId);
            branches.push(
                countBranch(
                    LibrarySummaryFacet.OutsideAnyCollection,
                    `FROM filtered f LEFT JOIN (SELECT DISTINCT summaryMap.collectionEntryId AS collectionEntryId FROM collection summaryCollection STRAIGHT_JOIN collection_entry_collections_collection summaryMap ON summaryMap.collectionId = summaryCollection.id WHERE summaryCollection.libraryUserId = ?${visibleCollectionFilter}) summaryMembership ON summaryMembership.collectionEntryId = f.id WHERE summaryMembership.collectionEntryId IS NULL`,
                ),
            );
        }
        if (
            requested.has(LibrarySummaryFacet.InCommon) &&
            !isOwner &&
            params.viewerId
        ) {
            extraParameters.push(params.viewerId);
            branches.push(
                countBranch(
                    LibrarySummaryFacet.InCommon,
                    "FROM filtered f STRAIGHT_JOIN (SELECT DISTINCT summaryCommonEntry.gameId AS gameId FROM collection_entry summaryCommonEntry WHERE summaryCommonEntry.libraryUserId = ?) summaryCommon ON summaryCommon.gameId = f.gameId",
                ),
            );
        }
        if (requested.has(LibrarySummaryFacet.TotalPlaytime)) {
            // One entry per game per library is enforced by the unique
            // `(libraryUserId, gameId)` index, so joining the filtered entries cannot double
            // a playtime row.
            extraParameters.push(params.scope.ownerId);
            branches.push(
                `SELECT '${LibrarySummaryFacet.TotalPlaytime}' AS facet, CAST(NULL AS CHAR CHARACTER SET utf8mb4) AS value, COALESCE(SUM(summaryPlaytime.totalPlaytimeSeconds), 0) AS count, CAST(NULL AS CHAR CHARACTER SET utf8mb4) AS gameIds FROM user_playtime summaryPlaytime STRAIGHT_JOIN filtered f ON f.gameId = summaryPlaytime.gameId WHERE summaryPlaytime.profileUserId = ? AND ${countedPlaytimeSql("summaryPlaytime")}`,
            );
        }

        if (requested.has(LibrarySummaryFacet.Statuses)) {
            branches.push(
                groupedBranch(LibrarySummaryFacet.Statuses, "status"),
            );
        }
        if (isOwner && requested.has(LibrarySummaryFacet.Visibility)) {
            branches.push(
                groupedBranch(LibrarySummaryFacet.Visibility, "visibility"),
            );
        }
        if (requested.has(LibrarySummaryFacet.Categories)) {
            branches.push(
                groupedBranch(LibrarySummaryFacet.Categories, "category"),
            );
        }
        if (requested.has(LibrarySummaryFacet.ReleaseYears)) {
            branches.push(
                groupedBranch(
                    LibrarySummaryFacet.ReleaseYears,
                    "releaseYear",
                    " WHERE releaseYear IS NOT NULL",
                ),
            );
        }
        if (requested.has(LibrarySummaryFacet.FinishYears)) {
            branches.push(
                groupedBranch(
                    LibrarySummaryFacet.FinishYears,
                    "finishYear",
                    " WHERE finishYear IS NOT NULL",
                ),
            );
        }
        if (requested.has(LibrarySummaryFacet.Platforms)) {
            // STRAIGHT_JOIN keeps the materialized entries first; the lookup table's primary
            // key serves the join without indexing the CTE.
            branches.push(
                `SELECT '${LibrarySummaryFacet.Platforms}' AS facet, CAST(summaryPlatform.gamePlatformId AS CHAR CHARACTER SET utf8mb4) AS value, COUNT(*) AS count, CAST(NULL AS CHAR CHARACTER SET utf8mb4) AS gameIds FROM filtered f STRAIGHT_JOIN collection_entry_owned_platforms_game_platform summaryPlatform ON summaryPlatform.collectionEntryId = f.id GROUP BY summaryPlatform.gamePlatformId`,
            );
        }
        if (requested.has(LibrarySummaryFacet.Genres)) {
            branches.push(
                `SELECT '${LibrarySummaryFacet.Genres}' AS facet, CAST(summaryGenre.gameGenreId AS CHAR CHARACTER SET utf8mb4) AS value, COUNT(*) AS count, CAST(NULL AS CHAR CHARACTER SET utf8mb4) AS gameIds FROM filtered f STRAIGHT_JOIN game_genres_game_genre summaryGenre ON summaryGenre.gameId = f.gameId GROUP BY summaryGenre.gameGenreId`,
            );
        }

        if (requested.has(LibrarySummaryFacet.Collections)) {
            // Visitors only see public collections, like the listing. Start from the owner's
            // collections and their maps, then probe the filtered entries.
            const visibleCollectionFilter = isVisitor
                ? " AND summaryCollection.isPublic = 1"
                : "";
            extraParameters.push(params.scope.ownerId);
            branches.push(
                `SELECT '${LibrarySummaryFacet.Collections}' AS facet,
                        CONVERT(summaryRanked.collectionId USING utf8mb4) AS value,
                        MAX(summaryRanked.facetTotal) AS count,
                        CONVERT(GROUP_CONCAT(CASE WHEN summaryRanked.facetRank <= 4 THEN summaryRanked.gameId END ORDER BY summaryRanked.facetRank SEPARATOR ',') USING utf8mb4) AS gameIds
                 FROM (
                     SELECT summaryMap.collectionId AS collectionId,
                            f.gameId AS gameId,
                            ROW_NUMBER() OVER (PARTITION BY summaryMap.collectionId ORDER BY summaryMap.\`order\`, summaryMap.collectionEntryId) AS facetRank,
                            COUNT(*) OVER (PARTITION BY summaryMap.collectionId) AS facetTotal
                     FROM collection summaryCollection STRAIGHT_JOIN collection_entry_collections_collection summaryMap ON summaryMap.collectionId = summaryCollection.id STRAIGHT_JOIN filtered f ON f.id = summaryMap.collectionEntryId
                     WHERE summaryCollection.libraryUserId = ?${visibleCollectionFilter}
                 ) summaryRanked
                 GROUP BY summaryRanked.collectionId`,
            );
        }

        const rows: Array<{
            facet: string;
            value: string | null;
            count: string | number;
            gameIds: string | null;
        }> = await manager.query(
            `WITH filtered AS (${filteredSql})
${branches.join("\nUNION ALL\n")}`,
            [...filteredParameters, ...extraParameters],
        );

        const scalarCounts = new Map<string, number>();
        const groupedCounts = new Map<
            LibrarySummaryFacet,
            LibrarySummaryFacetCountDto[]
        >();
        const collections: LibrarySummaryCollectionDto[] = [];
        let hasReviewCount = 0;

        for (const row of rows) {
            const facet = row.facet as LibrarySummaryFacet;
            if (facet === LibrarySummaryFacet.HasReview) {
                hasReviewCount = Number(row.count);
                scalarCounts.set(facet, hasReviewCount);
            } else if (facet === LibrarySummaryFacet.Collections) {
                collections.push({
                    collectionId: String(row.value),
                    count: Number(row.count),
                    gameIds: row.gameIds
                        ? String(row.gameIds).split(",").map(Number)
                        : [],
                });
            } else if (isGroupedLibrarySummaryFacet(facet)) {
                const counts = groupedCounts.get(facet) ?? [];
                counts.push({
                    value: facetValue(row.value ?? ""),
                    count: Number(row.count),
                });
                groupedCounts.set(facet, counts);
            } else {
                scalarCounts.set(facet, Number(row.count));
            }
        }
        for (const counts of groupedCounts.values()) {
            counts.sort(compareFacetCounts);
        }
        collections.sort(
            (a, b) =>
                b.count - a.count ||
                a.collectionId.localeCompare(b.collectionId),
        );

        const response: LibrarySummaryResponseDto = {
            total: scalarCounts.get("total") ?? 0,
        };
        for (const facet of facets) {
            if (!isGroupedLibrarySummaryFacet(facet)) {
                if (facet === LibrarySummaryFacet.Unrated) {
                    // The review branch ran because this facet was requested.
                    response.unrated = Math.max(
                        response.total - hasReviewCount,
                        0,
                    );
                } else if (facet === LibrarySummaryFacet.InCommon && isOwner) {
                    // Every entry matches itself, so the owner's count is the total.
                    response.inCommon = response.total;
                } else if (
                    facet === LibrarySummaryFacet.InCommon &&
                    !params.viewerId
                ) {
                    response.inCommon = 0;
                } else {
                    response[facet] = scalarCounts.get(facet) ?? 0;
                }
                continue;
            }

            if (facet === LibrarySummaryFacet.Collections) {
                response.collections = collections;
            } else if (facet === LibrarySummaryFacet.Visibility && isVisitor) {
                response.visibility = [];
            } else {
                response[facet] = groupedCounts.get(facet) ?? [];
            }
        }

        return response;
    }

    /** A non-blank search that normalization empties matches nothing, before any query runs. */
    private isUnmatchableSearch(search?: string) {
        return (
            !!search &&
            search.trim() !== "" &&
            normalizeGameSearchQuery(search) === ""
        );
    }
}

function emptySummary(
    facets: LibrarySummaryFacet[],
): LibrarySummaryResponseDto {
    const response: LibrarySummaryResponseDto = { total: 0 };
    for (const facet of facets) {
        (response as unknown as Record<string, unknown>)[facet] =
            isGroupedLibrarySummaryFacet(facet) ? [] : 0;
    }
    return response;
}

function compareFacetCounts(
    a: LibrarySummaryFacetCountDto,
    b: LibrarySummaryFacetCountDto,
): number {
    if (a.count !== b.count) return b.count - a.count;
    return typeof a.value === "number" && typeof b.value === "number"
        ? a.value - b.value
        : String(a.value).localeCompare(String(b.value));
}

function facetValue(value: string | number): string | number {
    const numeric = Number(value);
    return String(numeric) === String(value) ? numeric : value;
}
