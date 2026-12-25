import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import dayjs from "dayjs";
import {
    ProfileMetricsYearDistributionBy,
    ProfileMetricsYearDistributionItem,
    ProfileMetricsYearDistributionRequestDto,
    ProfileMetricsYearDistributionResponseDto,
} from "./dto/profile-metrics-year-distribution.dto";
import {
    ProfileMetricsTypeDistributionBy,
    ProfileMetricsTypeDistributionItem,
    ProfileMetricsTypeDistributionRequestDto,
    ProfileMetricsTypeDistributionResponseDto,
} from "./dto/profile-metrics-type-distribution.dto";
import { getGameCategoryName } from "../../game/game-repository/game-repository.utils";
import { CollectionEntryStatus } from "../../collections/collections-entries/collections-entries.constants";
import {
    LIBRARY_VISIBILITY_LEVELS,
    LibraryVisibility,
} from "../../libraries/library-visibility.constants";
import type { LibraryAccess } from "../../libraries/library-visibility.constants";
import { countedPlaytimeSql } from "../../playtime/counted-playtime";

interface YearRow {
    year: number | string;
    count: number | string;
    reviewedCount?: number | string;
}

interface TypeRow {
    criteriaId: number | string;
    criteriaName: string;
    count: number | string;
    finishedCount: number | string;
}

interface CategoryRow {
    criteriaId: number | string;
    count: number | string;
}

interface StatusRow {
    status: CollectionEntryStatus;
    count: number | string;
}

const placeholders = (values: readonly unknown[]) =>
    values.map(() => "?").join(", ");

const hiddenVisibilityLevels = (
    access?: LibraryAccess,
): LibraryVisibility[] => {
    if (!access) return [];
    return LIBRARY_VISIBILITY_LEVELS.filter(
        (level) => !access.visibleEntryLevels.includes(level),
    );
};

const GAME_TAXONOMY_TABLES: Record<
    | ProfileMetricsTypeDistributionBy.GENRE
    | ProfileMetricsTypeDistributionBy.MODE
    | ProfileMetricsTypeDistributionBy.THEME,
    {
        joinTable: string;
        joinColumn: string;
        targetTable: string;
        requireNonEmptyName: boolean;
    }
> = {
    [ProfileMetricsTypeDistributionBy.GENRE]: {
        joinTable: "game_genres_game_genre",
        joinColumn: "gameGenreId",
        targetTable: "game_genre",
        requireNonEmptyName: true,
    },
    [ProfileMetricsTypeDistributionBy.MODE]: {
        joinTable: "game_game_modes_game_mode",
        joinColumn: "gameModeId",
        targetTable: "game_mode",
        requireNonEmptyName: false,
    },
    [ProfileMetricsTypeDistributionBy.THEME]: {
        joinTable: "game_themes_game_theme",
        joinColumn: "gameThemeId",
        targetTable: "game_theme",
        requireNonEmptyName: true,
    },
};

@Injectable()
export class ProfileMetricsDistributionService {
    constructor(private readonly dataSource: DataSource) {}

    async getYearDistribution(
        userId: string,
        dto: ProfileMetricsYearDistributionRequestDto,
        access?: LibraryAccess,
    ): Promise<ProfileMetricsYearDistributionResponseDto> {
        if (this.isLibraryHidden(access)) {
            return { distribution: [] };
        }

        switch (dto.by) {
            case ProfileMetricsYearDistributionBy.FINISH_YEAR: {
                const filter = this.entryFilter(userId, access);
                const rows = await this.dataSource.query<YearRow[]>(
                    `SELECT YEAR(ce.finishedAt) AS year,
                            COUNT(*) AS count,
                            COUNT(r.id) AS reviewedCount
                     FROM collection_entry ce
                     LEFT JOIN review r ON r.collectionEntryId = ce.id
                     WHERE ${filter.sql}
                       AND ce.finishedAt IS NOT NULL
                     GROUP BY YEAR(ce.finishedAt)
                     ORDER BY year ASC`,
                    filter.params,
                );
                return { distribution: this.mapYearRows(rows) };
            }

            case ProfileMetricsYearDistributionBy.RELEASE_YEAR: {
                const filter = this.entryFilter(userId, access);
                const rows = await this.dataSource.query<YearRow[]>(
                    `SELECT YEAR(g.firstReleaseDate) AS year,
                            COUNT(*) AS count,
                            COUNT(r.id) AS reviewedCount
                     FROM collection_entry ce
                     INNER JOIN game g ON g.id = ce.gameId
                     LEFT JOIN review r ON r.collectionEntryId = ce.id
                     WHERE ${filter.sql}
                       AND g.firstReleaseDate IS NOT NULL
                     GROUP BY YEAR(g.firstReleaseDate)
                     ORDER BY year ASC`,
                    filter.params,
                );
                return { distribution: this.mapYearRows(rows) };
            }

            case ProfileMetricsYearDistributionBy.PLAYTIME: {
                const hiddenLevels = hiddenVisibilityLevels(access);
                // Anti-join uses IDX_collection_entry_library_game instead of materializing all entries.
                const rows =
                    hiddenLevels.length > 0
                        ? await this.dataSource.query<YearRow[]>(
                              `SELECT YEAR(up.createdAt) AS year,
                                      COALESCE(SUM(up.totalPlaytimeSeconds), 0) AS count
                               FROM user_playtime up
                               LEFT JOIN collection_entry entry
                                 ON entry.libraryUserId = up.profileUserId
                                AND entry.gameId = up.gameId
                                AND entry.visibility IN (${placeholders(hiddenLevels)})
                               WHERE up.profileUserId = ?
                                 AND entry.id IS NULL
                                 AND ${countedPlaytimeSql("up")}
                               GROUP BY YEAR(up.createdAt)
                               ORDER BY year ASC`,
                              [...hiddenLevels, userId],
                          )
                        : await this.dataSource.query<YearRow[]>(
                              `SELECT YEAR(up.createdAt) AS year,
                                      COALESCE(SUM(up.totalPlaytimeSeconds), 0) AS count
                               FROM user_playtime up
                               WHERE up.profileUserId = ?
                                 AND ${countedPlaytimeSql("up")}
                               GROUP BY YEAR(up.createdAt)
                               ORDER BY year ASC`,
                              [userId],
                          );
                return { distribution: this.mapYearRows(rows) };
            }

            default:
                return { distribution: [] };
        }
    }

    async getTypeDistribution(
        userId: string,
        dto: ProfileMetricsTypeDistributionRequestDto,
        access?: LibraryAccess,
    ): Promise<ProfileMetricsTypeDistributionResponseDto> {
        if (this.isLibraryHidden(access)) {
            return { distribution: [] };
        }

        const filter = this.entryFilter(userId, access, dto.year);

        switch (dto.by) {
            case ProfileMetricsTypeDistributionBy.CATEGORY: {
                const rows = await this.dataSource.query<CategoryRow[]>(
                    `SELECT g.category AS criteriaId,
                            COUNT(*) AS count
                     FROM collection_entry ce
                     INNER JOIN game g ON g.id = ce.gameId
                     WHERE ${filter.sql}
                     GROUP BY g.category`,
                    filter.params,
                );
                return {
                    distribution: rows.map((row) => {
                        const categoryId = Number(row.criteriaId);
                        return {
                            criteriaId: categoryId,
                            criteriaName: getGameCategoryName(categoryId)!,
                            count: Number(row.count),
                            finishedCount: 0,
                        };
                    }),
                };
            }

            case ProfileMetricsTypeDistributionBy.GENRE:
            case ProfileMetricsTypeDistributionBy.MODE:
            case ProfileMetricsTypeDistributionBy.THEME: {
                const {
                    joinTable,
                    joinColumn,
                    targetTable,
                    requireNonEmptyName,
                } = GAME_TAXONOMY_TABLES[dto.by];
                const nameCondition = requireNonEmptyName
                    ? "t.name IS NOT NULL AND t.name <> ''"
                    : "t.name IS NOT NULL";
                const rows = await this.dataSource.query<TypeRow[]>(
                    `SELECT t.id AS criteriaId,
                            t.name AS criteriaName,
                            COUNT(*) AS count,
                            COALESCE(SUM(ce.finishedAt IS NOT NULL), 0) AS finishedCount
                     FROM collection_entry ce
                     INNER JOIN ${joinTable} jt ON jt.gameId = ce.gameId
                     INNER JOIN ${targetTable} t ON t.id = jt.${joinColumn}
                     WHERE ${filter.sql}
                       AND ${nameCondition}
                     GROUP BY t.id, t.name`,
                    filter.params,
                );
                return { distribution: this.mapTypeRows(rows) };
            }

            case ProfileMetricsTypeDistributionBy.PLATFORM: {
                const rows = await this.dataSource.query<TypeRow[]>(
                    `SELECT op.id AS criteriaId,
                            op.name AS criteriaName,
                            COUNT(*) AS count,
                            COALESCE(SUM(ce.finishedAt IS NOT NULL), 0) AS finishedCount
                     FROM collection_entry ce
                     INNER JOIN collection_entry_owned_platforms_game_platform opm
                       ON opm.collectionEntryId = ce.id
                     INNER JOIN game_platform op ON op.id = opm.gamePlatformId
                     WHERE ${filter.sql}
                     GROUP BY op.id, op.name`,
                    filter.params,
                );
                return { distribution: this.mapTypeRows(rows) };
            }

            case ProfileMetricsTypeDistributionBy.STATUS: {
                const rows = await this.dataSource.query<StatusRow[]>(
                    `SELECT ce.status AS status,
                            COUNT(*) AS count
                     FROM collection_entry ce
                     WHERE ${filter.sql}
                     GROUP BY ce.status`,
                    filter.params,
                );
                const statusValues = Object.values(CollectionEntryStatus);
                return {
                    distribution: rows.map((row) => ({
                        criteriaId: statusValues.indexOf(row.status),
                        criteriaName:
                            row.status.charAt(0).toUpperCase() +
                            row.status.slice(1),
                        count: Number(row.count),
                        finishedCount: 0,
                    })),
                };
            }

            default:
                return { distribution: [] };
        }
    }

    private isLibraryHidden(access?: LibraryAccess): boolean {
        return (
            access != undefined &&
            (!access.canViewLibrary || access.visibleEntryLevels.length === 0)
        );
    }

    private entryFilter(
        userId: string,
        access?: LibraryAccess,
        year?: number,
    ): { sql: string; params: unknown[] } {
        const clauses = ["ce.libraryUserId = ?"];
        const params: unknown[] = [userId];

        if (access && hiddenVisibilityLevels(access).length > 0) {
            clauses.push(
                `ce.visibility IN (${placeholders(access.visibleEntryLevels)})`,
            );
            params.push(...access.visibleEntryLevels);
        }

        if (year) {
            const startDate = dayjs().year(year).startOf("year").toDate();
            const endDate = dayjs().year(year).endOf("year").toDate();
            clauses.push(
                `(ce.createdAt BETWEEN ? AND ?
                    OR ce.startedAt BETWEEN ? AND ?
                    OR ce.finishedAt BETWEEN ? AND ?
                    OR ce.droppedAt BETWEEN ? AND ?
                    OR ce.plannedAt BETWEEN ? AND ?)`,
            );
            params.push(
                startDate,
                endDate,
                startDate,
                endDate,
                startDate,
                endDate,
                startDate,
                endDate,
                startDate,
                endDate,
            );
        }

        return { sql: clauses.join(" AND "), params };
    }

    private mapYearRows(rows: YearRow[]): ProfileMetricsYearDistributionItem[] {
        return rows.map((row) => ({
            year: Number(row.year),
            count: Number(row.count),
            reviewedCount: Number(row.reviewedCount ?? 0),
        }));
    }

    private mapTypeRows(rows: TypeRow[]): ProfileMetricsTypeDistributionItem[] {
        return rows.map((row) => ({
            criteriaId: Number(row.criteriaId),
            criteriaName: row.criteriaName,
            count: Number(row.count),
            finishedCount: Number(row.finishedCount),
        }));
    }
}
