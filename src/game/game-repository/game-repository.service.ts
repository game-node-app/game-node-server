import {
    BadRequestException,
    HttpException,
    HttpStatus,
    Injectable,
    Logger,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Game } from "./entities/game.entity";
import { DataSource, EntityNotFoundError, In, Repository } from "typeorm";
import { GameArtwork } from "./entities/game-artwork.entity";
import { GameGenre } from "./entities/game-genre.entity";
import { GameInvolvedCompany } from "./entities/game-involved-company.entity";
import { GameMode } from "./entities/game-mode.entity";
import { GamePlatform } from "./entities/game-platform.entity";
import { GamePlayerPerspective } from "./entities/game-player-perspective.entity";
import { GameScreenshot } from "./entities/game-screenshot.entity";
import { GameTheme } from "./entities/game-theme.entity";
import { GameRepositoryFindAllDto } from "./dto/game-repository-find-all.dto";
import { buildBaseFindOptions } from "../../utils/buildBaseFindOptions";
import type { TPaginationData } from "../../utils/pagination/pagination-response.dto";
import { BaseFindDto } from "../../utils/base-find.dto";
import { GameRepositoryFindOneDto } from "./dto/game-repository-find-one.dto";
import { GameRepositoryFilterDto } from "./dto/game-repository-filter.dto";
import { GameExternalStoreDto } from "./dto/game-external-store.dto";
import { toMap } from "../../utils/toMap";
import { getRelationLoadStrategy } from "../../utils/getRelationLoadStrategy";
import { ExternalGameService } from "../external-game/external-game.service";
import {
    getIconNameForExternalGameCategory,
    getStoreNameForExternalGameCategory,
} from "../external-game/external-game.utils";
import { buildGameFilterFindOptions } from "./utils/build-game-filter-find-options";
import { Cacheable } from "../../utils/cacheable";
import { hours, minutes } from "@nestjs/throttler";
import {
    getIconNamesForPlatformAbbreviations,
    getRelationsCacheKey,
} from "./game-repository.utils";
import { Cache } from "@nestjs/cache-manager";
import {
    FindGamesByCollectionTypeRequestDto,
    GameRepositoryCollectionType,
} from "./dto/game-repository-collection.dto";
import { GameRelatedGamesResponseDto } from "./dto/game-related-games.dto";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { getPreviousDate } from "../../statistics/statistics.utils";
import { MATURE_THEME_ID } from "../game-filter/game-filter.constants";
import { EGameCategory } from "./game-repository.constants";
import type { FindOptionsRelations } from "typeorm";

dayjs.extend(utc);

const PUBLIC_GAME_RESOURCES = {
    platforms: GamePlatform,
    genres: GameGenre,
    themes: GameTheme,
    gameModes: GameMode,
    playerPerspectives: GamePlayerPerspective,
} as const;

export type GamePublicResource = keyof typeof PUBLIC_GAME_RESOURCES;

const STATIC_RESOURCE_TTL_MS = minutes(15);

// Join tables for the tiny IGDB lookup tables (~276 rows total); each branch uses a covering index on gameId.
const STATIC_GAME_RELATION_TABLES: Record<
    GamePublicResource,
    readonly [table: string, targetCol: string]
> = {
    genres: ["game_genres_game_genre", "gameGenreId"],
    gameModes: ["game_game_modes_game_mode", "gameModeId"],
    themes: ["game_themes_game_theme", "gameThemeId"],
    platforms: ["game_platform_games_game", "gamePlatformId"],
    playerPerspectives: [
        "game_player_perspectives_game_player_perspective",
        "gamePlayerPerspectiveId",
    ],
};

type FastRelationsPlan = {
    cover: boolean;
    screenshots: boolean;
    artworks: boolean;
    staticRelations: GamePublicResource[];
    involvedCompanies: boolean;
    involvedCompaniesCompany: boolean;
};

/**
 * Matches relation shapes we can hydrate in 1-5 indexed queries instead of TypeORM's
 * 2-queries-per-relation `query` strategy; anything else falls back to TypeORM.
 */
function parseFastRelations(
    relations?: FindOptionsRelations<Game>,
): FastRelationsPlan | null {
    if (relations == undefined) {
        return {
            cover: false,
            screenshots: false,
            artworks: false,
            staticRelations: [],
            involvedCompanies: false,
            involvedCompaniesCompany: false,
        };
    }
    if (typeof relations !== "object" || Array.isArray(relations)) return null;

    const plan: FastRelationsPlan = {
        cover: false,
        screenshots: false,
        artworks: false,
        staticRelations: [],
        involvedCompanies: false,
        involvedCompaniesCompany: false,
    };

    for (const [key, value] of Object.entries(relations)) {
        if (value === false || value === undefined) continue;
        if (key === "cover" || key === "screenshots" || key === "artworks") {
            if (value !== true) return null;
            plan[key] = true;
        } else if (Object.hasOwn(STATIC_GAME_RELATION_TABLES, key)) {
            if (value !== true) return null;
            plan.staticRelations.push(key as GamePublicResource);
        } else if (key === "involvedCompanies") {
            if (value === true) {
                plan.involvedCompanies = true;
            } else if (
                typeof value === "object" &&
                value !== null &&
                !Array.isArray(value)
            ) {
                plan.involvedCompanies = true;
                for (const [nestedKey, nestedValue] of Object.entries(value)) {
                    if (nestedValue === false || nestedValue === undefined)
                        continue;
                    if (nestedKey === "company" && nestedValue === true) {
                        plan.involvedCompaniesCompany = true;
                    } else {
                        return null;
                    }
                }
            } else {
                return null;
            }
        } else {
            return null;
        }
    }

    return plan;
}

const RELEASE_COLLECTION_CATEGORIES = [
    EGameCategory.Main,
    EGameCategory.Remaster,
    EGameCategory.Remake,
    EGameCategory.ExpandedGame,
    EGameCategory.DlcAddon,
    EGameCategory.Expansion,
    EGameCategory.StandaloneExpansion,
];

// Lean projection for related game carousels and DLC pickers (omits summary/storyline).
export const RELATED_GAME_FIELDS = [
    "id",
    "name",
    "slug",
    "category",
    "status",
    "firstReleaseDate",
].map((field) => `game.${field}`);

// Each branch hits a covering index: PK (gameId_1, gameId_2) or secondary KEY (gameId_2).
type RelatedGameBucket = Exclude<
    keyof GameRelatedGamesResponseDto,
    "franchise" | "franchiseGames"
>;
const RELATED_GAME_EDGES: ReadonlyArray<
    readonly [
        RelatedGameBucket,
        string,
        "gameId_1" | "gameId_2",
        "gameId_1" | "gameId_2",
    ]
> = [
    ["similarGames", "game_similar_games_game", "gameId_1", "gameId_2"],
    ["dlcs", "game_dlcs_game", "gameId_1", "gameId_2"],
    ["dlcOf", "game_dlcs_game", "gameId_2", "gameId_1"],
    ["expansions", "game_expansions_game", "gameId_1", "gameId_2"],
    ["expansionOf", "game_expansions_game", "gameId_2", "gameId_1"],
    ["expandedGames", "game_expanded_games_game", "gameId_1", "gameId_2"],
    ["expandedGameOf", "game_expanded_games_game", "gameId_2", "gameId_1"],
    ["remakes", "game_remakes_game", "gameId_1", "gameId_2"],
    ["remakeOf", "game_remakes_game", "gameId_2", "gameId_1"],
    ["remasters", "game_remasters_game", "gameId_1", "gameId_2"],
    ["remasterOf", "game_remasters_game", "gameId_2", "gameId_1"],
];

const RELATED_GAMES_UNION_SQL = RELATED_GAME_EDGES.map(
    ([relation, table, matchCol, targetCol]) =>
        `SELECT '${relation}' AS relation, ${targetCol} AS relatedGameId FROM ${table} WHERE ${matchCol} = ?`,
).join(" UNION ALL ");

const FRANCHISE_PREFERRED_CATEGORIES = [
    EGameCategory.Main,
    EGameCategory.Remaster,
    EGameCategory.Remake,
    EGameCategory.ExpandedGame,
];

// Lean collection projection: only the fields the release strip and calendar render.
const COLLECTION_GAME_FIELDS = [
    "id",
    "name",
    "slug",
    "category",
    "status",
    "firstReleaseDate",
    "summary",
].map((field) => `game.${field}`);
export const COLLECTION_COVER_FIELDS = [
    "id",
    "imageId",
    "url",
    "width",
    "height",
    "gameId",
].map((field) => `cover.${field}`);
const COLLECTION_PLATFORM_FIELDS = ["id", "name", "abbreviation"].map(
    (field) => `platforms.${field}`,
);

@Injectable()
export class GameRepositoryService {
    private readonly logger = new Logger(GameRepositoryService.name);
    private readonly staticResourceCache = new Map<
        GamePublicResource,
        { byId: Map<number, any>; expiresAt: number }
    >();
    private readonly staticResourceLoads = new Map<
        GamePublicResource,
        Promise<Map<number, any>>
    >();

    /**
     * @param dataSource
     * @param gamePlatformRepository
     * @param externalGameService
     * @param gameRepository
     */
    constructor(
        private readonly dataSource: DataSource,
        @InjectRepository(GamePlatform)
        private readonly gamePlatformRepository: Repository<GamePlatform>,
        private readonly externalGameService: ExternalGameService,
        @InjectRepository(Game)
        private readonly gameRepository: Repository<Game>,
        private readonly cacheManager: Cache,
    ) {}

    async findOneByIdOrFail(
        id: number,
        dto?: GameRepositoryFindOneDto,
    ): Promise<Game> {
        const cacheKey = this.gameCacheKey(id, dto?.relations);
        const cached = await this.readCachedGames([cacheKey]);
        // The copy keeps callers from mutating an object still referenced by an in-memory cache.
        if (cached[0]) return { ...cached[0] };

        const fastPlan = parseFastRelations(dto?.relations);
        const game = fastPlan
            ? (await this.loadGamesByIdsFast([id], fastPlan))[0]
            : await this.gameRepository.findOneOrFail({
                  where: {
                      id,
                  },
                  relations: dto?.relations,
                  relationLoadStrategy: getRelationLoadStrategy(dto?.relations),
              });
        if (!game) {
            throw new EntityNotFoundError(Game, { where: { id } });
        }
        this.writeCachedGames([game], dto?.relations);
        return game;
    }

    private gameCacheKey(
        gameId: number,
        relations?: FindOptionsRelations<Game>,
    ): string {
        return `game-repo:v1:${gameId}:${getRelationsCacheKey(relations)}`;
    }

    /** Fail-open: any cache error reads as a miss so the database still answers. */
    private async readCachedGames(
        cacheKeys: string[],
    ): Promise<Array<Game | null>> {
        try {
            return await this.cacheManager.mget<Game>(cacheKeys);
        } catch (error) {
            this.logger.warn(`Game cache read failed: ${error}`);
            return [];
        }
    }

    private writeCachedGames(
        games: Game[],
        relations?: FindOptionsRelations<Game>,
    ) {
        if (games.length === 0) return;

        this.cacheManager
            .mset(
                games.map((game) => ({
                    key: this.gameCacheKey(game.id, relations),
                    // Stored apart from the returned row so no caller can mutate the cached object.
                    value: { ...game },
                    ttl: minutes(5),
                })),
            )
            .catch((error) => {
                this.logger.warn(`Game cache write failed: ${error}`);
            });
    }

    private reOrderByIds(originalIds: number[], unOrderedGames: Game[]) {
        const gamesMap = toMap(unOrderedGames, "id");

        return originalIds
            .map((id) => {
                return gamesMap.get(id);
            })
            .filter((game) => game != undefined) as Game[];
    }

    async findAllByIds(dto: GameRepositoryFindAllDto): Promise<Game[]> {
        if (
            dto == undefined ||
            dto.gameIds == undefined ||
            dto.gameIds.length === 0
        ) {
            throw new HttpException("Invalid query.", HttpStatus.BAD_REQUEST);
        }

        const gameIds = [...new Set(dto.gameIds)];
        const cacheKeys = gameIds.map((gameId) =>
            this.gameCacheKey(gameId, dto.relations),
        );
        const cachedGames = await this.readCachedGames(cacheKeys);
        const gamesById = new Map<number, Game>();
        const missedIds: number[] = [];

        gameIds.forEach((gameId, index) => {
            const cached = cachedGames[index];
            if (cached) gamesById.set(gameId, { ...cached });
            else missedIds.push(gameId);
        });

        if (missedIds.length > 0) {
            const fastPlan = parseFastRelations(dto.relations);
            const missedGames = fastPlan
                ? await this.loadGamesByIdsFast(missedIds, fastPlan)
                : await this.gameRepository.find({
                      where: {
                          id: In(missedIds),
                      },
                      relations: dto.relations,
                      relationLoadStrategy: getRelationLoadStrategy(
                          dto.relations,
                      ),
                  });

            for (const game of missedGames) {
                gamesById.set(game.id, game);
            }
            this.writeCachedGames(missedGames, dto.relations);
        }

        if (gamesById.size === 0) {
            throw new HttpException(
                "No games match provided ids",
                HttpStatus.NOT_FOUND,
            );
        }

        return this.reOrderByIds(gameIds, Array.from(gamesById.values()));
    }

    /**
     * Loads games and their common detail-page relations in one parallel round-trip:
     * 1 query for game (+ 1:1 cover), 1 UNION ALL over covering join indexes for static
     * lookup tables, and 1 query each for screenshots, artworks, and involvedCompanies.
     */
    private async loadGamesByIdsFast(
        ids: number[],
        plan: FastRelationsPlan,
    ): Promise<Game[]> {
        if (ids.length === 0) return [];
        const single = ids.length === 1;
        const prefix = this.dataSource?.options?.entityPrefix ?? "";

        const gameQuery = this.gameRepository.createQueryBuilder("game");
        if (plan.cover) {
            gameQuery.leftJoinAndSelect("game.cover", "cover");
        }
        if (single) {
            gameQuery.where("game.id = :id", { id: ids[0] });
        } else {
            gameQuery.where("game.id IN (:...ids)", { ids });
        }

        const [
            games,
            staticEdges,
            initialStaticMaps,
            screenshotsByGame,
            artworksByGame,
            involvedByGame,
        ] = await Promise.all([
            gameQuery.getMany(),
            plan.staticRelations.length > 0
                ? this.loadStaticRelationEdges(
                      ids,
                      plan.staticRelations,
                      prefix,
                  )
                : null,
            plan.staticRelations.length > 0
                ? Promise.all(
                      plan.staticRelations.map(
                          async (relation) =>
                              [
                                  relation,
                                  await this.getStaticResourceMap(relation),
                              ] as const,
                      ),
                  )
                : null,
            plan.screenshots
                ? this.loadGameImagesByGameIds(GameScreenshot, ids)
                : null,
            plan.artworks
                ? this.loadGameImagesByGameIds(GameArtwork, ids)
                : null,
            plan.involvedCompanies
                ? this.loadInvolvedCompaniesByGameIds(
                      ids,
                      plan.involvedCompaniesCompany,
                      prefix,
                  )
                : null,
        ]);

        if (games.length === 0) return [];

        let staticBuckets: Map<GamePublicResource, Map<number, any[]>> | null =
            null;
        if (staticEdges && initialStaticMaps) {
            const maps = new Map<GamePublicResource, Map<number, any>>(
                initialStaticMaps,
            );
            // Reload a lookup table once if IGDB sync just added a new id since the last cache fill.
            const stale = new Set<GamePublicResource>();
            for (const edge of staticEdges) {
                if (!maps.get(edge.relation)?.has(Number(edge.targetId))) {
                    stale.add(edge.relation);
                }
            }
            if (stale.size > 0) {
                await Promise.all(
                    [...stale].map(async (relation) => {
                        maps.set(
                            relation,
                            await this.getStaticResourceMap(relation, true),
                        );
                    }),
                );
            }

            staticBuckets = new Map();
            for (const edge of staticEdges) {
                const entity = maps
                    .get(edge.relation)
                    ?.get(Number(edge.targetId));
                if (!entity) continue;
                let byGame = staticBuckets.get(edge.relation);
                if (!byGame) {
                    byGame = new Map();
                    staticBuckets.set(edge.relation, byGame);
                }
                const gameId = Number(edge.gameId);
                const list = byGame.get(gameId);
                if (list) list.push(entity);
                else byGame.set(gameId, [entity]);
            }
        }

        for (const game of games) {
            const gameId = Number(game.id);
            if (plan.screenshots) {
                game.screenshots = screenshotsByGame!.get(gameId) ?? [];
            }
            if (plan.artworks) {
                game.artworks = artworksByGame!.get(gameId) ?? [];
            }
            if (plan.involvedCompanies) {
                game.involvedCompanies = involvedByGame!.get(gameId) ?? [];
            }
            if (staticBuckets) {
                for (const relation of plan.staticRelations) {
                    (game as Record<string, any>)[relation] =
                        staticBuckets.get(relation)?.get(gameId) ?? [];
                }
            }
        }

        return games;
    }

    private async loadStaticRelationEdges(
        ids: number[],
        relations: GamePublicResource[],
        prefix: string,
    ): Promise<
        Array<{
            relation: GamePublicResource;
            gameId: number | string;
            targetId: number | string;
        }>
    > {
        const placeholders = ids.map(() => "?").join(", ");
        const sql = relations
            .map((relation) => {
                const [table, targetCol] =
                    STATIC_GAME_RELATION_TABLES[relation];
                return `SELECT '${relation}' AS relation, gameId, ${targetCol} AS targetId FROM ${prefix}${table} WHERE gameId IN (${placeholders})`;
            })
            .join(" UNION ALL ");
        const params = relations.flatMap(() => ids);
        return this.dataSource.query(sql, params);
    }

    private async getStaticResourceMap(
        resource: GamePublicResource,
        forceRefresh = false,
    ): Promise<Map<number, any>> {
        const now = Date.now();
        if (!forceRefresh) {
            const cached = this.staticResourceCache.get(resource);
            if (cached && cached.expiresAt > now) return cached.byId;
            const inFlight = this.staticResourceLoads.get(resource);
            if (inFlight) return inFlight;
        }

        const load = this.dataSource
            .getRepository(PUBLIC_GAME_RESOURCES[resource])
            .find()
            .then((rows: Array<{ id: number | string }>) => {
                const byId = new Map<number, any>(
                    rows.map((row) => [Number(row.id), row]),
                );
                this.staticResourceCache.set(resource, {
                    byId,
                    expiresAt: Date.now() + STATIC_RESOURCE_TTL_MS,
                });
                return byId;
            })
            .finally(() => {
                if (this.staticResourceLoads.get(resource) === load) {
                    this.staticResourceLoads.delete(resource);
                }
            });

        this.staticResourceLoads.set(resource, load);
        return load;
    }

    private async loadGameImagesByGameIds<
        T extends GameScreenshot | GameArtwork,
    >(entity: new () => T, ids: number[]): Promise<Map<number, T[]>> {
        const qb = this.dataSource
            .getRepository(entity)
            .createQueryBuilder("img");
        if (ids.length === 1) {
            const items = await qb
                .where("img.gameId = :id", { id: ids[0] })
                .getMany();
            return new Map([[Number(ids[0]), items]]);
        }
        const { entities, raw } = await qb
            .addSelect("img.gameId", "img_gameId")
            .where("img.gameId IN (:...ids)", { ids })
            .getRawAndEntities();
        const byGameId = new Map<number, T[]>();
        for (let i = 0; i < entities.length; i++) {
            const gameId = Number(raw[i].img_gameId);
            const list = byGameId.get(gameId);
            if (list) list.push(entities[i]);
            else byGameId.set(gameId, [entities[i]]);
        }
        return byGameId;
    }

    private async loadInvolvedCompaniesByGameIds(
        ids: number[],
        includeCompany: boolean,
        prefix: string,
    ): Promise<Map<number, GameInvolvedCompany[]>> {
        const qb = this.dataSource
            .getRepository(GameInvolvedCompany)
            .createQueryBuilder("ic")
            .innerJoin(
                `${prefix}game_involved_companies_game_involved_company`,
                "map",
                "map.gameInvolvedCompanyId = ic.id",
            );
        if (includeCompany) {
            qb.leftJoinAndSelect("ic.company", "company");
        }
        if (ids.length === 1) {
            const items = await qb
                .where("map.gameId = :id", { id: ids[0] })
                .getMany();
            return new Map([[Number(ids[0]), items]]);
        }

        const { entities, raw } = await qb
            .addSelect("map.gameId", "map_gameId")
            .where("map.gameId IN (:...ids)", { ids })
            .getRawAndEntities();
        const entityById = new Map(entities.map((ic) => [Number(ic.id), ic]));
        const byGameId = new Map<number, GameInvolvedCompany[]>();
        for (const row of raw) {
            const ic = entityById.get(Number(row.ic_id));
            if (!ic) continue;
            const gameId = Number(row.map_gameId);
            const list = byGameId.get(gameId);
            if (list) list.push(ic);
            else byGameId.set(gameId, [ic]);
        }
        return byGameId;
    }

    /**
     * Loads all related-game buckets for one game in at most 2 indexed queries:
     * 1 covering-index UNION ALL over the join tables, then 1 lean PK+cover lookup.
     */
    async findRelatedGames(
        gameId: number,
    ): Promise<GameRelatedGamesResponseDto> {
        const cacheKey = `game-repo:related:v2:${gameId}`;
        try {
            const cached =
                await this.cacheManager.get<GameRelatedGamesResponseDto>(
                    cacheKey,
                );
            if (cached) return cached;
        } catch (error) {
            this.logger.warn(`Related games cache read failed: ${error}`);
        }

        const result: GameRelatedGamesResponseDto = {
            similarGames: [],
            dlcs: [],
            dlcOf: [],
            expansions: [],
            expansionOf: [],
            expandedGames: [],
            expandedGameOf: [],
            remakes: [],
            remakeOf: [],
            remasters: [],
            remasterOf: [],
        };

        const [edges, franchiseRows] = await Promise.all([
            this.dataSource.query<
                Array<{
                    relation: RelatedGameBucket;
                    relatedGameId: string | number;
                }>
            >(
                RELATED_GAMES_UNION_SQL,
                RELATED_GAME_EDGES.map(() => gameId),
            ),
            this.dataSource.query<
                Array<{
                    id: string | number;
                    name: string | null;
                    slug: string | null;
                }>
            >(
                `SELECT franchise.id, franchise.name, franchise.slug
                 FROM game_franchises_game_franchise map
                 INNER JOIN game_franchise franchise ON franchise.id = map.gameFranchiseId
                 WHERE map.gameId = ?
                 ORDER BY franchise.id ASC
                 LIMIT 1`,
                [gameId],
            ),
        ]);

        const franchise = franchiseRows[0];
        result.franchise = franchise
            ? {
                  id: Number(franchise.id),
                  name: franchise.name ?? "",
                  slug: franchise.slug ?? "",
              }
            : null;
        result.franchiseGames = [];

        // Covering-index top-12 pick avoids reading wide game/cover rows for large franchises.
        const franchiseGameIds = franchise
            ? (
                  await this.dataSource.query<
                      Array<{ gameId: string | number }>
                  >(
                      `SELECT map.gameId
                       FROM game_franchises_game_franchise map
                       INNER JOIN game USE INDEX (IDX_game_id_category_release) ON game.id = map.gameId
                       WHERE map.gameFranchiseId = ? AND map.gameId != ?
                       ORDER BY CASE WHEN game.category IN (${FRANCHISE_PREFERRED_CATEGORIES.map(() => "?").join(", ")}) THEN 0 ELSE 1 END ASC,
                                game.firstReleaseDate DESC
                       LIMIT 12`,
                      [franchise.id, gameId, ...FRANCHISE_PREFERRED_CATEGORIES],
                  )
              ).map((row) => Number(row.gameId))
            : [];

        const uniqueIds = Array.from(
            new Set([
                ...edges.map((edge) => Number(edge.relatedGameId)),
                ...franchiseGameIds,
            ]),
        );

        if (uniqueIds.length > 0) {
            const games = await this.gameRepository
                .createQueryBuilder("game")
                .select(RELATED_GAME_FIELDS)
                .leftJoin("game.cover", "cover")
                .addSelect(COLLECTION_COVER_FIELDS)
                .where("game.id IN (:...ids)", { ids: uniqueIds })
                .getMany();

            const gamesById = new Map(
                games.map((game) => [Number(game.id), game]),
            );

            for (const edge of edges) {
                const related = gamesById.get(Number(edge.relatedGameId));
                if (related) result[edge.relation].push(related);
            }
            for (const franchiseGameId of franchiseGameIds) {
                const peer = gamesById.get(franchiseGameId);
                if (peer) result.franchiseGames.push(peer);
            }
        }

        this.cacheManager.set(cacheKey, result, minutes(5)).catch((error) => {
            this.logger.warn(`Related games cache write failed: ${error}`);
        });

        return result;
    }

    /**
     * Genres of the given games without loading the game rows.
     * Uncached on purpose: callers pass user-specific sets of game ids.
     */
    public async findGameGenresByIds(gameIds: number[]) {
        const rows = await this.gameRepository
            .createQueryBuilder("game")
            .innerJoin("game.genres", "genre")
            .select("game.id", "gameId")
            .addSelect("genre.id", "genreId")
            .addSelect("genre.name", "genreName")
            .where("game.id IN (:...gameIds)", { gameIds })
            .getRawMany<{
                gameId: string | number;
                genreId: string | number;
                genreName: string | null;
            }>();

        // MySQL returns bigint columns as strings.
        return rows.map((row) => ({
            gameId: Number(row.gameId),
            genreId: Number(row.genreId),
            genreName: row.genreName,
        }));
    }

    /**
     * Subset of `gameIds` tagged with `themeId`, read from the join table without
     * loading game rows or churning the game cache.
     */
    public async findGameIdsWithTheme(
        gameIds: number[],
        themeId: number,
    ): Promise<number[]> {
        const uniqueIds = [...new Set(gameIds)];
        if (uniqueIds.length === 0) return [];

        const matched: number[] = [];
        for (let i = 0; i < uniqueIds.length; i += 1000) {
            const batch = uniqueIds.slice(i, i + 1000);
            const placeholders = batch.map(() => "?").join(",");
            const rows = await this.dataSource.query<
                Array<{ gameId: string | number }>
            >(
                `SELECT gameId FROM game_themes_game_theme WHERE gameThemeId = ? AND gameId IN (${placeholders})`,
                [themeId, ...batch],
            );
            for (const row of rows) matched.push(Number(row.gameId));
        }

        return matched;
    }

    /**
     * Theme or genre occurrence counts across `gameIds`, aggregated on the join table
     * without loading game rows or churning the game cache.
     */
    public async countGameRelationByIds(
        gameIds: number[],
        relation: "themes" | "genres",
    ): Promise<Map<number, number>> {
        const uniqueIds = [...new Set(gameIds)];
        const counts = new Map<number, number>();
        if (uniqueIds.length === 0) return counts;

        const [table, column] =
            relation === "themes"
                ? ["game_themes_game_theme", "gameThemeId"]
                : ["game_genres_game_genre", "gameGenreId"];

        for (let i = 0; i < uniqueIds.length; i += 1000) {
            const batch = uniqueIds.slice(i, i + 1000);
            const placeholders = batch.map(() => "?").join(",");
            const rows = await this.dataSource.query<
                Array<{ id: string | number; cnt: string | number }>
            >(
                `SELECT ${column} AS id, COUNT(*) AS cnt FROM ${table} WHERE gameId IN (${placeholders}) GROUP BY ${column}`,
                batch,
            );
            for (const row of rows) {
                const id = Number(row.id);
                counts.set(id, (counts.get(id) ?? 0) + Number(row.cnt));
            }
        }

        return counts;
    }

    async findAll(dto: BaseFindDto<Game>): Promise<TPaginationData<Game>> {
        const findOptions = buildBaseFindOptions(dto);
        return this.gameRepository.findAndCount(findOptions);
    }

    /**
     * @warning This operation can be quite expensive.
     * @param filterDto
     */
    @Cacheable(GameRepositoryService.name, minutes(5))
    async findAllIdsWithFilters(
        filterDto: GameRepositoryFilterDto,
    ): Promise<Game[]> {
        const findOptions = buildBaseFindOptions(filterDto);
        const whereOptions = buildGameFilterFindOptions(filterDto);

        const games = await this.gameRepository.find({
            ...findOptions,
            where: whereOptions,
        });

        if (filterDto.ids) {
            return this.reOrderByIds(filterDto.ids, games);
        }

        return games;
    }

    @Cacheable(GameRepositoryService.name, hours(1))
    async findGameExternalStores(gameId: number) {
        const externalGames = await this.externalGameService.findAllForGameId([
            gameId,
        ]);
        if (externalGames.length === 0) {
            throw new HttpException(
                "Game has no external stores registered",
                HttpStatus.NOT_FOUND,
            );
        }

        const uniqueExternalGamesMap = toMap(externalGames, "category");

        const uniqueExternalGames = Array.from(uniqueExternalGamesMap.values());

        return uniqueExternalGames.map((externalGame) => {
            const icon = getIconNameForExternalGameCategory(
                externalGame.category?.valueOf(),
            );
            const storeName = getStoreNameForExternalGameCategory(
                externalGame.category?.valueOf(),
            );
            const storeDto: GameExternalStoreDto = {
                ...externalGame,
                icon,
                storeName,
            };

            return storeDto;
        });
    }

    async getResource(resource: GamePublicResource | string): Promise<any> {
        if (
            typeof resource !== "string" ||
            !Object.hasOwn(PUBLIC_GAME_RESOURCES, resource)
        ) {
            throw new HttpException("Resource type not allowed", 400);
        }

        return this.loadResource(resource as GamePublicResource);
    }

    @Cacheable(GameRepositoryService.name, hours(1))
    private async loadResource(resource: GamePublicResource): Promise<any> {
        const resourceRepository = this.dataSource.getRepository(
            PUBLIC_GAME_RESOURCES[resource],
        );
        return await resourceRepository.find();
    }

    async getGamePlatformsMap<T extends "id" | "name" | "abbreviation">(
        identifier: T,
    ) {
        const platforms: GamePlatform[] = await this.getResource("platforms");

        return toMap(platforms, identifier);
    }

    @Cacheable(GameRepositoryService.name, minutes(30))
    async getIconsNamesForPlatforms(gameId: number) {
        const platforms = await this.gamePlatformRepository.find({
            where: {
                games: {
                    id: gameId,
                },
            },
        });
        if (platforms.length === 0) return [];
        const platformAbbreviations = platforms.map(
            (platform) => platform.abbreviation,
        );
        return getIconNamesForPlatformAbbreviations(platformAbbreviations);
    }

    public async findGamesByCollectionType(
        dto: FindGamesByCollectionTypeRequestDto,
    ): Promise<TPaginationData<Game>> {
        const { from, to } = this.resolveCollectionBounds(dto);
        const relations = dto.relations ?? {};
        const { skip, take } = buildBaseFindOptions(dto);
        // Omitted bounds roll at UTC midnight, so the current day is part of the key.
        const dayBucket =
            dto.from && dto.to ? "fixed" : dayjs().utc().format("YYYY-MM-DD");
        const cacheKey = [
            "game-repo:collection:v1",
            dto.collectionType,
            dto.from ?? "default",
            dto.to ?? "default",
            dayBucket,
            skip,
            take,
            getRelationsCacheKey(relations),
        ].join(":");

        try {
            const cached =
                await this.cacheManager.get<TPaginationData<Game>>(cacheKey);
            if (cached) return cached;
        } catch (error) {
            this.logger.warn(`Collection cache read failed: ${error}`);
        }

        // Page and count on game alone: with the platforms join TypeORM wraps the page in a DISTINCT
        // over every matching game x platform row (78 ms vs 0.2 ms on prod), then loads relations for the page.
        const page = this.gameRepository
            .createQueryBuilder("game")
            .select("game.id")
            .where(
                "NOT EXISTS (SELECT 1 FROM game_themes_game_theme mature WHERE mature.gameId = game.id AND mature.gameThemeId = :matureThemeId)",
                { matureThemeId: MATURE_THEME_ID },
            )
            .andWhere("game.category IN (:...categories)", {
                categories: RELEASE_COLLECTION_CATEGORIES,
            })
            .andWhere("game.firstReleaseDate >= :from", { from })
            .orderBy("game.firstReleaseDate", "ASC")
            // Many games share a date (e.g. year-end placeholders); ID keeps pages stable.
            .addOrderBy(
                "COALESCE(game.totalRatingCount, game.aggregatedRatingCount, 0)",
                "DESC",
            )
            .addOrderBy("game.id", "ASC")
            .offset(skip)
            .limit(take);

        if (to) {
            page.andWhere("game.firstReleaseDate <= :to", { to });
        }

        const [pageGames, count] = await page.getManyAndCount();
        const ids = pageGames.map((game) => game.id);
        const query = this.gameRepository
            .createQueryBuilder("game")
            .select(COLLECTION_GAME_FIELDS)
            .whereInIds(ids);

        for (const [relation, value] of Object.entries(relations)) {
            if (!value) continue;

            if (relation === "cover") {
                query
                    .leftJoin("game.cover", "cover")
                    .addSelect(COLLECTION_COVER_FIELDS);
            } else if (relation === "platforms") {
                query
                    .leftJoin("game.platforms", "platforms")
                    .addSelect(COLLECTION_PLATFORM_FIELDS);
            } else {
                // shortcut: extra relations only load their top level, upgrade if a caller nests them.
                query.leftJoinAndSelect(`game.${relation}`, relation);
            }
        }

        const games = ids.length > 0 ? await query.getMany() : [];
        const byId = new Map(games.map((game) => [game.id, game]));
        // Keeps the page order; a game deleted between the two reads is dropped.
        const result: TPaginationData<Game> = [
            ids.flatMap((id) => byId.get(id) ?? []),
            count,
        ];

        this.cacheManager.set(cacheKey, result, minutes(15)).catch((error) => {
            this.logger.warn(`Collection cache write failed: ${error}`);
        });

        return result;
    }

    private resolveCollectionBounds(dto: FindGamesByCollectionTypeRequestDto): {
        from: Date;
        to?: Date;
    } {
        const parse = (value: string | undefined, field: "from" | "to") => {
            if (value === undefined) return undefined;

            const parsed = dayjs.utc(value);
            if (!parsed.isValid()) {
                throw new BadRequestException(`Invalid '${field}' date.`);
            }
            return parsed.toDate();
        };

        const from = parse(dto.from, "from");
        const to = parse(dto.to, "to");
        if (from && to && from.getTime() > to.getTime()) {
            throw new BadRequestException(
                "'from' must be before or equal to 'to'.",
            );
        }

        switch (dto.collectionType) {
            case GameRepositoryCollectionType.UPCOMING:
                return {
                    from: from ?? dayjs().utc().startOf("day").toDate(),
                    to,
                };
            case GameRepositoryCollectionType.RECENTLY_RELEASED:
                return {
                    from: from ?? getPreviousDate(30),
                    to: to ?? dayjs().utc().endOf("day").toDate(),
                };
            default:
                throw new BadRequestException("Invalid collection type.");
        }
    }
}
