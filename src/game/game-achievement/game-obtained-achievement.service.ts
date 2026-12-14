import { GogSyncService } from "../../sync/gog/gog-sync.service";
import { ProviderSyncError } from "../../sync/provider-sync.error";
import { GameAchievementSyncQueueService } from "./sync/game-achievement-sync-queue.service";
import { playerSyncWrite } from "../../sync/player-sync-attempt";
import { InjectRepository } from "@nestjs/typeorm";
import { ObtainedGameAchievement } from "./entity/obtained-game-achievement.entity";
import { EntityManager, Repository } from "typeorm";
import { ExternalGameService } from "../external-game/external-game.service";
import { SteamSyncService } from "../../sync/steam/steam-sync.service";
import { PsnSyncService } from "../../sync/psn/psn-sync.service";
import { XboxSyncService } from "../../sync/xbox/xbox-sync.service";
import { RetroAchievementsSyncService } from "../../sync/retroachievements/retroachievements-sync.service";
import { ConnectionsService } from "../../connection/connections.service";
import { EGameExternalGameCategory } from "../game-repository/game-repository.constants";
import dayjs from "dayjs";
import {
    FindObtainedGameAchievementsRequestDto,
    GameObtainedAchievementDto,
} from "./dto/game-obtained-achievement.dto";
import { EConnectionType } from "../../connection/connections.constants";
import {
    getPSNAchievementId,
    isValidXboxProductId,
} from "./game-achievement.utils";
import { GameExternalGame } from "../external-game/entity/game-external-game.entity";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConnectionProviderRegistry } from "../../connection/connection-provider.registry";
import { UnsupportedGameAchievementSourceError } from "./game-achievement.errors";
import type { UserThinTrophy } from "psn-api";
import {
    ACHIEVEMENT_CONNECTION_SOURCE,
    GAME_ACHIEVEMENT_ENABLED_SOURCES,
} from "./game-achievement.constants";
import type { TPaginationData } from "../../utils/pagination/pagination-response.dto";
import { buildBaseFindOptions } from "../../utils/buildBaseFindOptions";
import { GuildQueueService } from "../../guild/guild-queue/guild-queue.service";
import type { FindOptionsRelations } from "typeorm";

@Injectable()
export class GameObtainedAchievementService {
    private readonly logger = new Logger(GameObtainedAchievementService.name);
    private readonly relations: FindOptionsRelations<ObtainedGameAchievement> =
        {
            externalGame: true,
        };

    constructor(
        @InjectRepository(ObtainedGameAchievement)
        private readonly obtainedAchievementRepository: Repository<ObtainedGameAchievement>,
        private readonly externalGameService: ExternalGameService,
        private readonly steamSyncService: SteamSyncService,
        private readonly psnSyncService: PsnSyncService,
        private readonly xboxSyncService: XboxSyncService,
        private readonly connectionsService: ConnectionsService,
        private readonly syncQueue: GameAchievementSyncQueueService,
        private readonly providerRegistry: ConnectionProviderRegistry,
        private readonly gogSyncService: GogSyncService,
        @Optional()
        private readonly guildQueueService?: GuildQueueService,
        @Optional()
        private readonly retroAchievementsSyncService?: RetroAchievementsSyncService,
    ) {
        providerRegistry.registerSyncHandlers(EConnectionType.GOG, {
            fetchObtainedAchievements: (userId, game) =>
                this.fetchGog(userId, game),
        });
        providerRegistry.registerSyncHandlers(EConnectionType.STEAM, {
            fetchObtainedAchievements: (userId, game) =>
                this.fetchSteam(userId, game),
        });
        providerRegistry.registerSyncHandlers(EConnectionType.PSN, {
            fetchObtainedAchievements: (userId, game) =>
                this.fetchPsn(userId, game),
        });
        providerRegistry.registerSyncHandlers(EConnectionType.XBOX, {
            fetchObtainedAchievements: (userId, game) =>
                this.fetchXbox(userId, game),
        });
        providerRegistry.registerSyncHandlers(
            EConnectionType.RETROACHIEVEMENTS,
            {
                fetchObtainedAchievements: (userId, game) =>
                    this.fetchRetroAchievements(userId, game),
            },
        );
    }

    /**
     * Find all obtained achievements from <strong>source</strong> related to an external game ID. <br />
     * Persisting the result and updating completion status are handled by the sync worker.
     * @param userId
     * @param externalGameId
     */
    public async fetchObtainedByExternalGameId(
        userId: string | undefined,
        externalGameId: number,
    ) {
        const externalGame =
            await this.externalGameService.findOneByIdOrFail(externalGameId);
        if (!userId) return [];
        const type = ACHIEVEMENT_CONNECTION_SOURCE.get(externalGame.category!);
        if (!type) throw new UnsupportedGameAchievementSourceError();
        const provider = this.providerRegistry.get(type);
        const handler = provider.syncHandlers?.fetchObtainedAchievements;
        if (!handler) throw new UnsupportedGameAchievementSourceError();
        return handler(userId, externalGame);
    }

    private async fetchGog(
        userId: string,
        externalGame: GameExternalGame,
    ): Promise<GameObtainedAchievementDto[]> {
        const connection = await this.connectionsService.findOneByUserIdAndType(
            userId,
            EConnectionType.GOG,
        );
        if (!connection)
            throw new ProviderSyncError(
                "unavailable",
                "No GOG connection for achievement sync",
            );
        const achievements = await this.gogSyncService.getAchievements(
            userId,
            connection.sourceUserId,
            externalGame.uid,
        );
        return achievements.map((item) => ({
            externalId: item.achievement_id,
            externalGameId: externalGame.id,
            gameId: externalGame.gameId,
            source: EGameExternalGameCategory.Gog,
            isObtained: item.date_unlocked !== null,
            obtainedAt:
                item.date_unlocked === null
                    ? null
                    : new Date(item.date_unlocked),
        }));
    }

    private async fetchRetroAchievements(
        userId: string,
        externalGame: GameExternalGame,
    ): Promise<GameObtainedAchievementDto[]> {
        const connection = await this.connectionsService.findOneByUserIdAndType(
            userId,
            EConnectionType.RETROACHIEVEMENTS,
        );
        if (!connection)
            throw new ProviderSyncError(
                "unavailable",
                "No RetroAchievements connection for achievement sync",
            );
        const game = await this.retroAchievementsSyncService!.getGameProgress(
            connection.sourceUserId,
            externalGame.uid,
        );
        return game.achievements.map((item) => ({
            externalId: item.id,
            externalGameId: externalGame.id,
            gameId: externalGame.gameId,
            source: EGameExternalGameCategory.RetroAchievements,
            isObtained: item.obtainedAt !== null,
            obtainedAt: item.obtainedAt,
        }));
    }

    private async fetchSteam(
        userId: string,
        externalGame: GameExternalGame,
    ): Promise<GameObtainedAchievementDto[]> {
        const targetConnection =
            await this.connectionsService.findOneByUserIdAndType(
                userId,
                EConnectionType.STEAM,
            );
        if (!targetConnection) {
            return [];
        }

        const achievementsInSource =
            await this.steamSyncService.getUserAchievements(
                targetConnection.sourceUserId,
                Number(externalGame.uid),
            );

        return achievementsInSource.achievements.map((achievement) => {
            return {
                externalGameId: externalGame.id,
                gameId: externalGame.gameId,
                externalId: achievement.name,
                isObtained: achievement.unlocked,
                obtainedAt: achievement.unlockedTimestamp
                    ? new Date(achievement.unlockedTimestamp * 1000)
                    : null,
                source: EGameExternalGameCategory.Steam,
            } satisfies GameObtainedAchievementDto;
        });
    }

    private async fetchPsn(
        userId: string,
        externalGame: GameExternalGame,
    ): Promise<GameObtainedAchievementDto[]> {
        if (
            externalGame.psnExtraMappings == undefined ||
            externalGame.psnExtraMappings.length === 0
        ) {
            return [];
        }

        const userConnection =
            await this.connectionsService.findOneByUserIdAndType(
                userId,
                EConnectionType.PSN,
            );

        if (!userConnection) {
            return [];
        }

        const mappings = externalGame.psnExtraMappings;

        const totalObtainedTrophies: GameObtainedAchievementDto[] = [];

        const processedMappings = new Set<string>();

        for (const mapping of mappings) {
            const identity = `${mapping.npCommunicationId}:${mapping.npServiceName}`;
            if (processedMappings.has(identity)) {
                continue;
            }

            let userTrophies: UserThinTrophy[] = [];
            try {
                userTrophies =
                    await this.psnSyncService.getObtainedAchievements(
                        userConnection.sourceUserId,
                        mapping.npCommunicationId,
                        mapping.npServiceName,
                    );
            } catch (err) {
                this.logger.error(err);
                throw err;
            }

            const parsedTrophies = userTrophies.map((trophy) => {
                return {
                    externalGameId: externalGame.id,
                    gameId: externalGame.gameId,
                    isObtained: trophy.earned ?? false,
                    obtainedAt: trophy.earnedDateTime
                        ? new Date(trophy.earnedDateTime)
                        : null,
                    source: EGameExternalGameCategory.PlaystationStoreUs,
                    externalId: getPSNAchievementId(
                        mapping.npCommunicationId,
                        trophy.trophyId,
                    ),
                } satisfies GameObtainedAchievementDto;
            });

            totalObtainedTrophies.push(...parsedTrophies);

            processedMappings.add(identity);
        }

        return totalObtainedTrophies;
    }

    private async fetchXbox(
        userId: string,
        externalGame: GameExternalGame,
    ): Promise<GameObtainedAchievementDto[]> {
        const isValidProductId = isValidXboxProductId(externalGame.uid);
        if (!isValidProductId) {
            return [];
        }

        const userConnection =
            await this.connectionsService.findOneByUserIdAndType(
                userId,
                EConnectionType.XBOX,
            );

        if (!userConnection) {
            return [];
        }

        const titlePFN = await this.xboxSyncService.getPFNByProductId(
            externalGame.uid,
        );
        const titleId = await this.xboxSyncService.getTitleIdByPFN(titlePFN);

        const achievements = await this.xboxSyncService.getObtainedAchievements(
            userId,
            userConnection.sourceUserId,
            titleId,
        );

        return achievements.map((achievement) => {
            const isObtained = achievement.progressState === "Achieved";

            return {
                externalGameId: externalGame.id,
                gameId: externalGame.gameId,
                source: EGameExternalGameCategory.Microsoft,
                isObtained: isObtained,
                obtainedAt: isObtained
                    ? dayjs(achievement.progression.timeUnlocked).toDate()
                    : null,
                externalId: achievement.id,
            } satisfies GameObtainedAchievementDto;
        });
    }

    public async findAllObtainedByExternalGameId(
        userId: string | undefined,
        externalGameId: number,
        viewerUserId?: string,
    ): Promise<GameObtainedAchievementDto[]> {
        const externalGame =
            await this.externalGameService.findOneByIdOrFail(externalGameId);
        if (!userId) return [];
        const source = ACHIEVEMENT_CONNECTION_SOURCE.get(
            externalGame.category!,
        );
        if (!source) throw new UnsupportedGameAchievementSourceError();
        const rows = await this.obtainedAchievementRepository.findBy({
            profileUserId: userId,
            externalGameId,
        });
        if (viewerUserId === userId) {
            try {
                await this.syncQueue.addUserSyncJob(
                    userId,
                    externalGameId,
                    source,
                );
            } catch {
                this.logger.warn({
                    event: "achievement-read-refresh-failed",
                    source,
                });
            }
        }
        return rows.map((row) => ({
            externalGameId,
            externalId: row.externalAchievementId,
            obtainedAt: row.obtainedAt,
            isObtained: true,
            source: externalGame.category!,
            gameId: externalGame.gameId,
        }));
    }

    public async findAllObtainedByGameId(
        userId: string | undefined,
        gameId: number,
        viewerUserId?: string,
    ) {
        if (!userId) return [];
        const games = await this.externalGameService.findAllForGameId([gameId]);
        const results = await Promise.all(
            games
                .filter((game) =>
                    GAME_ACHIEVEMENT_ENABLED_SOURCES.includes(game.category!),
                )
                .map((game) =>
                    this.findAllObtainedByExternalGameId(
                        userId,
                        game.id,
                        viewerUserId,
                    ),
                ),
        );
        return results.flat();
    }

    public async persistObtainedAchievements(
        userId: string,
        achievements: GameObtainedAchievementDto[],
        manager?: EntityManager,
    ) {
        const repository =
            manager?.getRepository(ObtainedGameAchievement) ??
            this.obtainedAchievementRepository;
        const groupedByExternalGameId = Map.groupBy(
            achievements,
            (a) => a.externalGameId,
        );

        const persistedEntities: ObtainedGameAchievement[] = [];

        for (const [
            externalGameId,
            achievementsForGame,
        ] of groupedByExternalGameId.entries()) {
            const obtainedAchievementsForGame = achievementsForGame.filter(
                (achievement) =>
                    achievement.isObtained && achievement.obtainedAt != null,
            );

            const existingAchievements = await repository.findBy({
                externalGameId: externalGameId,
                profileUserId: userId,
            });

            const existingAchievementsIdsSet = new Set(
                existingAchievements.map((a) => a.externalAchievementId),
            );

            const entitiesToPersist = obtainedAchievementsForGame
                .filter(
                    (achievement) =>
                        !existingAchievementsIdsSet.has(achievement.externalId),
                )
                .map((achievement) => {
                    return repository.create({
                        externalGameId: achievement.externalGameId,
                        externalAchievementId: achievement.externalId,
                        obtainedAt: achievement.obtainedAt!,
                        profileUserId: userId,
                    });
                });

            if (entitiesToPersist.length > 0) {
                const save = () => repository.save(entitiesToPersist);
                const result = manager
                    ? await save()
                    : await playerSyncWrite(save);

                persistedEntities.push(...result);
            }
        }

        // With a manager the caller owns the transaction and evaluates after its commit.
        if (!manager && persistedEntities.length > 0)
            this.guildQueueService?.enqueueEvaluation(
                userId,
                "game_achievement",
            );

        return persistedEntities;
    }

    public async findAllObtainedByUserId(
        userId: string,
        dto: FindObtainedGameAchievementsRequestDto,
        hiddenGameIds: number[] = [],
        includeCount = true,
    ): Promise<TPaginationData<GameObtainedAchievementDto>> {
        if (userId == null) {
            return [[], 0];
        }

        const baseOptions = buildBaseFindOptions(dto);
        // Lean projection with offset/limit (externalGame is many-to-one): skips TypeORM's
        // DISTINCTROW page wrapper, full game_external_game text columns, and entity hydration.
        const rowsQb = this.obtainedAchievementRepository
            .createQueryBuilder("oga")
            .innerJoin("oga.externalGame", "eg")
            .where("oga.profileUserId = :userId", { userId })
            .select("oga.externalGameId", "externalGameId")
            .addSelect("oga.externalAchievementId", "externalAchievementId")
            .addSelect("oga.obtainedAt", "obtainedAt")
            .addSelect("eg.category", "source")
            .addSelect("eg.gameId", "gameId")
            .offset(baseOptions.skip)
            .limit(baseOptions.take);

        if (hiddenGameIds.length > 0) {
            rowsQb.andWhere("eg.gameId NOT IN (:...hiddenGameIds)", {
                hiddenGameIds,
            });
        }

        const allowedOrderColumns = new Set([
            "obtainedAt",
            "createdAt",
            "updatedAt",
            "id",
            "externalGameId",
            "externalAchievementId",
        ]);
        const orderEntries: Record<string, "ASC" | "DESC"> = {
            obtainedAt: "DESC",
        };
        if (baseOptions.order) {
            for (const [col, dir] of Object.entries(baseOptions.order)) {
                if (
                    allowedOrderColumns.has(col) &&
                    typeof dir === "string" &&
                    (dir.toUpperCase() === "ASC" ||
                        dir.toUpperCase() === "DESC")
                ) {
                    orderEntries[col] = dir.toUpperCase() as "ASC" | "DESC";
                }
            }
        }
        for (const [col, dir] of Object.entries(orderEntries)) {
            rowsQb.addOrderBy(`oga.${col}`, dir);
        }

        let countPromise: Promise<number> = Promise.resolve(0);
        if (includeCount) {
            // Skip the game_external_game join when nothing is hidden (externalGameId is a NOT NULL FK)
            // and use COUNT(*) over the covering (profileUserId, deletedAt, obtainedAt) index.
            const countQb = this.obtainedAchievementRepository
                .createQueryBuilder("oga")
                .select("COUNT(*)", "cnt")
                .where("oga.profileUserId = :userId", { userId });

            if (hiddenGameIds.length > 0) {
                countQb
                    .innerJoin("oga.externalGame", "eg")
                    .andWhere("eg.gameId NOT IN (:...hiddenGameIds)", {
                        hiddenGameIds,
                    });
            }

            countPromise = countQb
                .getRawOne<{ cnt: string | number }>()
                .then((row) => Number(row?.cnt ?? 0));
        }

        const [rawRows, count] = await Promise.all([
            rowsQb.getRawMany<{
                externalGameId: number | string;
                externalAchievementId: string;
                obtainedAt: Date | string | null;
                source: number | string;
                gameId: number | string;
            }>(),
            countPromise,
        ]);

        const itensDto = rawRows.map((item): GameObtainedAchievementDto => {
            return {
                externalGameId: Number(item.externalGameId),
                externalId: item.externalAchievementId,
                obtainedAt:
                    item.obtainedAt instanceof Date
                        ? item.obtainedAt
                        : item.obtainedAt != null
                          ? new Date(item.obtainedAt)
                          : null,
                isObtained: true,
                source: Number(item.source) as EGameExternalGameCategory,
                gameId: Number(item.gameId),
            };
        });

        return [itensDto, count];
    }

    public async existsForExternalGameId(
        userId: string,
        externalGameId: number,
    ) {
        return await this.obtainedAchievementRepository.existsBy({
            externalGameId,
            profileUserId: userId,
        });
    }

    async findOneByIdOrFail(id: number) {
        return this.obtainedAchievementRepository.findOneOrFail({
            where: {
                id,
            },
            relations: this.relations,
        });
    }
}
