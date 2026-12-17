import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { YearRecap } from "./entity/year-recap.entity";
import { In, Repository } from "typeorm";
import { ProfileService } from "../profile/profile.service";
import { RecapStatusDto } from "./dto/recap-status.dto";
import { minutes } from "@nestjs/throttler";
import { YearRecapDto } from "./dto/year-recap.dto";
import {
    buildRecapDailyPlaytimeSeconds,
    deriveBacklogGrowth,
    deriveCalendarHighlights,
    derivePlaytimeByPlatform,
    deriveTopGames,
    recapCacheId,
    transformRecapDistributions,
    transformRecapPlatforms,
} from "./recap.utils";
import { YearRecapPlatformCountDto } from "./dto/year-recap-platform.dto";
import { RecapWindowService } from "./recap-window.service";
import { LibraryAccessService } from "../libraries/library-access.service";
import { LIBRARY_VISIBILITY_LEVELS } from "../libraries/library-visibility.constants";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
import { PlaytimeHistoryService } from "../playtime/playtime-history.service";
import { ProfileMetricsDistributionService } from "../profile/profile-metrics/profile-metrics-distribution.service";
import { ProfileMetricsTypeDistributionBy } from "../profile/profile-metrics/dto/profile-metrics-type-distribution.dto";
import type { FindOptionsRelations } from "typeorm";
import type { LibraryAccess } from "../libraries/library-visibility.constants";

@Injectable()
export class RecapService {
    private readonly relations: FindOptionsRelations<YearRecap> = {
        platforms: {
            platform: true,
        },
        playedGames: {
            platform: true,
        },
        genres: {
            genre: true,
        },
        modes: {
            mode: true,
        },
        themes: {
            theme: true,
        },
    };

    constructor(
        @InjectRepository(YearRecap)
        private readonly recapRepository: Repository<YearRecap>,
        private readonly profileService: ProfileService,
        private readonly recapWindowService: RecapWindowService,
        private readonly libraryAccessService: LibraryAccessService,
        private readonly collectionsEntriesService: CollectionsEntriesService,
        private readonly playtimeHistoryService: PlaytimeHistoryService,
        private readonly profileMetricsDistributionService: ProfileMetricsDistributionService,
    ) {}

    public async getRecapStatus(
        userId: string,
        targetYear: number,
        viewerId?: string,
    ): Promise<RecapStatusDto> {
        await this.requireLibraryAccess(viewerId, userId);

        const phase = await this.recapWindowService.getRecapPhase(targetYear);
        const profile = await this.profileService.findOneByIdOrFail(userId);
        const isEligible = profile.createdAt.getFullYear() <= targetYear;

        if (!isEligible) {
            return {
                isRecapCreated: false,
                isRecapEligible: false,
                phase,
            };
        }

        const isAvailable = await this.recapRepository.existsBy({
            profileUserId: userId,
            year: targetYear,
        });

        return {
            isRecapCreated: isAvailable,
            isRecapEligible: isEligible,
            phase,
        };
    }

    public async findAllByUserIds(userIds: string[]): Promise<YearRecap[]> {
        return this.recapRepository.find({
            where: {
                profileUserId: In(userIds),
            },
        });
    }

    public async getRecapByUserId(
        userId: string,
        targetYear: number,
        viewerId?: string,
    ): Promise<YearRecapDto> {
        const access = await this.requireLibraryAccess(viewerId, userId);

        const result = (await this.recapRepository.findOneOrFail({
            where: {
                profileUserId: userId,
                year: targetYear,
            },
            relations: this.relations,
            relationLoadStrategy: "query",
            cache: {
                id: recapCacheId(userId, targetYear),
                milliseconds: minutes(15),
            },
        })) as YearRecapDto;

        if (
            access.visibleEntryLevels.length < LIBRARY_VISIBILITY_LEVELS.length
        ) {
            const hiddenGameIds = new Set(
                await this.libraryAccessService.hiddenGameIds(
                    userId,
                    access.visibleEntryLevels,
                ),
            );
            result.playedGames = result.playedGames.filter(
                (playedGame) => !hiddenGameIds.has(playedGame.gameId),
            );
            if (hiddenGameIds.size > 0) {
                await this.removeHiddenGameContributions(
                    result,
                    userId,
                    targetYear,
                    access,
                    hiddenGameIds,
                );
            }
        }

        transformRecapPlatforms(result);
        transformRecapDistributions(result);

        const playedPlatformsCountMap = new Map<
            number,
            YearRecapPlatformCountDto
        >();

        for (const playedGame of result.playedGames) {
            const platform = playedGame.platform;
            const existingCount =
                playedPlatformsCountMap.get(platform.id)?.count || 0;
            playedPlatformsCountMap.set(platform.id, {
                ...platform,
                count: existingCount + 1,
            });
        }

        // Sorted by count descending
        const sortedPlayedPlatformsCountArray = Array.from(
            playedPlatformsCountMap.values(),
        ).toSorted((a, b) => b.count - a.count);

        return {
            ...result,
            playedGamesByPlatform: sortedPlayedPlatformsCountArray,
            backlogGrowth: deriveBacklogGrowth(
                result.totalAddedGames,
                result.totalFinishedGames,
                result.totalDroppedGames,
            ),
            calendar: deriveCalendarHighlights(
                result.dailyPlaytimeSeconds,
                result.year,
            ),
            topGames: deriveTopGames(result.playedGames),
            playtimeByPlatform: derivePlaytimeByPlatform(result.playedGames),
        };
    }

    /**
     * Rebuilds the stored aggregates that were computed over the owner's whole
     * library, excluding games whose entry visibility hides them from the viewer.
     */
    private async removeHiddenGameContributions(
        result: YearRecapDto,
        userId: string,
        year: number,
        access: LibraryAccess,
        hiddenGameIds: Set<number>,
    ) {
        const startDate = new Date(Date.UTC(year, 0, 1));
        const endDate = new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999));

        const totalPlaytimeSeconds = result.playedGames.reduce(
            (total, game) => total + game.totalPlaytimeSeconds,
            0,
        );
        result.playedGames = result.playedGames.map((game) => {
            const percentage =
                totalPlaytimeSeconds === 0
                    ? 0
                    : game.totalPlaytimeSeconds / totalPlaytimeSeconds;
            return {
                ...game,
                percentOfTotalPlaytime: parseFloat(percentage.toFixed(4)) || 0,
                percentOfTotalPlaytimeFormatted: (percentage * 100).toFixed(2),
            };
        });
        result.totalPlayedGames = result.playedGames.length;
        result.totalPlaytimeSeconds = totalPlaytimeSeconds;

        const entries =
            await this.collectionsEntriesService.findAllByUserIdInPeriod(
                userId,
                { startDate, endDate },
            );
        const visibleEntries = entries.filter(
            (entry) => !hiddenGameIds.has(entry.gameId),
        );
        result.totalAddedGames = visibleEntries.filter(
            (entry) => entry.createdAt > startDate && entry.createdAt < endDate,
        ).length;
        result.totalFinishedGames = visibleEntries.filter(
            (entry) =>
                entry.finishedAt != null &&
                entry.finishedAt >= startDate &&
                entry.finishedAt <= endDate,
        ).length;
        result.totalDroppedGames = visibleEntries.filter(
            (entry) =>
                entry.droppedAt != null &&
                entry.droppedAt >= startDate &&
                entry.droppedAt <= endDate,
        ).length;

        if (result.communityHighlights) {
            const highlights = result.communityHighlights;
            result.communityHighlights = {
                minority:
                    highlights.minority &&
                    hiddenGameIds.has(highlights.minority.gameId)
                        ? null
                        : highlights.minority,
                inTune:
                    highlights.inTune &&
                    hiddenGameIds.has(highlights.inTune.gameId)
                        ? null
                        : highlights.inTune,
            };
        }

        if (result.dailyPlaytimeSeconds != null) {
            const dailyRows =
                await this.playtimeHistoryService.getDailyPlaytimeForPeriod(
                    userId,
                    startDate,
                    endDate,
                );
            result.dailyPlaytimeSeconds = buildRecapDailyPlaytimeSeconds(
                dailyRows.filter((row) => !hiddenGameIds.has(row.gameId)),
                year,
            );
        }

        const [genres, modes, themes, platforms] = await Promise.all([
            this.profileMetricsDistributionService.getTypeDistribution(
                userId,
                { by: ProfileMetricsTypeDistributionBy.GENRE, year },
                access,
            ),
            this.profileMetricsDistributionService.getTypeDistribution(
                userId,
                { by: ProfileMetricsTypeDistributionBy.MODE, year },
                access,
            ),
            this.profileMetricsDistributionService.getTypeDistribution(
                userId,
                { by: ProfileMetricsTypeDistributionBy.THEME, year },
                access,
            ),
            this.profileMetricsDistributionService.getTypeDistribution(
                userId,
                { by: ProfileMetricsTypeDistributionBy.PLATFORM, year },
                access,
            ),
        ]);

        const originalGenres = new Map(
            result.genres.map((row) => [Number(row.genreId), row.genre]),
        );
        const originalModes = new Map(
            result.modes.map((row) => [Number(row.modeId), row.mode]),
        );
        const originalThemes = new Map(
            result.themes.map((row) => [Number(row.themeId), row.theme]),
        );
        const originalPlatforms = new Map(
            result.platforms.map((row) => [
                Number(row.platformId),
                row.platform,
            ]),
        );

        result.genres = genres.distribution.map((item) => ({
            genreId: item.criteriaId,
            genre: {
                ...(originalGenres.get(item.criteriaId) ?? {}),
                id: item.criteriaId,
                name: item.criteriaName,
            },
            totalGames: item.count,
            totalGamesFinished: item.finishedCount,
        })) as YearRecapDto["genres"];
        result.modes = modes.distribution.map((item) => ({
            modeId: item.criteriaId,
            mode: {
                ...(originalModes.get(item.criteriaId) ?? {}),
                id: item.criteriaId,
                name: item.criteriaName,
            },
            totalGames: item.count,
            totalGamesFinished: item.finishedCount,
        })) as YearRecapDto["modes"];
        result.themes = themes.distribution.map((item) => ({
            themeId: item.criteriaId,
            theme: {
                ...(originalThemes.get(item.criteriaId) ?? {}),
                id: item.criteriaId,
                name: item.criteriaName,
            },
            totalGames: item.count,
            totalGamesFinished: item.finishedCount,
        })) as YearRecapDto["themes"];
        result.platforms = platforms.distribution.map((item) => ({
            platformId: item.criteriaId,
            platform: {
                ...(originalPlatforms.get(item.criteriaId) ?? {}),
                id: item.criteriaId,
                name: item.criteriaName,
            },
            totalGames: item.count,
            totalGamesFinished: item.finishedCount,
        })) as YearRecapDto["platforms"];
    }

    /** A hidden library is indistinguishable from a missing recap. */
    private async requireLibraryAccess(
        viewerId: string | undefined,
        userId: string,
    ): Promise<LibraryAccess> {
        const access = await this.libraryAccessService.resolve(
            viewerId,
            userId,
        );
        if (!access.canViewLibrary) throw new NotFoundException();
        return access;
    }
}
