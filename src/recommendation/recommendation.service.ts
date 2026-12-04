import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { GameRepositoryService } from "../game/game-repository/game-repository.service";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
import {
    GetRecommendationsRequestDto,
    GetRecommendationsResponseDto,
    RecommendationCriteria,
} from "./dto/get-recommendations.dto";
import { getRandomItem, getRandomItems } from "../utils/getRandomItems";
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
        const gameIds =
            await this.collectionsEntriesService.findGameIdsForUser(userId);

        if (gameIds.length === 0) {
            throw new HttpException(
                "No games found in the library.",
                HttpStatus.NOT_FOUND,
            );
        }

        const limitToUse = dto.limit || 10;

        const sfwGameIds = await this.gameFilterService.removeMature(gameIds);

        const randomGameIds = getRandomItems(sfwGameIds, limitToUse);
        if (randomGameIds.length === 0) {
            return { gameIds: [] };
        }

        const games = await this.gameRepositoryService.findAllByIds({
            gameIds: randomGameIds,
            relations: {
                similarGames: true,
            },
        });

        let similarItemsPerEntry = 1;

        if (gameIds.length < limitToUse) {
            similarItemsPerEntry = Math.floor(limitToUse / gameIds.length);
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
        const gameIds = await this.collectionsEntriesService.findGameIdsForUser(
            userId,
            { finishedOnly: true },
        );

        if (gameIds.length === 0) {
            throw new HttpException(
                "No finished games found.",
                HttpStatus.NOT_FOUND,
            );
        }

        const limitToUse = dto.limit || 10;

        const sfwGameIds = await this.gameFilterService.removeMature(gameIds);

        const randomGameIds = getRandomItems(sfwGameIds, limitToUse);
        if (randomGameIds.length === 0) {
            return { gameIds: [] };
        }

        const games = await this.gameRepositoryService.findAllByIds({
            gameIds: randomGameIds,
            relations: {
                similarGames: true,
            },
        });

        let similarItemsPerEntry = 1;

        if (gameIds.length < limitToUse) {
            similarItemsPerEntry = Math.floor(limitToUse / gameIds.length);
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
        const gameIds =
            await this.collectionsEntriesService.findGameIdsForUser(userId);

        if (gameIds.length === 0) {
            throw new HttpException(
                "No games found in the library.",
                HttpStatus.NOT_FOUND,
            );
        }

        const themesCountMap =
            await this.gameRepositoryService.countGameRelationByIds(
                gameIds,
                "themes",
            );

        const orderedThemes = Array.from(themesCountMap.entries()).toSorted(
            (a, b) => {
                return a[1] - b[1];
            },
        );

        // Retrieves the first 5 most popular themes
        const priorityThemes = orderedThemes.slice(0, 5);
        if (priorityThemes.length === 0) {
            return { gameIds: [] };
        }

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
        const gameIds =
            await this.collectionsEntriesService.findGameIdsForUser(userId);

        if (gameIds.length === 0) {
            throw new HttpException(
                "No games found in the library.",
                HttpStatus.NOT_FOUND,
            );
        }

        const genresCountMap =
            await this.gameRepositoryService.countGameRelationByIds(
                gameIds,
                "genres",
            );

        const orderedGenres = Array.from(genresCountMap.entries()).toSorted(
            (a, b) => {
                return a[1] - b[1];
            },
        );

        // Retrieves the first 5 most popular genres
        const priorityGenres = orderedGenres.slice(0, 5);
        if (priorityGenres.length === 0) {
            return { gameIds: [] };
        }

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
