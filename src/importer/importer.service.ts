import { PlayerSyncWrite } from "../sync/player-sync-attempt";
import {
    BadRequestException,
    HttpException,
    HttpStatus,
    Injectable,
} from "@nestjs/common";
import {
    LibraryPrivateSyncError,
    ProviderSyncError,
} from "../sync/provider-sync.error";
import { ConnectionProviderRegistry } from "../connection/connection-provider.registry";
import { InjectRepository } from "@nestjs/typeorm";
import { ImporterProcessedEntry } from "./entity/importer-processed-entry.entity";
import { In, Repository } from "typeorm";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { ImporterIgnoredEntry } from "./entity/importer-ignored-entry.entity";
import { ConnectionsService } from "../connection/connections.service";
import { EConnectionType } from "../connection/connections.constants";
import {
    SteamSyncService,
    steamGameName,
} from "../sync/steam/steam-sync.service";
import { registerUnmappedEpicNamespaces } from "../sync/epic/register-unmapped-epic-namespaces";
import { ImporterStatusUpdateRequestDto } from "./dto/importer-status-update-request.dto";
import {
    EImporterErrorCode,
    EImporterOrderBy,
    EImporterSource,
} from "./importer.constants";
import { EGameExternalGameCategory } from "../game/game-repository/game-repository.constants";
import { ImporterUnprocessedRequestDto } from "./dto/importer-unprocessed-request.dto";
import type { TPaginationData } from "../utils/pagination/pagination-response.dto";
import { ImporterEntry } from "./entity/importer-entry.entity";
import { PsnSyncService } from "../sync/psn/psn-sync.service";
import { ImporterResponseItemDto } from "./dto/importer-response-item.dto";
import { ExternalGameService } from "../game/external-game/external-game.service";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { XboxSyncService } from "../sync/xbox/xbox-sync.service";
import { EpicSyncService } from "../sync/epic/epic-sync.service";
import { GogSyncService } from "../sync/gog/gog-sync.service";
import { AmazonSyncService } from "../sync/amazon/amazon-sync.service";
import { NintendoSyncService } from "../sync/nintendo/nintendo-sync.service";
import {
    NINTENDO_PLATFORM_IDS,
    NINTENDO_PLATFORM_NAMES,
} from "../sync/nintendo/nintendo-sync.types";
import { RetroAchievementsSyncService } from "../sync/retroachievements/retroachievements-sync.service";
import { RETROACHIEVEMENTS_PLATFORM_IDS } from "../sync/retroachievements/retroachievements-platforms";
import { psnPlatformName } from "../sync/psn/psn-platform-name";
import { ImporterSearchService } from "./importer-search/importer-search.service";
import { PreferredPlatformService } from "../preferred-platform/preferred-platform.service";
import { getPreferredXboxPlatformAbbreviation } from "../sync/xbox/util/get-preferred-xbox-platform-abbreviation";
import { GameRepositoryService } from "../game/game-repository/game-repository.service";
import { getPsnPlatformAbbreviation } from "../sync/psn/util/get-psn-platform-abbreviation";
import { importerToConnectionSource } from "./importer.util";
import { ImporterBatchStatusRequestDto } from "./dto/importer-batch-status-request.dto";
import { Library } from "../libraries/entities/library.entity";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { EConnectionAuthStatus } from "../connection/connections.constants";
import { Transactional } from "typeorm-transactional";
import { ImporterPaginatedResponseDto } from "./dto/importer-paginated-response.dto";
import { buildPaginationResponse } from "../utils/pagination/buildPaginationResponse";
import dayjs from "dayjs";
import duration from "dayjs/plugin/duration";

dayjs.extend(duration);

type ImporterPlayMeta = Pick<
    ImporterResponseItemDto,
    "playtimeMinutes" | "lastPlayedAt"
>;

/** Sums playtime and keeps the latest play date across editions of the same game. */
function mergePlayMeta(target: ImporterPlayMeta, source: ImporterPlayMeta) {
    if (source.playtimeMinutes != null)
        target.playtimeMinutes =
            (target.playtimeMinutes ?? 0) + source.playtimeMinutes;
    if (source.lastPlayedAt === null) {
        target.lastPlayedAt ??= null;
        return;
    }
    if (!source.lastPlayedAt) return;
    const latest = Date.parse(source.lastPlayedAt);
    if (
        latest >
        (target.lastPlayedAt
            ? Date.parse(target.lastPlayedAt)
            : Number.NEGATIVE_INFINITY)
    )
        target.lastPlayedAt = source.lastPlayedAt;
}

function sortImporterEntries(
    entries: ImporterResponseItemDto[],
    orderBy: EImporterOrderBy,
) {
    if (entries.length < 2) return entries;
    const lastPlayedMs = new Map<ImporterResponseItemDto, number>();
    if (orderBy !== EImporterOrderBy.NAME) {
        for (const entry of entries) {
            lastPlayedMs.set(
                entry,
                entry.lastPlayedAt ? Date.parse(entry.lastPlayedAt) : -1,
            );
        }
    }
    const playtime = (entry: ImporterResponseItemDto) =>
        entry.playtimeMinutes ?? -1;
    const name = (entry: ImporterResponseItemDto) => entry.name ?? "";
    if (orderBy === EImporterOrderBy.LAST_PLAYED)
        return entries.sort(
            (a, b) =>
                lastPlayedMs.get(b)! - lastPlayedMs.get(a)! ||
                playtime(b) - playtime(a) ||
                name(a).localeCompare(name(b)),
        );
    if (orderBy === EImporterOrderBy.NAME)
        return entries.sort((a, b) => name(a).localeCompare(name(b)));
    return entries.sort(
        (a, b) =>
            playtime(b) - playtime(a) ||
            lastPlayedMs.get(b)! - lastPlayedMs.get(a)! ||
            name(a).localeCompare(name(b)),
    );
}

/**
 * Matched provider libraries are reused for this long, so paging, sorting, searching and
 * batch writes don't re-match the whole library on every request.
 */
const CANDIDATE_CACHE_TTL_MS = 60_000;
/** Upper bound on cached candidate rows per process (~a few dozen MB worst case). */
const CANDIDATE_CACHE_MAX_ITEMS = 100_000;

interface CandidateCacheEntry {
    expiresAt: number;
    promise: Promise<ImporterResponseItemDto[]>;
    size: number;
}

@Injectable()
export class ImporterService {
    private readonly candidateCache = new Map<string, CandidateCacheEntry>();
    private candidateCacheItems = 0;

    constructor(
        @InjectRepository(ImporterProcessedEntry)
        private readonly processedEntryRepository: Repository<ImporterProcessedEntry>,
        @InjectRepository(ImporterIgnoredEntry)
        private readonly ignoredEntryRepository: Repository<ImporterIgnoredEntry>,
        private readonly importerSearchService: ImporterSearchService,
        private readonly connectionsService: ConnectionsService,
        private readonly steamSyncService: SteamSyncService,
        private readonly externalGameService: ExternalGameService,
        private readonly psnSyncService: PsnSyncService,
        private readonly xboxSyncService: XboxSyncService,
        private readonly gameRepositoryService: GameRepositoryService,
        private readonly providerRegistry: ConnectionProviderRegistry,
        @InjectRepository(CollectionEntry)
        private readonly collectionEntryRepository: Repository<CollectionEntry>,
        @InjectRepository(Game)
        private readonly gameRepository: Repository<Game>,
        private readonly epicSyncService: EpicSyncService,
        private readonly nintendoSyncService: NintendoSyncService,
        private readonly gogSyncService: GogSyncService,
        private readonly amazonSyncService: AmazonSyncService,
        private readonly retroAchievementsSyncService: RetroAchievementsSyncService,
    ) {
        providerRegistry.registerSyncHandlers(EConnectionType.STEAM, {
            fetchLibraryGames: (userId, includeMarked, sourceUserId) =>
                this.findUnprocessedSteamEntries(
                    userId,
                    includeMarked,
                    sourceUserId,
                ),
        });
        providerRegistry.registerSyncHandlers(EConnectionType.PSN, {
            fetchLibraryGames: (userId, includeMarked, sourceUserId) =>
                this.findUnprocessedPsnEntries(
                    userId,
                    includeMarked,
                    sourceUserId,
                ),
        });
        providerRegistry.registerSyncHandlers(EConnectionType.XBOX, {
            fetchLibraryGames: (userId, includeMarked, sourceUserId) =>
                this.findUnprocessedXboxEntries(
                    userId,
                    includeMarked,
                    sourceUserId,
                ),
        });
        providerRegistry.registerSyncHandlers(EConnectionType.EPIC_GAMES, {
            fetchLibraryGames: (userId, includeMarked, sourceUserId) =>
                this.findUnprocessedEpicEntries(
                    userId,
                    includeMarked,
                    sourceUserId,
                ),
        });
        providerRegistry.registerSyncHandlers(EConnectionType.GOG, {
            fetchLibraryGames: (userId, includeMarked, sourceUserId) =>
                this.findUnprocessedGogEntries(
                    userId,
                    includeMarked,
                    sourceUserId,
                ),
        });
        providerRegistry.registerSyncHandlers(EConnectionType.NINTENDO, {
            fetchLibraryGames: (userId, includeMarked, sourceUserId) =>
                this.findUnprocessedNintendoEntries(
                    userId,
                    includeMarked,
                    sourceUserId,
                ),
        });
        providerRegistry.registerSyncHandlers(EConnectionType.AMAZON_GAMES, {
            fetchLibraryGames: (userId, includeMarked, sourceUserId) =>
                this.findUnprocessedAmazonEntries(
                    userId,
                    includeMarked,
                    sourceUserId,
                ),
        });
        providerRegistry.registerSyncHandlers(
            EConnectionType.RETROACHIEVEMENTS,
            {
                fetchLibraryGames: (userId, includeMarked, sourceUserId) =>
                    this.findUnprocessedRetroAchievementsEntries(
                        userId,
                        includeMarked,
                        sourceUserId,
                    ),
            },
        );
    }

    public async getProcessedEntries(userId: string): Promise<ImporterEntry[]> {
        const [processedEntries, ignoredEntries] = await Promise.all([
            this.processedEntryRepository.findBy({
                libraryUserId: userId,
            }),
            this.ignoredEntryRepository.findBy({
                libraryUserId: userId,
            }),
        ]);

        return processedEntries.concat(ignoredEntries);
    }

    private registerUnmapped(
        userId: string,
        category: EGameExternalGameCategory,
        names: Map<string, string | undefined>,
        platforms?: Map<string, readonly string[] | undefined>,
    ) {
        return (uids: string[]) =>
            this.externalGameService.registerUnmappedGames(
                category,
                uids.map((sourceUid) => {
                    const entryPlatforms = platforms?.get(sourceUid);
                    return {
                        sourceUid,
                        name: names.get(sourceUid),
                        ...(entryPlatforms
                            ? { platforms: entryPlatforms }
                            : {}),
                    };
                }),
                userId,
            );
    }

    /**
     * Shared matching path: drops processed/ignored entries, looks up mappings by category
     * and attaches the provider's preferred platform. Providers only supply their source IDs.
     * `onUnmapped` receives the source IDs that have no mapping at all.
     */
    private async matchUnprocessed(
        userId: string,
        includeMarked: boolean,
        sourceIds: string[],
        category: EGameExternalGameCategory,
        platformFor: (externalGame: GameExternalGame) => number,
        onUnmapped?: (uids: string[]) => Promise<void>,
        metaFor?: (externalGame: GameExternalGame) => ImporterPlayMeta,
    ): Promise<ImporterResponseItemDto[]> {
        const processedEntries = includeMarked
            ? []
            : await this.getProcessedEntries(userId);

        const processedIds = new Set(
            processedEntries.map((entry) => entry.gameExternalGameId),
        );

        const uniqueIds = [...new Set(sourceIds)];
        const externalGames =
            await this.externalGameService.getExternalGamesForSourceIds(
                uniqueIds,
                category,
                includeMarked,
            );

        if (onUnmapped) {
            const mapped = new Set(externalGames.map((game) => game.uid));
            const unmapped = uniqueIds.filter((id) => !mapped.has(id));
            if (unmapped.length) await onUnmapped(unmapped);
        }

        return externalGames
            .filter((externalGame) => !processedIds.has(externalGame.id))
            .map(
                (item): ImporterResponseItemDto => ({
                    ...item,
                    preferredPlatformId: platformFor(item),
                    ...metaFor?.(item),
                }),
            );
    }

    private dedupeCandidates(entries: ImporterResponseItemDto[]) {
        const byGameId = new Map<number, ImporterResponseItemDto>();
        for (const entry of entries) {
            const existing = byGameId.get(entry.gameId);
            if (existing) mergePlayMeta(existing, entry);
            else byGameId.set(entry.gameId, { ...entry });
        }
        return [...byGameId.values()];
    }

    private libraryPrivateError() {
        return new BadRequestException({
            statusCode: HttpStatus.BAD_REQUEST,
            errorCode: EImporterErrorCode.LIBRARY_PRIVATE,
            message:
                "Your library is private. Set your profile and game details to public to import your games.",
        });
    }

    private async findUnprocessedSteamEntries(
        userId: string,
        includeMarked = false,
        sourceUserId?: string,
    ) {
        sourceUserId ??= (
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.STEAM,
            )
        ).sourceUserId;

        const games = await this.steamSyncService.getLibraryGames(sourceUserId);

        const metaByApp = new Map<string, ImporterPlayMeta>();
        for (const item of games) {
            const key = `${item.game.id}`;
            const meta = metaByApp.get(key) ?? {};
            mergePlayMeta(meta, {
                playtimeMinutes:
                    Number.isFinite(item.minutes) && item.minutes >= 0
                        ? item.minutes
                        : undefined,
                lastPlayedAt:
                    item.lastPlayedTimestamp && item.lastPlayedTimestamp > 0
                        ? new Date(
                              item.lastPlayedTimestamp * 1000,
                          ).toISOString()
                        : null,
            });
            metaByApp.set(key, meta);
        }

        return this.matchUnprocessed(
            userId,
            includeMarked,
            games.map((item) => `${item.game.id}`),
            EGameExternalGameCategory.Steam,
            /* PC platform ID
             * @see GamePlatform#id
             */
            () => 6,
            this.registerUnmapped(
                userId,
                EGameExternalGameCategory.Steam,
                new Map(
                    games.map((item) => [
                        `${item.game.id}`,
                        steamGameName(item),
                    ]),
                ),
                new Map(games.map((item) => [`${item.game.id}`, ["PC"]])),
            ),
            (externalGame) => metaByApp.get(externalGame.uid) ?? {},
        );
    }

    private async findUnprocessedPsnEntries(
        userId: string,
        includeMarked = false,
        sourceUserId?: string,
    ) {
        sourceUserId ??= (
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.PSN,
            )
        ).sourceUserId;

        const games = await this.psnSyncService.getAllGames(sourceUserId);

        if (games.length === 0) return [];

        const platformsMap =
            await this.gameRepositoryService.getGamePlatformsMap(
                "abbreviation",
            );

        const gamesByConcept = new Map(
            [...Map.groupBy(games, (game) => String(game.concept.id))].map(
                ([id, games]) => [id, games[0]],
            ),
        );
        const metaByConcept = new Map<string, ImporterPlayMeta>();
        for (const item of games) {
            const key = `${item.concept.id}`;
            const meta = metaByConcept.get(key) ?? {};
            const minutes = item.playDuration
                ? dayjs.duration(item.playDuration).asMinutes()
                : undefined;
            mergePlayMeta(meta, {
                playtimeMinutes:
                    minutes != null && Number.isFinite(minutes) && minutes >= 0
                        ? Math.round(minutes)
                        : undefined,
                lastPlayedAt: Number.isFinite(
                    Date.parse(item.lastPlayedDateTime),
                )
                    ? item.lastPlayedDateTime
                    : null,
            });
            metaByConcept.set(key, meta);
        }
        const platformsByConcept = new Map<string, string[]>();
        for (const item of games) {
            const platform = psnPlatformName(item.category);
            if (!platform) continue;
            const key = `${item.concept.id}`;
            const platforms = platformsByConcept.get(key) ?? [];
            if (!platforms.includes(platform)) platforms.push(platform);
            platformsByConcept.set(key, platforms);
        }
        return this.matchUnprocessed(
            userId,
            includeMarked,
            games.map((item) => `${item.concept.id}`),
            EGameExternalGameCategory.PlaystationStoreUs,
            (item) =>
                platformsMap.get(
                    getPsnPlatformAbbreviation(
                        gamesByConcept.get(item.uid)!.category,
                    ),
                )!.id,
            this.registerUnmapped(
                userId,
                EGameExternalGameCategory.PlaystationStoreUs,
                new Map(
                    [...gamesByConcept].map(([id, game]) => [id, game.name]),
                ),
                platformsByConcept,
            ),
            (externalGame) => metaByConcept.get(externalGame.uid) ?? {},
        );
    }

    public async findUnprocessedXboxEntries(
        userId: string,
        includeMarked = false,
        sourceUserId?: string,
    ) {
        sourceUserId ??= (
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.XBOX,
            )
        ).sourceUserId;

        const allGames = await this.xboxSyncService.getAllGames(
            userId,
            sourceUserId,
        );

        const platformsMap =
            await this.gameRepositoryService.getGamePlatformsMap(
                "abbreviation",
            );

        const gamesByProduct = new Map(
            [...Map.groupBy(allGames, (game) => game.productId)].map(
                ([id, games]) => [id, games[0]],
            ),
        );
        const metaByProduct = new Map<string, ImporterPlayMeta>();
        for (const game of allGames) {
            const meta = metaByProduct.get(game.productId) ?? {
                playtimeMinutes: null,
            };
            mergePlayMeta(meta, {
                lastPlayedAt: game.titleHistory?.lastTimePlayed ?? null,
            });
            metaByProduct.set(game.productId, meta);
        }
        return this.matchUnprocessed(
            userId,
            includeMarked,
            allGames.map((game) => game.productId),
            EGameExternalGameCategory.Microsoft,
            (externalGame) =>
                platformsMap.get(
                    getPreferredXboxPlatformAbbreviation(
                        gamesByProduct.get(externalGame.uid)!.devices.flat(1),
                    ),
                )!.id,
            this.registerUnmapped(
                userId,
                EGameExternalGameCategory.Microsoft,
                new Map(
                    [...gamesByProduct].map(([id, game]) => [id, game.name]),
                ),
                new Map(
                    [...gamesByProduct].map(([id, game]) => [
                        id,
                        game.devices.flat(1),
                    ]),
                ),
            ),
            (externalGame) => metaByProduct.get(externalGame.uid) ?? {},
        );
    }

    private async findUnprocessedEpicEntries(
        userId: string,
        includeMarked = false,
        sourceUserId?: string,
    ) {
        sourceUserId ??= (
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.EPIC_GAMES,
            )
        ).sourceUserId;

        const items = await this.epicSyncService.getLibraryItems(
            userId,
            sourceUserId,
        );

        return this.matchUnprocessed(
            userId,
            includeMarked,
            items.map((item) => item.namespace),
            EGameExternalGameCategory.EpicGamesNamespace,
            // PC platform ID, @see GamePlatform#id
            () => 6,
            (namespaces) =>
                registerUnmappedEpicNamespaces(
                    this.externalGameService,
                    this.epicSyncService,
                    userId,
                    sourceUserId,
                    items,
                    namespaces,
                ),
        );
    }

    private async findUnprocessedGogEntries(
        userId: string,
        includeMarked = false,
        sourceUserId?: string,
    ) {
        sourceUserId ??= (
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.GOG,
            )
        ).sourceUserId;
        const accountId = sourceUserId;
        const ids = await this.gogSyncService.getLibraryItems(
            userId,
            accountId,
        );
        return this.matchUnprocessed(
            userId,
            includeMarked,
            ids,
            EGameExternalGameCategory.Gog,
            () => 6,
            (unmapped) =>
                this.gogSyncService.registerUnmappedGames(
                    this.externalGameService,
                    userId,
                    accountId,
                    unmapped,
                ),
        );
    }

    private async findUnprocessedNintendoEntries(
        userId: string,
        includeMarked = false,
        sourceUserId?: string,
    ) {
        sourceUserId ??= (
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.NINTENDO,
            )
        ).sourceUserId;

        const entries = await this.nintendoSyncService.getPlayHistory(
            userId,
            sourceUserId,
        );
        const byTitle = Map.groupBy(entries, (entry) => entry.titleId);
        const metaByTitle = new Map<string, ImporterPlayMeta>();
        for (const entry of entries) {
            const meta = metaByTitle.get(entry.titleId) ?? {};
            mergePlayMeta(meta, {
                playtimeMinutes:
                    Number.isFinite(entry.minutes) && entry.minutes >= 0
                        ? entry.minutes
                        : undefined,
                lastPlayedAt: entry.lastPlayedAt?.toISOString() ?? null,
            });
            metaByTitle.set(entry.titleId, meta);
        }
        return this.matchUnprocessed(
            userId,
            includeMarked,
            [...byTitle.keys()],
            EGameExternalGameCategory.NintendoTitleId,
            (externalGame) =>
                // A game played on both consoles imports on the one played last.
                NINTENDO_PLATFORM_IDS[
                    byTitle
                        .get(externalGame.uid)!
                        .reduce((latest, entry) =>
                            (entry.lastPlayedAt?.getTime() ?? 0) >
                            (latest.lastPlayedAt?.getTime() ?? 0)
                                ? entry
                                : latest,
                        ).platform
                ],
            this.registerUnmapped(
                userId,
                EGameExternalGameCategory.NintendoTitleId,
                new Map(
                    [...byTitle].map(([id, items]) => [
                        id,
                        items.find((item) => item.titleName)?.titleName,
                    ]),
                ),
                new Map(
                    [...byTitle].map(([id, items]) => [
                        id,
                        [
                            ...new Set(
                                items.map(
                                    (item) =>
                                        NINTENDO_PLATFORM_NAMES[item.platform],
                                ),
                            ),
                        ],
                    ]),
                ),
            ),
            (externalGame) => metaByTitle.get(externalGame.uid) ?? {},
        );
    }

    private async findUnprocessedAmazonEntries(
        userId: string,
        includeMarked = false,
        sourceUserId?: string,
    ) {
        sourceUserId ??= (
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.AMAZON_GAMES,
            )
        ).sourceUserId;
        const entitlements = await this.amazonSyncService.getLibraryItems(
            userId,
            sourceUserId,
        );
        return this.matchUnprocessed(
            userId,
            includeMarked,
            entitlements.map((entitlement) => entitlement.productId),
            EGameExternalGameCategory.AmazonAdg,
            // PC platform ID, @see GamePlatform#id
            () => 6,
            this.registerUnmapped(
                userId,
                EGameExternalGameCategory.AmazonAdg,
                new Map(
                    entitlements.map((entitlement) => [
                        entitlement.productId,
                        entitlement.title,
                    ]),
                ),
                new Map(
                    entitlements.map((entitlement) => [
                        entitlement.productId,
                        ["PC"],
                    ]),
                ),
            ),
        );
    }

    private async findUnprocessedRetroAchievementsEntries(
        userId: string,
        includeMarked = false,
        sourceUserId?: string,
    ) {
        sourceUserId ??= (
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.RETROACHIEVEMENTS,
            )
        ).sourceUserId;
        const entries =
            await this.retroAchievementsSyncService.getLibrary(sourceUserId);
        const byId = new Map(
            entries.map((entry) => [String(entry.gameId), entry]),
        );
        return this.matchUnprocessed(
            userId,
            includeMarked,
            [...byId.keys()],
            EGameExternalGameCategory.RetroAchievements,
            (externalGame) =>
                RETROACHIEVEMENTS_PLATFORM_IDS[
                    byId.get(externalGame.uid)!.consoleId
                ],
            this.registerUnmapped(
                userId,
                EGameExternalGameCategory.RetroAchievements,
                new Map([...byId].map(([id, entry]) => [id, entry.title])),
                new Map(
                    [...byId]
                        .filter(([, entry]) => entry.consoleName)
                        .map(([id, entry]) => [id, [entry.consoleName]]),
                ),
            ),
            (externalGame) => ({
                lastPlayedAt:
                    byId.get(externalGame.uid)?.lastAwardedAt?.toISOString() ??
                    null,
            }),
        );
    }

    public async findUnprocessedCandidates(
        userId: string,
        source: EImporterSource,
        mapProviderErrors = true,
    ): Promise<ImporterResponseItemDto[]> {
        const entries = await this.findProviderCandidates(
            userId,
            source,
            false,
            undefined,
            mapProviderErrors,
        );
        return this.dedupeCandidates(entries);
    }

    public async findProviderCandidates(
        userId: string,
        source: EImporterSource,
        includeMarked = false,
        sourceUserId?: string,
        mapProviderErrors = true,
    ): Promise<ImporterResponseItemDto[]> {
        const provider = this.providerRegistry.get(source);
        const handler = provider.syncHandlers?.fetchLibraryGames;
        if (!provider.isImporterViable || !handler) {
            throw new HttpException(
                "Importer source not available",
                HttpStatus.BAD_REQUEST,
            );
        }
        try {
            return includeMarked || sourceUserId !== undefined
                ? await handler(userId, includeMarked, sourceUserId)
                : await handler(userId);
        } catch (error) {
            if (!mapProviderErrors || !(error instanceof ProviderSyncError))
                throw error;
            throw this.providerSyncException(source, error);
        }
    }

    private providerSyncException(
        source: EImporterSource,
        error: ProviderSyncError,
    ): HttpException {
        switch (error.outcome) {
            case "unavailable":
                if (error instanceof LibraryPrivateSyncError)
                    return this.libraryPrivateError();
                return new HttpException(
                    {
                        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
                        errorCode: EImporterErrorCode.PROVIDER_UNAVAILABLE,
                        message:
                            source === EImporterSource.RETROACHIEVEMENTS
                                ? "RetroAchievements is unavailable."
                                : "The provider is unavailable. Try again later.",
                    },
                    HttpStatus.SERVICE_UNAVAILABLE,
                );
            case "reauth_required":
                return new HttpException(
                    {
                        statusCode: HttpStatus.CONFLICT,
                        errorCode: EImporterErrorCode.REAUTH_REQUIRED,
                        message:
                            "Your connection needs to be reconnected before importing.",
                    },
                    HttpStatus.CONFLICT,
                );
            case "throttled":
                return new HttpException(
                    {
                        statusCode: HttpStatus.TOO_MANY_REQUESTS,
                        errorCode: EImporterErrorCode.PROVIDER_THROTTLED,
                        message:
                            "The provider is limiting requests. Try again later.",
                        ...(error.retryAfterMs !== undefined
                            ? { retryAfterMs: error.retryAfterMs }
                            : {}),
                    },
                    HttpStatus.TOO_MANY_REQUESTS,
                );
            default:
                return new HttpException(
                    {
                        statusCode: HttpStatus.BAD_GATEWAY,
                        errorCode: EImporterErrorCode.PROVIDER_SYNC_FAILED,
                        message: "The provider sync failed. Try again later.",
                    },
                    HttpStatus.BAD_GATEWAY,
                );
        }
    }

    public async findProviderSnapshot(userId: string, source: EImporterSource) {
        const provider = this.providerRegistry.get(source);
        if (
            !provider.isImporterViable ||
            !provider.syncHandlers?.fetchLibraryGames
        )
            throw new HttpException(
                "Importer source not available",
                HttpStatus.BAD_REQUEST,
            );
        const connection =
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                importerToConnectionSource(source),
            );
        const candidates = await this.findCachedProviderCandidates(
            userId,
            source,
            connection.sourceUserId,
        );
        return { connection, candidates };
    }

    /**
     * Single-flight, short-lived cache of the full matched library (`includeMarked`), keyed by
     * the connected account. Processed/ignored/library state is always read fresh by callers,
     * so only provider data and store mappings can be up to {@link CANDIDATE_CACHE_TTL_MS} old.
     * Callers must treat the returned items as read-only.
     */
    private findCachedProviderCandidates(
        userId: string,
        source: EImporterSource,
        sourceUserId: string,
    ): Promise<ImporterResponseItemDto[]> {
        const key = `${userId}:${source}:${sourceUserId}`;
        const now = Date.now();
        const hit = this.candidateCache.get(key);
        if (hit && hit.expiresAt > now) return hit.promise;
        if (hit) this.dropCachedCandidates(key);

        const entry: CandidateCacheEntry = {
            expiresAt: now + CANDIDATE_CACHE_TTL_MS,
            promise: this.findProviderCandidates(
                userId,
                source,
                true,
                sourceUserId,
            ),
            size: 0,
        };
        this.candidateCache.set(key, entry);
        entry.promise.then(
            (candidates) => {
                if (this.candidateCache.get(key) !== entry) return;
                entry.size = candidates.length;
                this.candidateCacheItems += entry.size;
                // Map iteration is insertion order, so the first keys are the oldest.
                for (const oldest of this.candidateCache.keys()) {
                    if (
                        this.candidateCacheItems <= CANDIDATE_CACHE_MAX_ITEMS ||
                        oldest === key
                    )
                        break;
                    this.dropCachedCandidates(oldest);
                }
            },
            () => {
                // Errors (private library, provider outage) are never cached.
                if (this.candidateCache.get(key) === entry)
                    this.dropCachedCandidates(key);
            },
        );
        return entry.promise;
    }

    private dropCachedCandidates(key: string) {
        const entry = this.candidateCache.get(key);
        if (!entry) return;
        this.candidateCacheItems -= entry.size;
        this.candidateCache.delete(key);
    }

    public validateCandidateIds(
        candidates: ImporterResponseItemDto[],
        ids: number[],
    ) {
        const byId = new Map(
            candidates.map((candidate) => [String(candidate.id), candidate]),
        );
        return [...new Set(ids)].map((id) => {
            const candidate = byId.get(String(id));
            if (!candidate)
                throw new HttpException(
                    "Invalid importer candidate",
                    HttpStatus.BAD_REQUEST,
                );
            return candidate;
        });
    }

    public async findUnprocessedEntries(
        userId: string,
        source: EImporterSource,
        dto: ImporterUnprocessedRequestDto,
        afterGameId?: number,
    ): Promise<TPaginationData<ImporterResponseItemDto>> {
        const candidates = await this.findUnprocessedCandidates(userId, source);
        let uniqueEntries =
            afterGameId == null
                ? candidates
                : candidates
                      .filter((entry) => entry.gameId > afterGameId)
                      .sort((a, b) => a.gameId - b.gameId);

        const libraryEntries = uniqueEntries.length
            ? await this.collectionEntryRepository.find({
                  select: { gameId: true },
                  where: {
                      libraryUserId: userId,
                      gameId: In(uniqueEntries.map((entry) => entry.gameId)),
                  },
              })
            : [];
        const libraryGameIds = new Set(
            libraryEntries.map((entry) => entry.gameId),
        );
        if (dto.excludeInLibrary) {
            uniqueEntries = uniqueEntries.filter(
                (entry) => !libraryGameIds.has(entry.gameId),
            );
        }
        const { offset, limit, search } = dto;
        const offsetToUse = offset || 0;
        const limitToUse = limit || 20;

        if (search) {
            uniqueEntries = await this.importerSearchService.search(
                uniqueEntries,
                search,
            );
        }

        if (dto.orderBy) sortImporterEntries(uniqueEntries, dto.orderBy);

        const slicedEntries = uniqueEntries.slice(
            offsetToUse,
            offsetToUse + limitToUse,
        );

        const games = slicedEntries.length
            ? await this.gameRepository.find({
                  where: { id: In(slicedEntries.map((entry) => entry.gameId)) },
                  relations: { cover: true },
              })
            : [];
        const gamesById = new Map(games.map((game) => [game.id, game]));
        return [
            slicedEntries.map((entry) => ({
                ...entry,
                game: gamesById.get(entry.gameId)!,
                isInLibrary: libraryGameIds.has(entry.gameId),
            })),
            uniqueEntries.length,
        ];
    }

    public async findEntriesWithSummary(
        userId: string,
        source: EImporterSource,
        dto: ImporterUnprocessedRequestDto,
    ): Promise<ImporterPaginatedResponseDto> {
        const [
            { candidates },
            processedEntries,
            ignoredEntries,
            libraryEntries,
        ] = await Promise.all([
            this.findProviderSnapshot(userId, source),
            this.processedEntryRepository.findBy({
                libraryUserId: userId,
            }),
            this.ignoredEntryRepository.findBy({
                libraryUserId: userId,
            }),
            this.collectionEntryRepository.find({
                select: { gameId: true },
                where: { libraryUserId: userId },
            }),
        ]);
        const libraryGameIds = new Set(
            libraryEntries.map((entry) => entry.gameId),
        );
        const processedIds = new Set(
            processedEntries.map((entry) => entry.gameExternalGameId),
        );
        const ignoredIds = new Set(
            ignoredEntries.map((entry) => entry.gameExternalGameId),
        );
        const ignoredGameIds = new Set<number>();
        if (ignoredIds.size) {
            for (const entry of candidates) {
                if (ignoredIds.has(entry.id)) ignoredGameIds.add(entry.gameId);
            }
        }
        let uniqueEntries = this.dedupeCandidates(
            ignoredGameIds.size
                ? candidates.filter(
                      (entry) => !ignoredGameIds.has(entry.gameId),
                  )
                : candidates,
        ).filter(
            (entry) =>
                !processedIds.has(entry.id) || libraryGameIds.has(entry.gameId),
        );
        let inLibraryCount = 0;
        let hasPlaytime = false;
        for (const entry of uniqueEntries) {
            if (libraryGameIds.has(entry.gameId)) inLibraryCount++;
            if (!hasPlaytime && entry.playtimeMinutes != null)
                hasPlaytime = true;
        }
        const summary = {
            totalFound: uniqueEntries.length,
            inLibraryCount,
            availableCount: uniqueEntries.length - inLibraryCount,
            hasPlaytime,
        };
        if (dto.excludeInLibrary) {
            uniqueEntries = uniqueEntries.filter(
                (entry) => !libraryGameIds.has(entry.gameId),
            );
        }
        const { offset, limit, search } = dto;
        const offsetToUse = offset || 0;
        const limitToUse = limit || 20;

        if (search) {
            uniqueEntries = await this.importerSearchService.search(
                uniqueEntries,
                search,
            );
        }

        sortImporterEntries(
            uniqueEntries,
            dto.orderBy ??
                (summary.hasPlaytime
                    ? EImporterOrderBy.PLAYTIME
                    : EImporterOrderBy.NAME),
        );

        const slicedEntries = uniqueEntries.slice(
            offsetToUse,
            offsetToUse + limitToUse,
        );

        const games = slicedEntries.length
            ? await this.gameRepository.find({
                  select: {
                      id: true,
                      name: true,
                      slug: true,
                      cover: {
                          id: true,
                          url: true,
                          imageId: true,
                          width: true,
                          height: true,
                      },
                  },
                  where: { id: In(slicedEntries.map((entry) => entry.gameId)) },
                  relations: { cover: true },
              })
            : [];
        const gamesById = new Map(games.map((game) => [game.id, game]));
        const items = slicedEntries.map((entry) => ({
            ...entry,
            game: gamesById.get(entry.gameId)!,
            isInLibrary: libraryGameIds.has(entry.gameId),
        }));
        const response = buildPaginationResponse(
            [items, uniqueEntries.length],
            {
                offset: offsetToUse,
                limit: limitToUse,
            },
        );
        // Empty importers report zero pages, so clients can tell "all imported" from an empty page.
        if (uniqueEntries.length === 0) response.pagination.totalPages = 0;
        return { ...response, summary };
    }

    public async isProcessedOrIgnored(userId: string, externalGameId: number) {
        const where = {
            libraryUserId: userId,
            gameExternalGameId: externalGameId,
        };
        return (
            (await this.processedEntryRepository.existsBy(where)) ||
            (await this.ignoredEntryRepository.existsBy(where))
        );
    }

    public async lockLibrary(userId: string) {
        const library = await this.processedEntryRepository.manager
            .getRepository(Library)
            .findOne({
                where: { userId },
                lock: { mode: "pessimistic_write" },
            });
        if (!library)
            throw new HttpException("Library not found", HttpStatus.NOT_FOUND);
    }

    public async changeStatusBatch(
        userId: string,
        dto: ImporterBatchStatusRequestDto,
    ) {
        let snapshot: Awaited<
            ReturnType<ImporterService["findProviderSnapshot"]>
        >;
        let candidates: ImporterResponseItemDto[];
        if (dto.applyToAll) {
            const [resolvedSnapshot, marked, libraryEntries] =
                await Promise.all([
                    this.findProviderSnapshot(userId, dto.source),
                    this.getProcessedEntries(userId),
                    this.collectionEntryRepository.find({
                        select: { gameId: true },
                        where: { libraryUserId: userId },
                    }),
                ]);
            snapshot = resolvedSnapshot;
            const markedIds = new Set(
                marked.map((entry) => String(entry.gameExternalGameId)),
            );
            const excludeIds = new Set(dto.excludeExternalGameIds ?? []);
            const excludedGameIds = new Set(
                snapshot.candidates
                    .filter((candidate) => excludeIds.has(candidate.id))
                    .map((candidate) => candidate.gameId),
            );
            const libraryGameIds = new Set(
                libraryEntries.map((entry) => entry.gameId),
            );
            candidates = snapshot.candidates.filter(
                (candidate) =>
                    !markedIds.has(String(candidate.id)) &&
                    !excludedGameIds.has(candidate.gameId) &&
                    !libraryGameIds.has(candidate.gameId),
            );
        } else {
            snapshot = await this.findProviderSnapshot(userId, dto.source);
            candidates = this.validateCandidateIds(
                snapshot.candidates,
                dto.externalGameIds!,
            );
        }
        return this.commitStatusBatch(
            userId,
            snapshot.connection,
            candidates,
            dto.status,
        );
    }

    @Transactional()
    private async commitStatusBatch(
        userId: string,
        snapshot: { id: number; sourceUserId: string; type: EConnectionType },
        candidates: ImporterResponseItemDto[],
        status: "processed" | "ignored",
    ) {
        const connection = await this.processedEntryRepository.manager
            .getRepository(UserConnection)
            .findOne({
                where: {
                    id: snapshot.id,
                    profileUserId: userId,
                    type: snapshot.type,
                },
                lock: { mode: "pessimistic_write" },
            });
        if (
            !connection ||
            connection.sourceUserId !== snapshot.sourceUserId ||
            connection.authStatus === EConnectionAuthStatus.REAUTH_REQUIRED
        )
            throw new HttpException(
                "Connection changed during import",
                HttpStatus.CONFLICT,
            );
        await this.lockLibrary(userId);
        const ids = candidates.map((candidate) => candidate.id);
        if (!ids.length) return;
        const target =
            status === "ignored"
                ? this.ignoredEntryRepository
                : this.processedEntryRepository;
        const opposite =
            status === "ignored"
                ? this.processedEntryRepository
                : this.ignoredEntryRepository;
        const idSet = new Set(ids.map(String));
        const [existing, conflicting] = await Promise.all([
            target.find({
                select: { gameExternalGameId: true },
                where: { libraryUserId: userId },
            }),
            opposite.find({
                select: { gameExternalGameId: true },
                where: { libraryUserId: userId },
            }),
        ]);
        if (
            conflicting.some((entry) =>
                idSet.has(String(entry.gameExternalGameId)),
            )
        )
            throw new HttpException(
                "Candidate has opposite status",
                HttpStatus.CONFLICT,
            );
        const existingIds = new Set(
            existing.map((entry) => String(entry.gameExternalGameId)),
        );
        const rows = ids
            .filter((id) => !existingIds.has(String(id)))
            .map((id) => ({ libraryUserId: userId, gameExternalGameId: id }));
        // Raw multi-row insert: Repository.insert re-SELECTs generated columns and builds
        // parameters per row, which dominated applyToAll on large libraries. Rows were filtered
        // above under the library lock; timestamps come from column defaults.
        const table = target.metadata.tableName;
        for (let offset = 0; offset < rows.length; offset += 5000)
            await target.query(
                `INSERT INTO \`${table}\` (\`libraryUserId\`, \`gameExternalGameId\`) VALUES ?`,
                [
                    rows
                        .slice(offset, offset + 5000)
                        .map((row) => [
                            row.libraryUserId,
                            row.gameExternalGameId,
                        ]),
                ],
            );
    }

    @PlayerSyncWrite()
    @Transactional()
    public async markProcessed(userId: string, externalGameId: number) {
        await this.lockLibrary(userId);
        await this.processedEntryRepository.upsert(
            { libraryUserId: userId, gameExternalGameId: externalGameId },
            ["libraryUserId", "gameExternalGameId"],
        );
    }

    @PlayerSyncWrite()
    @Transactional()
    public async changeStatus(
        userId: string,
        dto: ImporterStatusUpdateRequestDto,
    ) {
        await this.lockLibrary(userId);
        const targetRepository =
            dto.status === "ignored"
                ? this.ignoredEntryRepository
                : this.processedEntryRepository;

        const alreadyExists = await targetRepository.existsBy({
            gameExternalGameId: dto.externalGameId,
            libraryUserId: userId,
        });
        if (alreadyExists) {
            throw new HttpException(
                `Item is already on user's ${dto.status} list`,
                HttpStatus.BAD_REQUEST,
            );
        }

        await targetRepository.save({
            libraryUserId: userId,
            gameExternalGameId: dto.externalGameId,
        });
    }
}
