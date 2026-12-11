import { InvalidGameEntryError } from "./game-import-context";
import { settleOperations } from "../../../sync/igdb/catalog/async-leaf-limiter";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EntityNotFoundError, In } from "typeorm";
import { Game } from "../entities/game.entity";
import { GameExternalGame } from "../../external-game/entity/game-external-game.entity";
import { GameCompany } from "../entities/game-company.entity";
import { GameCompanyLogo } from "../entities/game-company-logo.entity";
import { GameEngine } from "../entities/game-engine.entity";
import type { IGDBPartialGame } from "../game-repository.types";
import { hasChecksumChanged } from "./game-repository-create.utils";
import { GamePlatform } from "../entities/game-platform.entity";
import type { ArrayKeys } from "../../../utils/arrayKeys";
import { GamePropertyPathToEntityMap } from "./game-repository-create.constants";
import {
    coverOptionImage,
    upsertGameCoverOptions,
} from "../../game-cover/game-cover-option.upsert";
import {
    GameCoverKind,
    GameCoverOrigin,
} from "../../game-cover/game-cover.constants";
import { createStatisticsTarget } from "../../../statistics/statistics-target.repository";
import { StatisticsSourceType } from "../../../statistics/statistics.constants";
import { MetricTotal } from "../../../statistics/entity/metric-total.entity";
import { StatisticsTarget } from "../../../statistics/entity/statistics-target.entity";
import type { GameImportContext } from "./game-import-context";
import type {
    DeepPartial,
    FindOptionsRelations,
    FindOptionsSelect,
} from "typeorm";
import type { ObjectWithChecksum } from "./game-repository-create.utils";
import type { GameCoverOptionValues } from "../../game-cover/game-cover-option.upsert";

/**
 * Service responsible for data inserting and updating for all game-related models.
 * PS: Only make changes to this service if you are sure it won't break the sync process.
 */
@Injectable()
export class GameRepositoryCreateService {
    private readonly logger = new Logger(GameRepositoryCreateService.name);
    private readonly shouldProfileSync: boolean;

    /**
     * @param configService
     */
    constructor(private readonly configService: ConfigService) {
        this.shouldProfileSync =
            this.configService.get<string>(
                "IGDB_SYNC_PROFILE_HOT_PATH",
                "false",
            ) === "true";
    }

    async isValidEntry(game: IGDBPartialGame) {
        if (!game || !Number.isSafeInteger(game.id) || game.id <= 0) {
            return false;
        } else if (
            !(typeof game.name === "string" && game.name.trim()) &&
            !(
                Array.isArray(game.alternativeNames) &&
                game.alternativeNames.some(
                    (entry) =>
                        typeof entry?.name === "string" && entry.name.trim(),
                )
            )
        ) {
            return false;
        }

        return true;
    }

    /**
     * Creates or updates a game in our database. <br>
     * @param game
     */
    async createOrUpdate(game: IGDBPartialGame, context: GameImportContext) {
        const startedAt = this.getProfilingStart();
        const shouldProcess = await this.isValidEntry(game);

        if (!shouldProcess) {
            this.logProfilingDuration("createOrUpdate:invalid", startedAt);
            throw new InvalidGameEntryError(game?.id);
        }

        await context.ownershipGuard(context.manager);
        const gameRepository = context.manager.getRepository(Game);
        const existing = await gameRepository.findOne({
            where: { id: game.id },
            select: {
                id: true,
                checksum: true,
                statisticsTargetId: true,
                igdbUpdatedAt: true,
            },
            lock: { mode: "pessimistic_write" },
        });

        const incomingUpdatedAt =
            game.updatedAt instanceof Date ? game.updatedAt : null;
        if (
            incomingUpdatedAt &&
            existing?.igdbUpdatedAt &&
            incomingUpdatedAt < existing.igdbUpdatedAt
        ) {
            this.logger.log({
                event: "catalog.game.stale_skipped",
                gameId: game.id,
            });
            return;
        }
        this.handleDeprecatedFields(game);
        await this.resolveVersionParent(game, context);

        const checksumHasChanged =
            existing == undefined || existing.checksum !== game.checksum;

        // Refreshes also fill newly stored fields whose source checksum did not change.
        if (checksumHasChanged || context.reconcileRelations) {
            if (this.shouldProfileSync)
                this.logger.log(`Upserting game ${game.id} - ${game.name}`);
            const statisticsTargetId =
                existing?.statisticsTargetId ??
                (await this.leaf(context, () =>
                    createStatisticsTarget(
                        context.manager,
                        StatisticsSourceType.GAME,
                    ),
                ));
            await gameRepository.upsert(
                {
                    ...game,
                    totalRating: game.totalRating ?? null,
                    totalRatingCount: game.totalRatingCount ?? null,
                    igdbUpdatedAt:
                        incomingUpdatedAt ?? existing?.igdbUpdatedAt ?? null,
                    statisticsTargetId,
                },
                ["id"],
            );
        }

        if (
            !checksumHasChanged &&
            !context.reconcileRelations &&
            incomingUpdatedAt &&
            incomingUpdatedAt.getTime() !== existing?.igdbUpdatedAt?.getTime()
        ) {
            await gameRepository.update(game.id, {
                igdbUpdatedAt: incomingUpdatedAt,
            });
        }

        const shouldReconcileRelations =
            context.forceReconciliation ||
            checksumHasChanged ||
            context.reconcileRelations;

        const isNew = existing == undefined;
        if (shouldReconcileRelations) {
            if (this.shouldProfileSync)
                this.logger.log(
                    `Processing relationships for game ${game.id} - ${game.name}`,
                );
            await this.processRelationships(game, context, isNew);
        } else {
            if (this.shouldProfileSync)
                this.logger.log(
                    `Skipping relationship processing for game ${game.id} - ${game.name} due to checksum match and reconciliation settings`,
                );
        }

        await this.upsertEditionOptions(game, context, isNew);

        // Upserts always attach a target with its metric row; only pre-existing target-less rows need repair.
        if (!existing?.statisticsTargetId)
            await this.leaf(context, () =>
                context.ensureStatistics(context.manager, game.id),
            );
        this.logProfilingDuration("createOrUpdate", startedAt, {
            gameId: game.id,
            checksumHasChanged,
            shouldReconcileRelations,
        });
    }

    private leaf<T>(
        context: GameImportContext,
        operation: () => Promise<T>,
    ): Promise<T> {
        return context.limiter.run(operation);
    }

    private async processRelationships(
        incoming: IGDBPartialGame,
        context: GameImportContext,
        isNew = false,
    ) {
        const startedAt = this.getProfilingStart();
        const processCover = incoming.cover !== undefined;
        const processAlternativeNames = incoming.alternativeNames !== undefined;
        const processArtworks = incoming.artworks !== undefined;
        const processScreenshots = incoming.screenshots !== undefined;
        const processVideos = incoming.videos !== undefined;
        const processLocalizations = incoming.gameLocalizations !== undefined;
        const processFranchises = incoming.franchises !== undefined;
        const processPlatforms = incoming.platforms !== undefined;
        const processKeywords = incoming.keywords !== undefined;
        const processGenres = incoming.genres !== undefined;
        const processDlcs = incoming.dlcs !== undefined;
        const processExpansions = incoming.expansions !== undefined;
        const processExpandedGames = incoming.expandedGames !== undefined;
        const processSimilarGames = incoming.similarGames !== undefined;
        const processThemes = incoming.themes !== undefined;
        const processGameModes = incoming.gameModes !== undefined;
        const processPlayerPerspectives =
            incoming.playerPerspectives !== undefined;
        const processExternalGames = incoming.externalGames !== undefined;
        const processInvolvedCompanies =
            incoming.involvedCompanies !== undefined;
        const processGameEngines = incoming.gameEngines !== undefined;

        const relations: FindOptionsRelations<Game> = {};
        const select: FindOptionsSelect<Game> = {
            id: true,
        };

        if (processCover) {
            relations.cover = true;
            select.cover = { id: true, checksum: true };
        }
        if (processAlternativeNames) {
            relations.alternativeNames = true;
            select.alternativeNames = { id: true, checksum: true };
        }
        if (processArtworks) {
            relations.artworks = true;
            select.artworks = { id: true, checksum: true };
        }
        if (processScreenshots) {
            relations.screenshots = true;
            select.screenshots = { id: true, checksum: true };
        }
        if (processVideos) {
            relations.videos = true;
            select.videos = { id: true, checksum: true };
        }
        if (processLocalizations) {
            relations.gameLocalizations = true;
            select.gameLocalizations = { id: true, checksum: true };
        }
        if (processFranchises) {
            relations.franchises = true;
            select.franchises = { id: true, checksum: true };
        }
        if (processPlatforms) {
            relations.platforms = true;
            select.platforms = { id: true, checksum: true };
        }
        if (processKeywords) {
            relations.keywords = true;
            select.keywords = { id: true, checksum: true };
        }
        if (processGenres) {
            relations.genres = true;
            select.genres = { id: true, checksum: true };
        }
        if (processDlcs) {
            relations.dlcs = true;
            select.dlcs = { id: true, checksum: true };
        }
        if (processExpansions) {
            relations.expansions = true;
            select.expansions = { id: true, checksum: true };
        }
        if (processExpandedGames) {
            relations.expandedGames = true;
            select.expandedGames = { id: true, checksum: true };
        }
        if (processSimilarGames) {
            relations.similarGames = true;
            select.similarGames = { id: true, checksum: true };
        }
        if (processThemes) {
            relations.themes = true;
            select.themes = { id: true, checksum: true };
        }
        if (processGameModes) {
            relations.gameModes = true;
            select.gameModes = { id: true, checksum: true };
        }
        if (processPlayerPerspectives) {
            relations.playerPerspectives = true;
            select.playerPerspectives = { id: true, checksum: true };
        }
        if (processExternalGames) {
            relations.externalGames = true;
            select.externalGames = { id: true, checksum: true, origin: true };
        }
        if (processInvolvedCompanies) {
            relations.involvedCompanies = {
                company: {
                    logo: true,
                },
            };
            select.involvedCompanies = {
                id: true,
                checksum: true,
                company: {
                    id: true,
                    checksum: true,
                    logo: {
                        id: true,
                        checksum: true,
                    },
                },
            };
        }
        if (processGameEngines) {
            relations.gameEngines = {
                companies: {
                    logo: true,
                },
                platforms: true,
            };
            select.gameEngines = {
                id: true,
                checksum: true,
                companies: {
                    id: true,
                    checksum: true,
                    logo: {
                        id: true,
                        checksum: true,
                    },
                },
                platforms: {
                    id: true,
                    checksum: true,
                },
            };
        }

        const gameRepository = context.manager.getRepository(Game);
        const existing = { id: incoming.id } as Game;
        const relationKeys = Object.keys(relations);
        if (isNew) {
            for (const key of relationKeys) {
                (existing as any)[key] = key === "cover" ? null : [];
            }
        } else if (relationKeys.length > 0) {
            // Use find() without take:1 (unlike findOneOrFail): PK lookup matches at most one game
            // and skips TypeORM's extra SELECT DISTINCTROW subquery on every to-many join.
            await settleOperations(
                relationKeys.map((key) =>
                    this.leaf(context, async () => {
                        const [branch] = await gameRepository.find({
                            where: { id: incoming.id },
                            relations: {
                                [key]: (relations as Record<string, any>)[key],
                            },
                            select: {
                                id: true,
                                [key]: (select as Record<string, any>)[key],
                            },
                            relationLoadStrategy: "join",
                        });
                        if (!branch) {
                            throw new EntityNotFoundError(Game, {
                                id: incoming.id,
                            });
                        }
                        (existing as any)[key] = (branch as any)[key];
                    }),
                ),
            );
        }

        const relationsPromises: Promise<void>[] = [];
        if (processCover) {
            relationsPromises.push(
                this.handleOneToOne(incoming, existing, "cover", context),
            );
        }
        if (processAlternativeNames) {
            relationsPromises.push(
                this.handleOneToMany(
                    incoming,
                    existing,
                    "alternativeNames",
                    context,
                ),
            );
        }
        if (processArtworks) {
            relationsPromises.push(
                this.handleOneToMany(incoming, existing, "artworks", context),
            );
        }
        if (processVideos) {
            relationsPromises.push(
                this.handleOneToMany(incoming, existing, "videos", context),
            );
        }
        if (processScreenshots) {
            relationsPromises.push(
                this.handleOneToMany(
                    incoming,
                    existing,
                    "screenshots",
                    context,
                ),
            );
        }
        if (processLocalizations) {
            relationsPromises.push(
                this.handleOneToMany(
                    incoming,
                    existing,
                    "gameLocalizations",
                    context,
                ),
            );
        }
        if (processFranchises) {
            relationsPromises.push(
                this.handleManyToMany(
                    incoming,
                    existing,
                    "franchises",
                    context,
                ),
            );
        }
        if (processPlatforms) {
            relationsPromises.push(
                this.handleManyToMany(incoming, existing, "platforms", context),
            );
        }
        if (processKeywords) {
            relationsPromises.push(
                this.handleManyToMany(incoming, existing, "keywords", context),
            );
        }
        if (processGenres) {
            relationsPromises.push(
                this.handleManyToMany(incoming, existing, "genres", context),
            );
        }
        if (processDlcs) {
            relationsPromises.push(
                this.handleManyToMany(incoming, existing, "dlcs", context),
            );
        }
        if (processExpansions) {
            relationsPromises.push(
                this.handleManyToMany(
                    incoming,
                    existing,
                    "expansions",
                    context,
                ),
            );
        }
        if (processExpandedGames) {
            relationsPromises.push(
                this.handleManyToMany(
                    incoming,
                    existing,
                    "expandedGames",
                    context,
                ),
            );
        }
        if (processSimilarGames) {
            relationsPromises.push(
                this.handleManyToMany(
                    incoming,
                    existing,
                    "similarGames",
                    context,
                ),
            );
        }
        if (processThemes) {
            relationsPromises.push(
                this.handleManyToMany(incoming, existing, "themes", context),
            );
        }
        if (processGameModes) {
            relationsPromises.push(
                this.handleManyToMany(incoming, existing, "gameModes", context),
            );
        }
        if (processPlayerPerspectives) {
            relationsPromises.push(
                this.handleManyToMany(
                    incoming,
                    existing,
                    "playerPerspectives",
                    context,
                ),
            );
        }
        if (processExternalGames) {
            relationsPromises.push(
                this.handleManyToMany(
                    incoming,
                    existing,
                    "externalGames",
                    context,
                ),
            );
        }

        await settleOperations(relationsPromises);

        await this.handleDeepNestedEntities(incoming, existing, context);
        this.logProfilingDuration("processRelationships", startedAt, {
            gameId: incoming.id,
            directRelationHandlers: relationsPromises.length,
        });
    }

    /**
     * ManyToMany models can't be easily upserted, since the junction table is not inserted/updated automatically (without .save).
     * To both fix this and circumvent the .save() bug, use the QueryBuilder with the .relation() method.
     * @see https://github.com/typeorm/typeorm/issues/1754
     */
    async handleManyToMany<
        K extends ArrayKeys<Game>,
        V extends Game[K],
        E extends V extends Array<infer U extends ObjectWithChecksum>
            ? U
            : never,
    >(
        incoming: IGDBPartialGame,
        existing: Game,
        propertyPath: K,
        context: GameImportContext,
    ) {
        const target = GamePropertyPathToEntityMap[propertyPath]!;
        const repository = context.manager.getRepository(target);
        const gameEntityMetadata = context.manager.connection.getMetadata(Game);
        const incomingData = incoming[propertyPath] as E[] | undefined;
        const existingRows = existing[propertyPath] as E[];
        // GameNode-owned (bulk/curated) rows are not part of IGDB's list, so they must neither be diffed nor removed.
        const existingData =
            propertyPath === "externalGames" && existingRows
                ? existingRows.filter(
                      (row) =>
                          (row as unknown as GameExternalGame).origin ===
                          "igdb",
                  )
                : existingRows;

        if (incomingData == undefined) {
            return;
        }
        if (target === Game && incomingData.length) {
            for (const reference of incomingData) {
                const entry = reference as {
                    id?: number;
                    name?: string;
                    slug?: string;
                };
                if (
                    !Number.isSafeInteger(entry.id) ||
                    entry.id! <= 0 ||
                    typeof entry.name !== "string" ||
                    !entry.name.trim() ||
                    entry.name.length > 255 ||
                    typeof entry.slug !== "string" ||
                    !entry.slug.trim() ||
                    entry.slug.length > 255
                ) {
                    throw new InvalidGameEntryError(entry.id);
                }
            }
            const references = incomingData as unknown as {
                id: number;
                name: string;
                slug: string;
            }[];
            // Existence only: locking referenced rows serialized unrelated imports and caused deadlocks.
            const stored = new Set(
                (
                    await this.leaf(context, () =>
                        repository.find({
                            where: {
                                id: In(references.map((entry) => entry.id)),
                            },
                            select: { id: true },
                        }),
                    )
                ).map((row) => row.id),
            );
            for (const entry of references) {
                if (stored.has(entry.id)) continue;
                stored.add(entry.id);
                await this.leaf(context, async () => {
                    const statisticsTargetId = await createStatisticsTarget(
                        context.manager,
                        StatisticsSourceType.GAME,
                    );
                    const inserted = await repository
                        .createQueryBuilder()
                        .insert()
                        .values({
                            id: entry.id,
                            name: entry.name,
                            slug: entry.slug,
                            checksum: null as unknown as string,
                            statisticsTargetId,
                        } as any)
                        .orIgnore()
                        .execute();
                    // A concurrent import inserted it first; drop the unused target.
                    if (Number(inserted.raw.affectedRows) === 0) {
                        await context.manager.delete(MetricTotal, {
                            targetId: statisticsTargetId,
                        });
                        await context.manager.delete(StatisticsTarget, {
                            id: statisticsTargetId,
                        });
                    }
                });
            }
        }
        if (
            !context.forceReconciliation &&
            !hasChecksumChanged(incomingData, existingData)
        ) {
            return;
        }

        const incomingParsed = incomingData.map((item) =>
            repository.create({ ...item, game: existing, gameId: existing.id }),
        );

        const existingIds = new Set(existingData.map((item) => item.id));
        const incomingIds = new Set(incomingData.map((item) => item.id));
        const existingNotInIncoming = existingData.filter(
            (item) => !incomingIds.has(item.id),
        );
        const incomingNotInExisting = incomingData.filter(
            (item) => !existingIds.has(item.id),
        );

        const isSelfReferencing =
            repository.target === gameEntityMetadata.target;
        /**
         * Only performs upsert if entity is not self referencing (Game to Game relations).
         */
        if (!isSelfReferencing) {
            if (this.shouldProfileSync)
                this.logger.log(
                    `Upserting ${incomingParsed.length} items for ${String(propertyPath)}`,
                );
            if (incomingParsed.length !== 0)
                await this.leaf(context, () =>
                    repository.upsert(incomingParsed, ["id"]),
                );
        }

        // One-to-many: the upsert already links rows; detaching would NULL the NOT NULL gameId. IGDB deletions are not propagated.
        if (propertyPath === "externalGames") return;

        if (
            incomingNotInExisting.length === 0 &&
            existingNotInIncoming.length === 0
        ) {
            return;
        }

        if (this.shouldProfileSync)
            this.logger.log(
                `Updating relations for ${String(propertyPath)} - Adding: ${incomingNotInExisting.length}, Removing: ${existingNotInIncoming.length}`,
            );
        await this.leaf(context, () =>
            repository
                .createQueryBuilder()
                .relation(Game, propertyPath)
                .of(existing)
                // Updates the junction table with new/removed associations
                .addAndRemove(incomingNotInExisting, existingNotInIncoming),
        );
    }

    async handleOneToMany<
        K extends ArrayKeys<Game>,
        V extends Game[K],
        E extends V extends Array<infer U extends ObjectWithChecksum>
            ? U
            : never,
    >(
        incoming: IGDBPartialGame,
        existing: Game,
        propertyPath: K,
        context: GameImportContext,
    ) {
        const repository = context.manager.getRepository(
            GamePropertyPathToEntityMap[propertyPath]!,
        );
        const incomingData = incoming[propertyPath] as E[] | undefined;
        const existingData = existing[propertyPath] as unknown as E[];

        if (incomingData == undefined) {
            return;
        }
        if (
            !context.forceReconciliation &&
            !hasChecksumChanged(incomingData, existingData)
        ) {
            return;
        }

        const incomingParsed = incomingData.map((item) =>
            repository.create({ ...item, game: existing, gameId: existing.id }),
        );

        if (this.shouldProfileSync)
            this.logger.log(
                `Upserting ${incomingParsed.length} items for ${String(propertyPath)}`,
            );
        if (incomingParsed.length !== 0)
            await this.leaf(context, () =>
                repository.upsert(incomingParsed, ["id"]),
            );
    }

    async handleOneToOne<
        K extends "cover",
        V extends Game[K],
        E extends V extends ObjectWithChecksum ? V : never,
    >(
        incoming: IGDBPartialGame,
        existing: Game,
        propertyPath: K,
        context: GameImportContext,
    ) {
        const repository = context.manager.getRepository(
            GamePropertyPathToEntityMap[propertyPath]!,
        );
        const incomingData = incoming[propertyPath] as E | undefined;
        const existingData = existing[propertyPath] as E | undefined;

        if (incomingData == undefined || typeof incomingData !== "object") {
            return;
        }

        if (
            !context.forceReconciliation &&
            existingData &&
            incomingData.id === existingData.id &&
            incomingData.checksum === existingData.checksum
        ) {
            return;
        }

        const incomingParsed = repository.create({
            ...incomingData,
            game: existing,
            gameId: existing.id,
        });

        if (this.shouldProfileSync)
            this.logger.log(`Upserting item for ${String(propertyPath)}`);

        await this.leaf(context, () =>
            repository.upsert(incomingParsed, ["id"]),
        );
        await this.leaf(context, () =>
            repository
                .createQueryBuilder()
                .relation(Game, propertyPath)
                .of(existing)
                .set(incomingParsed),
        );
    }

    async handleCompanies(
        incoming: IGDBPartialGame,
        existing: Game,
        context: GameImportContext,
    ) {
        const companies = (incoming.involvedCompanies ?? []).map(
            (involvedCompany) => involvedCompany.company,
        );
        companies.push(
            ...(incoming.gameEngines ?? []).flatMap((ge) => ge.companies),
        );

        if (companies.length === 0) return;

        const existingCompanies: GameCompany[] = [
            ...(existing.involvedCompanies ?? []).flatMap((ic) => ic.company),
            ...(existing.gameEngines ?? []).flatMap((ge) => ge.companies),
        ];

        const validCompanies = companies.filter(
            (company): company is DeepPartial<GameCompany> =>
                company != undefined,
        );
        const existingCompanyChecksums = new Set(
            existingCompanies
                .map((company) => company.checksum)
                .filter(
                    (checksum): checksum is string => checksum != undefined,
                ),
        );
        const existingLogos = existingCompanies
            .map((company) => company.logo)
            .filter(Boolean) as GameCompanyLogo[];
        const existingLogoChecksums = new Set(
            existingLogos
                .map((logo) => logo.checksum)
                .filter(
                    (checksum): checksum is string => checksum != undefined,
                ),
        );

        const changedCompaniesById = new Map<
            number,
            DeepPartial<GameCompany>
        >();
        const changedLogosById = new Map<
            number,
            DeepPartial<GameCompanyLogo>
        >();

        for (const company of validCompanies) {
            if (
                company.id == undefined ||
                company.checksum == undefined ||
                (!context.forceReconciliation &&
                    existingCompanyChecksums.has(company.checksum)) ||
                changedCompaniesById.has(company.id)
            ) {
                continue;
            }

            changedCompaniesById.set(company.id, {
                ...company,
                parentId: company.parent?.id,
            });
        }

        for (const company of validCompanies) {
            const logo = company.logo;
            if (
                logo?.id == undefined ||
                logo.checksum == undefined ||
                (!context.forceReconciliation &&
                    existingLogoChecksums.has(logo.checksum)) ||
                changedLogosById.has(logo.id)
            ) {
                continue;
            }

            changedLogosById.set(logo.id, {
                ...logo,
            });
        }

        const changedCompanies = [...changedCompaniesById.values()];
        const changedLogos = [...changedLogosById.values()];

        if (changedLogos.length !== 0) {
            const logoRepository =
                context.manager.getRepository(GameCompanyLogo);
            await this.leaf(context, () =>
                logoRepository.upsert(changedLogos, ["id"]),
            );
        }

        if (changedCompanies.length !== 0) {
            const companyRepository =
                context.manager.getRepository(GameCompany);
            await this.leaf(context, () =>
                companyRepository.upsert(changedCompanies, ["id"]),
            );
        }
    }

    async handleEngines(
        incoming: IGDBPartialGame,
        existing: Game,
        context: GameImportContext,
    ) {
        const repository = context.manager.getRepository(GameEngine);
        const engines = incoming.gameEngines ?? [];
        const existingEnginesMap = new Map(
            existing.gameEngines?.map((item) => [item.id, item]),
        );

        if (engines.length === 0) return;

        await this.handleManyToMany(incoming, existing, "gameEngines", context);

        const enginePlatforms = engines.flatMap(
            (engine) => (engine.platforms ?? []) as GamePlatform[],
        );
        const existingPlatformChecksums = new Map(
            existing.gameEngines
                ?.flatMap((engine) => engine.platforms ?? [])
                .map((platform) => [platform.id, platform.checksum]),
        );
        const uniqueEnginePlatforms = [
            ...new Map(
                enginePlatforms.map(
                    (platform) => [platform.id!, platform] as const,
                ),
            ).values(),
        ].filter(
            (platform) =>
                context.forceReconciliation ||
                existingPlatformChecksums.get(platform.id) !==
                    platform.checksum,
        );
        if (uniqueEnginePlatforms.length !== 0)
            await this.leaf(context, () =>
                context.manager
                    .getRepository(GamePlatform)
                    .upsert(uniqueEnginePlatforms, ["id"]),
            );

        for (const engine of engines) {
            const existingPlatforms =
                existingEnginesMap.get(engine.id!)?.platforms ??
                ((await repository
                    .createQueryBuilder()
                    .relation(GameEngine, "platforms")
                    .of(engine)
                    .loadMany()) as GamePlatform[]);
            const incomingPlatforms = [
                ...new Map(
                    ((engine.platforms ?? []) as GamePlatform[]).map(
                        (platform) => [platform.id!, platform] as const,
                    ),
                ).values(),
            ];
            const existingPlatformIds = new Set(
                existingPlatforms.map((platform) => platform.id!),
            );
            const incomingPlatformIds = new Set(
                incomingPlatforms.map((platform) => platform.id!),
            );

            const existingNotInIncoming = existingPlatforms.filter(
                (platform) => !incomingPlatformIds.has(platform.id!),
            );
            const incomingNotInExisting = incomingPlatforms.filter(
                (platform) => !existingPlatformIds.has(platform.id!),
            );

            if (incomingNotInExisting.length || existingNotInIncoming.length)
                await this.leaf(context, () =>
                    repository
                        .createQueryBuilder()
                        .relation(GameEngine, "platforms")
                        .of(engine)
                        .addAndRemove(
                            incomingNotInExisting,
                            existingNotInIncoming,
                        ),
                );
        }
    }

    /**
     * Logic for handling entities that have deep nested relationships that also need to be upserted. <br>
     * Ordering usually matters here.
     * @param incoming
     * @param existing
     */
    async handleDeepNestedEntities(
        incoming: IGDBPartialGame,
        existing: Game,
        context: GameImportContext,
    ) {
        const startedAt = this.getProfilingStart();
        if (
            incoming.involvedCompanies != undefined ||
            incoming.gameEngines != undefined
        ) {
            await this.handleCompanies(incoming, existing, context);
        }

        if (incoming.involvedCompanies) {
            for (const involvedCompany of incoming.involvedCompanies) {
                involvedCompany.companyId = involvedCompany.company?.id;
            }
            await this.handleManyToMany(
                incoming,
                existing,
                "involvedCompanies",
                context,
            );
        }

        if (incoming.gameEngines != undefined) {
            await this.handleEngines(incoming, existing, context);
        }
        this.logProfilingDuration("handleDeepNestedEntities", startedAt, {
            gameId: incoming.id,
        });
    }

    /**
     * IGDB `version_parent` is a game ID. Link it only when that game is already
     * stored; a forward reference must not create a placeholder game.
     */
    private async resolveVersionParent(
        incoming: IGDBPartialGame,
        context: GameImportContext,
    ) {
        const reference = incoming.versionParent;
        const parentId =
            typeof reference === "number" ? reference : reference?.id;
        const exists =
            Number.isSafeInteger(parentId) &&
            (await context.manager
                .getRepository(Game)
                .existsBy({ id: parentId }));
        incoming.versionParentId = exists ? parentId : null;
        incoming.versionTitle = exists ? (incoming.versionTitle ?? null) : null;
        delete incoming.versionParent;
    }

    /**
     * Design 8: an edition offers its cover to its base game, and a base game
     * offers its own cover to its editions.
     */
    private async upsertEditionOptions(
        incoming: IGDBPartialGame,
        context: GameImportContext,
        isNew = false,
    ) {
        const gameRepository = context.manager.getRepository(Game);
        const cover = incoming.cover;
        const parentId = incoming.versionParentId;
        const options: GameCoverOptionValues[] = [];
        if (parentId) {
            if (cover)
                options.push({
                    ...coverOptionImage(cover),
                    gameId: parentId,
                    kind: GameCoverKind.Edition,
                    origin: GameCoverOrigin.Game,
                    igdbId: incoming.id,
                    label: incoming.versionTitle ?? incoming.name,
                });
            const parent = await this.leaf(context, () =>
                gameRepository.findOne({
                    where: { id: parentId },
                    select: { id: true, name: true },
                    relations: { cover: true },
                }),
            );
            if (parent?.cover)
                options.push({
                    ...coverOptionImage(parent.cover),
                    gameId: parent.id,
                    kind: GameCoverKind.Edition,
                    origin: GameCoverOrigin.Game,
                    igdbId: parent.id,
                    label: parent.name,
                });
        } else if (cover && !isNew) {
            const isBase = await this.leaf(context, () =>
                gameRepository.existsBy({ versionParentId: incoming.id }),
            );
            if (isBase)
                options.push({
                    ...coverOptionImage(cover),
                    gameId: incoming.id,
                    kind: GameCoverKind.Edition,
                    origin: GameCoverOrigin.Game,
                    igdbId: incoming.id,
                    label: incoming.name,
                });
        }
        if (options.length === 0) return;
        await this.leaf(context, () =>
            upsertGameCoverOptions(context.manager, options),
        );
    }

    /**
     * Performs mapping of deprecated fields to their new counterparts.
     * @param incoming
     * @private
     */
    private handleDeprecatedFields(incoming: IGDBPartialGame) {
        if (incoming.externalGames) {
            for (const externalGame of incoming.externalGames) {
                externalGame.category =
                    externalGame.category ?? externalGame.externalGameSource;
                externalGame.media =
                    externalGame.media ?? externalGame.gameReleaseFormat;
            }
        }

        incoming.category = incoming.category ?? incoming.gameType;
        incoming.status = incoming.status ?? incoming.gameStatus;
    }

    private getProfilingStart(): bigint | null {
        if (!this.shouldProfileSync) {
            return null;
        }

        return process.hrtime.bigint();
    }

    private logProfilingDuration(
        label: string,
        startedAt: bigint | null,
        metadata?: Record<string, unknown>,
    ) {
        if (!this.shouldProfileSync || startedAt == null) {
            return;
        }

        const elapsedInMs =
            Number(process.hrtime.bigint() - startedAt) / 1_000_000;
        if (this.shouldProfileSync)
            this.logger.log(
                `${label} took ${elapsedInMs.toFixed(2)}ms`,
                metadata ?? {},
            );
    }
}
