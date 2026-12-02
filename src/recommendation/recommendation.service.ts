import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { GameRepositoryService } from "../game/game-repository/game-repository.service";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
import {
    GetRecommendationsRequestDto,
    GetRecommendationsResponseDto,
    RecommendationCriteria,
} from "./dto/get-recommendations.dto";
import { getRandomItem, getRandomItems } from "../utils/getRandomItems";
import { Game } from "../game/game-repository/entities/game.entity";
import { GameFilterService } from "../game/game-filter/game-filter.service";

import { MINIMUM_CRITIC_REVIEWS } from "../game/game-filter/game-filter.constants";

@Injectable()
export class RecommendationService {
    constructor(
        private readonly gameRepositoryService: GameRepositoryService,
        private readonly collectionsEntriesService: CollectionsEntriesService,
        private readonly gameFilterService: GameFilterService,
    ) {}

    private async getRecommendationsByPlayed(
        userId: string,
        dto: GetRecommendationsRequestDto,
    ) {
        const [collectionEntries] =
            await this.collectionsEntriesService.findAllByUserIdWithPermissions(
                userId,
                userId,
                {
                    offset: 0,
                    limit: 9999999,
                },
            );

        if (collectionEntries.length === 0) {
            throw new HttpException(
                "No games found in the library.",
                HttpStatus.NOT_FOUND,
            );
        }

        const limitToUse = dto.limit || 10;

        const gameIds = collectionEntries.map((entry) => entry.gameId);

        const sfwGameIds = await this.gameFilterService.removeMature(gameIds);

        const randomGameIds = getRandomItems(sfwGameIds, limitToUse);

        const games = await this.gameRepositoryService.findAllByIds({
            gameIds: randomGameIds,
            relations: {
                similarGames: true,
            },
        });

        let similarItemsPerEntry = 1;

        if (collectionEntries.length < limitToUse) {
            similarItemsPerEntry = Math.floor(
                limitToUse / collectionEntries.length,
            );
        }

        const pickedSimilarGamesIds: number[] = games.flatMap(
            // Picks a single, random, similar game for each item.
            (game) => {
                return getRandomItems(
                    game.similarGames!.filter(
                        (similar) =>
                            (similar.totalRatingCount ??
                                similar.aggregatedRatingCount ??
                                0) >= MINIMUM_CRITIC_REVIEWS,
                    ),
                    similarItemsPerEntry,
                ).map((item) => item.id);
            },
        );

        return {
            gameIds: pickedSimilarGamesIds,
        };
    }

    private async getRecommendationsByFinished(
        userId: string,
        dto: GetRecommendationsRequestDto,
    ): Promise<GetRecommendationsResponseDto> {
        const [collectionEntries] =
            await this.collectionsEntriesService.findAllByUserIdWithPermissions(
                userId,
                userId,
                {
                    offset: 0,
                    limit: 9999999,
                },
            );
        const finishedCollectionEntries = collectionEntries.filter(
            (entry) => entry.finishedAt != undefined,
        );

        if (finishedCollectionEntries.length === 0) {
            throw new HttpException(
                "No finished games found.",
                HttpStatus.NOT_FOUND,
            );
        }

        const limitToUse = dto.limit || 10;

        const gameIds = finishedCollectionEntries.map((entry) => entry.gameId);

        const sfwGameIds = await this.gameFilterService.removeMature(gameIds);

        const randomGameIds = getRandomItems(sfwGameIds, limitToUse);

        const games = await this.gameRepositoryService.findAllByIds({
            gameIds: randomGameIds,
            relations: {
                similarGames: true,
            },
        });

        let similarItemsPerEntry = 1;

        if (finishedCollectionEntries.length < limitToUse) {
            similarItemsPerEntry = Math.floor(
                limitToUse / finishedCollectionEntries.length,
            );
        }

        const pickedSimilarGamesIds: number[] = games.flatMap(
            // Picks a single, random, similar game for each item.
            (game) => {
                return getRandomItems(
                    game.similarGames!.filter(
                        (similar) =>
                            (similar.totalRatingCount ??
                                similar.aggregatedRatingCount ??
                                0) >= MINIMUM_CRITIC_REVIEWS,
                    ),
                    similarItemsPerEntry,
                ).map((item) => item.id);
            },
        );

        return {
            gameIds: pickedSimilarGamesIds,
        };
    }

    /**
     * After retrieving the most popular themes in a user's library, retrieves random games
     * based on one of the 5 most popular themes.
     * @param userId
     * @param dto
     * @private
     */
    private async getRecommendationsByTheme(
        userId: string,
        dto: GetRecommendationsRequestDto,
    ): Promise<GetRecommendationsResponseDto> {
        const [collectionEntries] =
            await this.collectionsEntriesService.findAllByUserIdWithPermissions(
                userId,
                userId,
                {
                    offset: 0,
                    limit: 9999999,
                },
            );

        const gameIds = collectionEntries.map((entry) => entry.gameId);

        const games = await this.gameRepositoryService.findAllByIds({
            gameIds: gameIds,
            relations: {
                themes: true,
            },
        });

        // Theme id to number of occurrences ratio
        const themesCountMap = new Map<number, number>();

        for (const game of games) {
            if (game.themes == undefined || game.themes.length === 0) {
                continue;
            }

            for (const theme of game.themes) {
                const previousCount = themesCountMap.get(theme.id) ?? 0;
                themesCountMap.set(theme.id, previousCount + 1);
            }
        }

        const orderedThemes = Array.from(themesCountMap.entries()).toSorted(
            (a, b) => {
                return a[1] - b[1];
            },
        );

        // Retrieves the first 5 most popular themes
        const priorityThemes = orderedThemes.slice(0, 5);

        const randomTheme = getRandomItem(priorityThemes);

        // This operation is expensive
        const gamesInTheme =
            await this.gameRepositoryService.findAllIdsWithFilters({
                themes: [randomTheme[0]],
                minCriticReviewCount: MINIMUM_CRITIC_REVIEWS,
            });

        const gameIdsInTheme = gamesInTheme.map((game) => game.id);

        const randomGamesInTheme = getRandomItems(
            gameIdsInTheme,
            dto.limit || 10,
        );

        return {
            gameIds: randomGamesInTheme,
            criteriaId: randomTheme[0],
        };
    }

    /**
     * After retrieving the most popular genres in a user's library, retrieves random games
     * based on one of the 5 most popular genres.
     * @param userId
     * @param dto
     * @private
     */
    private async getRecommendationsByGenre(
        userId: string,
        dto: GetRecommendationsRequestDto,
    ): Promise<GetRecommendationsResponseDto> {
        const [collectionEntries] =
            await this.collectionsEntriesService.findAllByUserIdWithPermissions(
                userId,
                userId,
                {
                    offset: 0,
                    limit: 9999999,
                },
            );

        const gameIds = collectionEntries.map((entry) => entry.gameId);
        const games = await this.gameRepositoryService.findAllByIds({
            gameIds: gameIds,
            relations: {
                genres: true,
                similarGames: true,
            },
        });

        // Theme id to number of occurrences ratio
        const genresCountMap = new Map<number, number>();

        for (const game of games) {
            if (game.genres == undefined || game.genres.length === 0) {
                continue;
            }

            for (const genre of game.genres) {
                const previousCount = genresCountMap.get(genre.id) ?? 0;
                genresCountMap.set(genre.id, previousCount + 1);
            }
        }

        const orderedGenres = Array.from(genresCountMap.entries()).toSorted(
            (a, b) => {
                return a[1] - b[1];
            },
        );

        // Retrieves the first 5 most popular genres
        const priorityGenres = orderedGenres.slice(0, 5);

        const randomGenre = getRandomItem(priorityGenres);

        // This operation is expensive
        const gamesInGenre =
            await this.gameRepositoryService.findAllIdsWithFilters({
                genres: [randomGenre[0]],
                minCriticReviewCount: MINIMUM_CRITIC_REVIEWS,
            });

        const gameIdsInGenre = gamesInGenre.map((game) => game.id);

        const randomGamesInTheme = getRandomItems(
            gameIdsInGenre,
            dto.limit || 10,
        );

        return {
            gameIds: randomGamesInTheme,
            criteriaId: randomGenre[0],
        };
    }

    async getRecommendations(
        userId: string,
        dto: GetRecommendationsRequestDto,
    ) {
        switch (dto.criteria) {
            case RecommendationCriteria.PLAYED:
                return this.getRecommendationsByPlayed(userId, dto);
            case RecommendationCriteria.FINISHED:
                return this.getRecommendationsByFinished(userId, dto);
            case RecommendationCriteria.THEME:
                return this.getRecommendationsByTheme(userId, dto);
            case RecommendationCriteria.GENRE:
                return this.getRecommendationsByGenre(userId, dto);
            default:
                throw new HttpException(
                    "Invalid recommendation criteria.",
                    HttpStatus.BAD_REQUEST,
                );
        }
    }
}
