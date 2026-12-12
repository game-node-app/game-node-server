import { ProfileMetricsDistributionService } from "./profile-metrics-distribution.service";
import { ProfileMetricsTypeDistributionBy } from "./dto/profile-metrics-type-distribution.dto";
import { ProfileMetricsYearDistributionBy } from "./dto/profile-metrics-year-distribution.dto";
import { CollectionEntryStatus } from "../../collections/collections-entries/collections-entries.constants";
import { EGameCategory } from "../../game/game-repository/game-repository.constants";
import {
    LIBRARY_VISIBILITY_LEVELS,
    LibraryAudience,
    LibraryVisibility,
} from "../../libraries/library-visibility.constants";
import type { LibraryAccess } from "../../libraries/library-visibility.constants";

const EVERYONE_ACCESS: LibraryAccess = {
    audience: LibraryAudience.Everyone,
    libraryVisibility: LibraryVisibility.Public,
    canViewLibrary: true,
    visibleEntryLevels: [LibraryVisibility.Public],
};

const OWNER_ACCESS: LibraryAccess = {
    audience: LibraryAudience.Owner,
    libraryVisibility: LibraryVisibility.Private,
    canViewLibrary: true,
    visibleEntryLevels: [...LIBRARY_VISIBILITY_LEVELS],
};

function fixture(rows: unknown[] = []) {
    const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>(
        async () => rows,
    );
    const service = new ProfileMetricsDistributionService({ query } as never);
    return { service, query };
}

describe("ProfileMetricsDistributionService", () => {
    describe("access control", () => {
        it("returns nothing and runs no query when the library is hidden", async () => {
            const { service, query } = fixture();

            const hiddenAccess: LibraryAccess = {
                ...EVERYONE_ACCESS,
                canViewLibrary: false,
                visibleEntryLevels: [],
            };

            expect(
                await service.getTypeDistribution(
                    "owner-1",
                    { by: ProfileMetricsTypeDistributionBy.STATUS },
                    hiddenAccess,
                ),
            ).toEqual({ distribution: [] });
            expect(
                await service.getYearDistribution(
                    "owner-1",
                    { by: ProfileMetricsYearDistributionBy.PLAYTIME },
                    hiddenAccess,
                ),
            ).toEqual({ distribution: [] });
            expect(query).not.toHaveBeenCalled();
        });

        it("restricts collection_entry visibility in SQL for non-owner viewers", async () => {
            const { service, query } = fixture([
                { status: CollectionEntryStatus.PLANNED, count: "1" },
            ]);

            const result = await service.getTypeDistribution(
                "owner-1",
                { by: ProfileMetricsTypeDistributionBy.STATUS },
                EVERYONE_ACCESS,
            );

            expect(query).toHaveBeenCalledTimes(1);
            const [sql, params] = query.mock.calls[0];
            expect(sql).toContain("ce.libraryUserId = ?");
            expect(sql).toContain("ce.visibility IN (?)");
            expect(params).toEqual(["owner-1", LibraryVisibility.Public]);
            expect(result).toEqual({
                distribution: [
                    {
                        criteriaId: 2,
                        criteriaName: "Planned",
                        count: 1,
                        finishedCount: 0,
                    },
                ],
            });
        });

        it("omits visibility filtering for owner-only reads", async () => {
            const { service, query } = fixture([
                { status: CollectionEntryStatus.FINISHED, count: "2" },
            ]);

            const result = await service.getTypeDistribution("owner-1", {
                by: ProfileMetricsTypeDistributionBy.STATUS,
            });

            expect(query).toHaveBeenCalledTimes(1);
            const [sql, params] = query.mock.calls[0];
            expect(sql).not.toContain("visibility");
            expect(params).toEqual(["owner-1"]);
            expect(result.distribution[0].count).toBe(2);
        });
    });

    describe("getTypeDistribution", () => {
        it("aggregates genres via the join table without loading collections or game text", async () => {
            const { service, query } = fixture([
                {
                    criteriaId: "12",
                    criteriaName: "Role-playing (RPG)",
                    count: "42",
                    finishedCount: "11",
                },
            ]);

            const result = await service.getTypeDistribution(
                "owner-1",
                { by: ProfileMetricsTypeDistributionBy.GENRE },
                OWNER_ACCESS,
            );

            expect(query).toHaveBeenCalledTimes(1);
            const [sql, params] = query.mock.calls[0];
            expect(sql).toContain("INNER JOIN game_genres_game_genre jt");
            expect(sql).toContain(
                "INNER JOIN game_genre t ON t.id = jt.gameGenreId",
            );
            expect(sql).toContain("GROUP BY t.id, t.name");
            expect(sql).not.toContain(
                "collection_entry_collections_collection",
            );
            expect(params).toEqual(["owner-1"]);
            expect(result).toEqual({
                distribution: [
                    {
                        criteriaId: 12,
                        criteriaName: "Role-playing (RPG)",
                        count: 42,
                        finishedCount: 11,
                    },
                ],
            });
        });

        it("aggregates game modes and themes via their join tables", async () => {
            const modeFixture = fixture([
                {
                    criteriaId: "1",
                    criteriaName: "Single player",
                    count: "20",
                    finishedCount: "8",
                },
            ]);
            const modeResult = await modeFixture.service.getTypeDistribution(
                "owner-1",
                { by: ProfileMetricsTypeDistributionBy.MODE },
            );
            expect(modeFixture.query.mock.calls[0][0]).toContain(
                "INNER JOIN game_game_modes_game_mode jt ON jt.gameId = ce.gameId",
            );
            expect(modeFixture.query.mock.calls[0][0]).toContain(
                "INNER JOIN game_mode t ON t.id = jt.gameModeId",
            );
            expect(modeResult.distribution[0]).toEqual({
                criteriaId: 1,
                criteriaName: "Single player",
                count: 20,
                finishedCount: 8,
            });

            const themeFixture = fixture([
                {
                    criteriaId: "17",
                    criteriaName: "Fantasy",
                    count: "15",
                    finishedCount: "6",
                },
            ]);
            const themeResult = await themeFixture.service.getTypeDistribution(
                "owner-1",
                { by: ProfileMetricsTypeDistributionBy.THEME },
            );
            expect(themeFixture.query.mock.calls[0][0]).toContain(
                "INNER JOIN game_themes_game_theme jt ON jt.gameId = ce.gameId",
            );
            expect(themeFixture.query.mock.calls[0][0]).toContain(
                "INNER JOIN game_theme t ON t.id = jt.gameThemeId",
            );
            expect(themeResult.distribution[0]).toEqual({
                criteriaId: 17,
                criteriaName: "Fantasy",
                count: 15,
                finishedCount: 6,
            });
        });

        it("maps category ids to names and applies the year period filter", async () => {
            const { service, query } = fixture([
                { criteriaId: String(EGameCategory.Main), count: "5" },
            ]);

            const result = await service.getTypeDistribution("owner-1", {
                by: ProfileMetricsTypeDistributionBy.CATEGORY,
                year: 2025,
            });

            expect(query).toHaveBeenCalledTimes(1);
            const [sql, params] = query.mock.calls[0];
            expect(sql).toContain("GROUP BY g.category");
            expect(sql).toContain("ce.createdAt BETWEEN ? AND ?");
            expect(sql).toContain("ce.finishedAt BETWEEN ? AND ?");
            expect(params).toHaveLength(11);
            expect(result).toEqual({
                distribution: [
                    {
                        criteriaId: EGameCategory.Main,
                        criteriaName: "Game",
                        count: 5,
                        finishedCount: 0,
                    },
                ],
            });
        });

        it("aggregates owned platforms directly via collection_entry_owned_platforms_game_platform", async () => {
            const { service, query } = fixture([
                {
                    criteriaId: "6",
                    criteriaName: "PC (Microsoft Windows)",
                    count: "100",
                    finishedCount: "25",
                },
            ]);

            const result = await service.getTypeDistribution("owner-1", {
                by: ProfileMetricsTypeDistributionBy.PLATFORM,
            });

            expect(query).toHaveBeenCalledTimes(1);
            const [sql] = query.mock.calls[0];
            expect(sql).toContain(
                "collection_entry_owned_platforms_game_platform opm",
            );
            expect(sql).toContain("GROUP BY op.id, op.name");
            expect(result).toEqual({
                distribution: [
                    {
                        criteriaId: 6,
                        criteriaName: "PC (Microsoft Windows)",
                        count: 100,
                        finishedCount: 25,
                    },
                ],
            });
        });
    });

    describe("getYearDistribution", () => {
        it("aggregates release years and review counts in one SQL query", async () => {
            const { service, query } = fixture([
                { year: "2023", count: "10", reviewedCount: "3" },
                { year: "2024", count: "14", reviewedCount: "5" },
            ]);

            const result = await service.getYearDistribution(
                "owner-1",
                { by: ProfileMetricsYearDistributionBy.RELEASE_YEAR },
                EVERYONE_ACCESS,
            );

            expect(query).toHaveBeenCalledTimes(1);
            const [sql, params] = query.mock.calls[0];
            expect(sql).toContain("YEAR(g.firstReleaseDate) AS year");
            expect(sql).toContain(
                "LEFT JOIN review r ON r.collectionEntryId = ce.id",
            );
            expect(sql).toContain("ORDER BY year ASC");
            expect(params).toEqual(["owner-1", LibraryVisibility.Public]);
            expect(result).toEqual({
                distribution: [
                    { year: 2023, count: 10, reviewedCount: 3 },
                    { year: 2024, count: 14, reviewedCount: 5 },
                ],
            });
        });

        it("aggregates finish years without joining game", async () => {
            const { service, query } = fixture([
                { year: "2025", count: "4", reviewedCount: "2" },
            ]);

            const result = await service.getYearDistribution("owner-1", {
                by: ProfileMetricsYearDistributionBy.FINISH_YEAR,
            });

            expect(query).toHaveBeenCalledTimes(1);
            const [sql] = query.mock.calls[0];
            expect(sql).toContain("YEAR(ce.finishedAt) AS year");
            expect(sql).not.toContain("INNER JOIN game");
            expect(result).toEqual({
                distribution: [{ year: 2025, count: 4, reviewedCount: 2 }],
            });
        });

        it("aggregates playtime directly on user_playtime and anti-joins hidden entries for non-owners", async () => {
            const { service, query } = fixture([
                { year: "2024", count: "36000" },
            ]);

            const result = await service.getYearDistribution(
                "owner-1",
                { by: ProfileMetricsYearDistributionBy.PLAYTIME },
                EVERYONE_ACCESS,
            );

            expect(query).toHaveBeenCalledTimes(1);
            const [sql, params] = query.mock.calls[0];
            expect(sql).toContain("FROM user_playtime up");
            expect(sql).toContain("LEFT JOIN collection_entry entry");
            expect(sql).toContain("AND entry.id IS NULL");
            expect(params).toEqual([
                LibraryVisibility.Followers,
                LibraryVisibility.Private,
                "owner-1",
            ]);
            expect(result).toEqual({
                distribution: [{ year: 2024, count: 36000, reviewedCount: 0 }],
            });
        });

        it("skips the collection_entry join for owner playtime distributions", async () => {
            const { service, query } = fixture([
                { year: "2024", count: "72000" },
            ]);

            const result = await service.getYearDistribution(
                "owner-1",
                { by: ProfileMetricsYearDistributionBy.PLAYTIME },
                OWNER_ACCESS,
            );

            expect(query).toHaveBeenCalledTimes(1);
            const [sql, params] = query.mock.calls[0];
            expect(sql).toContain("FROM user_playtime up");
            expect(sql).not.toContain("collection_entry");
            expect(params).toEqual(["owner-1"]);
            expect(result).toEqual({
                distribution: [{ year: 2024, count: 72000, reviewedCount: 0 }],
            });
        });
    });
});
