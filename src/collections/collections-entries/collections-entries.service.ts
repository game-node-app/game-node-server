import { Library } from "../../libraries/entities/library.entity";
import {
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    Optional,
} from "@nestjs/common";
import { CollectionEntry } from "./entities/collection-entry.entity";
import { InjectRepository } from "@nestjs/typeorm";
import { Between, EntityManager, In, IsNull, Not, Repository } from "typeorm";
import { CreateUpdateCollectionEntryDto } from "./dto/create-update-collection-entry.dto";
import { ActivitiesQueueService } from "../../activities/activities-queue/activities-queue.service";
import { FindCollectionEntriesDto } from "./dto/find-collection-entries.dto";
import { buildBaseFindOptions } from "../../utils/buildBaseFindOptions";
import { ActivityType } from "../../activities/activities-queue/activities-queue.constants";
import { AchievementsQueueService } from "../../achievements/achievements-queue/achievements-queue.service";
import { getIconNamesForPlatformAbbreviations } from "../../game/game-repository/game-repository.utils";
import { LevelService } from "../../level/level.service";
import { LevelIncreaseActivities } from "../../level/level.constants";
import { CollectionsService } from "../collections.service";
import { FindCollectionEntriesForCollectionIdDto } from "./dto/find-collection-entries-for-collection-id.dto";
import { CollectionEntryToCollection } from "./entities/collection-entry-to-collection.entity";
import { CollectionEntryStatusHistory } from "./entities/collection-entry-status-history.entity";
import { CollectionEntryStatus } from "./collections-entries.constants";
import { match } from "ts-pattern";
import { runOnTransactionCommit, Transactional } from "typeorm-transactional";
import { GameRepositoryService } from "../../game/game-repository/game-repository.service";
import { FindRelatedCollectionEntriesResponseDto } from "./dto/find-related-collection-entries.dto";
import { toMap } from "../../utils/toMap";
import { DEFAULT_ORDERING_GAP } from "../../utils/ordering";
import { NotificationsLifecycleService } from "../../notifications/notifications-lifecycle.service";
import { deactivateStatisticsContent } from "../../statistics/statistics-target.repository";
import { randomUUID } from "node:crypto";
import { ImporterResponseItemDto } from "../../importer/dto/importer-response-item.dto";
import { UserGameCover } from "../../game/game-cover/entities/user-game-cover.entity";
import { LibraryAccessService } from "../../libraries/library-access.service";
import {
    LIBRARY_VISIBILITY_RANK,
    LibraryVisibility,
} from "../../libraries/library-visibility.constants";
import { normalizeGameSearchQuery } from "../../search/search.service";
import { GuildQueueService } from "../../guild/guild-queue/guild-queue.service";
import {
    applyCollectionEntriesSort,
    buildCollectionEntriesQuery,
    resolveListingVisibilityLevels,
} from "./collection-entries-query.builder";
import { CollectionEntryListItemDto } from "./dto/collection-entry-list-item.dto";
import type {
    DeepPartial,
    FindOptionsRelations,
    FindOptionsSelect,
    FindOptionsWhere,
} from "typeorm";
import type { CollectionEntryStatusHistorySource } from "./collections-entries.constants";
import type { LibraryAccess } from "../../libraries/library-visibility.constants";
import type { CollectionEntriesScope } from "./collection-entries-query.builder";
import { countedPlaytimeSql } from "../../playtime/counted-playtime";

const LISTING_SELECT: FindOptionsSelect<CollectionEntry> = {
    id: true,
    gameId: true,
    isFavorite: true,
    status: true,
    visibility: true,
    libraryUserId: true,
    finishedAt: true,
    startedAt: true,
    droppedAt: true,
    plannedAt: true,
    createdAt: true,
    updatedAt: true,
    // The listing's embedded game drops the long text columns (design 2).
    game: {
        id: true,
        name: true,
        slug: true,
        aggregatedRating: true,
        aggregatedRatingCount: true,
        totalRating: true,
        totalRatingCount: true,
        category: true,
        status: true,
        firstReleaseDate: true,
        createdAt: true,
        updatedAt: true,
        igdbUpdatedAt: true,
        statisticsTargetId: true,
        versionParentId: true,
        versionTitle: true,
    },
};

@Injectable()
export class CollectionsEntriesService {
    private readonly relations: FindOptionsRelations<CollectionEntry> = {
        collectionsMap: {
            collection: true,
        },
        game: true,
        ownedPlatforms: true,
    };

    constructor(
        @InjectRepository(CollectionEntry)
        private collectionEntriesRepository: Repository<CollectionEntry>,
        @InjectRepository(CollectionEntryToCollection)
        private collectionEntryToCollectionRepository: Repository<CollectionEntryToCollection>,
        private activitiesQueueService: ActivitiesQueueService,
        private achievementsQueueService: AchievementsQueueService,
        private levelService: LevelService,
        private collectionsService: CollectionsService,
        private gameRepositoryService: GameRepositoryService,
        @InjectRepository(UserGameCover)
        private userGameCoverRepository: Repository<UserGameCover>,
        @Optional()
        @Inject(NotificationsLifecycleService)
        private readonly notificationsLifecycleService:
            | NotificationsLifecycleService
            | undefined,
        private readonly libraryAccessService: LibraryAccessService,
        @Optional()
        private readonly guildQueueService?: GuildQueueService,
    ) {}

    async findOneById(id: string) {
        return await this.collectionEntriesRepository.findOne({
            where: {
                id,
            },
            relations: this.relations,
        });
    }

    async findOneByIdForViewer(viewerId: string | undefined, id: string) {
        const { entry, access } = await this.resolveEntryForViewer(
            viewerId,
            id,
        );
        return this.redactEntriesForViewer(
            [entry],
            viewerId,
            access.canViewLibrary,
        )[0];
    }

    async findRelatedEntries(
        collectionEntryId: string,
    ): Promise<FindRelatedCollectionEntriesResponseDto> {
        return this.findRelatedEntriesOf(
            await this.findOneByIdOrFail(collectionEntryId),
        );
    }

    async findRelatedEntriesForViewer(
        viewerId: string | undefined,
        collectionEntryId: string,
    ): Promise<FindRelatedCollectionEntriesResponseDto> {
        const { entry, access } = await this.resolveEntryForViewer(
            viewerId,
            collectionEntryId,
        );
        return this.findRelatedEntriesOf(entry, access.visibleEntryLevels);
    }

    private async findRelatedEntriesOf(
        entry: CollectionEntry,
        visibleLevels?: LibraryVisibility[],
    ): Promise<FindRelatedCollectionEntriesResponseDto> {
        const { dlcs, expansions } =
            await this.gameRepositoryService.findOneByIdOrFail(entry.gameId, {
                relations: {
                    dlcs: true,
                    expansions: true,
                },
            });

        const gameIds = [...dlcs, ...expansions].map((game) => game.id);

        if (gameIds.length === 0) {
            throw new HttpException(
                "No related games found.",
                HttpStatus.NOT_FOUND,
            );
        }

        const entriesInGameIds = await this.collectionEntriesRepository
            .createQueryBuilder("ce")
            .where("ce.libraryUserId = :libraryUserId", {
                libraryUserId: entry.libraryUserId,
            })
            .andWhere("ce.gameId IN (:...gameIds)", {
                gameIds,
            })
            .getMany();

        if (entriesInGameIds.length === 0) {
            throw new HttpException(
                "No related games found.",
                HttpStatus.NOT_FOUND,
            );
        }

        const visibleEntries = visibleLevels
            ? entriesInGameIds.filter((related) =>
                  visibleLevels.includes(related.visibility),
              )
            : entriesInGameIds;
        const mappedByGameId = toMap(visibleEntries, "gameId");

        return {
            dlcs: dlcs
                .map((game) => mappedByGameId.get(game.id))
                .filter((entry) => entry != undefined),
            expansions: expansions
                .map((game) => mappedByGameId.get(game.id))
                .filter((entry) => entry != undefined),
        };
    }

    async findOneByIdOrFail(id: string) {
        const entry = await this.findOneById(id);
        if (!entry) {
            throw new HttpException("No entry found.", HttpStatus.NOT_FOUND);
        }
        return entry;
    }

    /**
     * Single-entry read for a possibly different viewer: the same 404 as a missing entry when the
     * viewer may not see it.
     */
    private async resolveEntryForViewer(
        viewerId: string | undefined,
        id: string,
    ): Promise<{ entry: CollectionEntry; access: LibraryAccess }> {
        const entry = await this.findOneByIdOrFail(id);
        const access = await this.libraryAccessService.resolve(
            viewerId,
            entry.libraryUserId,
        );
        if (!access.visibleEntryLevels.includes(entry.visibility)) {
            throw new HttpException("No entry found.", HttpStatus.NOT_FOUND);
        }
        return { entry, access };
    }

    /**
     * This is mainly used to check if a given entry exists in a given user's library.
     * @param userId
     * @param gameId
     */
    async findOneByUserIdAndGameId(userId: string, gameId: number) {
        return await this.collectionEntriesRepository.findOne({
            where: {
                libraryUserId: userId,
                game: {
                    id: gameId,
                },
            },
            relations: this.relations,
        });
    }

    async findOneByUserIdAndGameIdOrFail(userId: string, gameId: number) {
        const entry = await this.findOneByUserIdAndGameId(userId, gameId);
        if (!entry) {
            throw new HttpException(
                "Collection entry not found.",
                HttpStatus.NOT_FOUND,
            );
        }
        return entry;
    }

    /**
     * The caller's own entries for the given games, in whatever order the database returns them.
     */
    async findOwnByGameIds(
        userId: string,
        gameIds: number[],
    ): Promise<CollectionEntry[]> {
        return this.collectionEntriesRepository.find({
            where: {
                libraryUserId: userId,
                gameId: In([...new Set(gameIds)]),
            },
            relations: this.relations,
        });
    }

    /**
     * The owner's entries for the given games that the viewer may see, with one grouped
     * playtime read; unlike the paginated listings, this never counts or orders.
     */
    async findByUserIdAndGameIdsForViewer(
        viewerId: string | undefined,
        userId: string,
        gameIds: number[],
    ): Promise<CollectionEntryListItemDto[]> {
        if (gameIds.length === 0) return [];

        const access = await this.libraryAccessService.resolve(
            viewerId,
            userId,
        );
        if (!access.canViewLibrary) return [];

        const entries = await this.collectionEntriesRepository.find({
            select: LISTING_SELECT,
            where: {
                libraryUserId: userId,
                gameId: In([...new Set(gameIds)]),
                visibility: In(access.visibleEntryLevels),
            },
            relations: this.relations,
        });

        return this.redactEntriesForViewer(
            await this.attachListingMetadata(userId, entries),
            viewerId,
            access.canViewLibrary,
        );
    }

    async findOneByUserIdAndGameIdForViewer(
        viewerId: string | undefined,
        userId: string,
        gameId: number,
    ) {
        const entry = await this.findOneByUserIdAndGameId(userId, gameId);
        const access =
            entry &&
            (await this.libraryAccessService.resolve(viewerId, userId));
        if (
            !entry ||
            !access ||
            !access.visibleEntryLevels.includes(entry.visibility)
        ) {
            throw new HttpException(
                "Collection entry not found.",
                HttpStatus.NOT_FOUND,
            );
        }
        return this.redactEntriesForViewer(
            [entry],
            viewerId,
            access.canViewLibrary,
        )[0];
    }

    /**
     * Drops the collections a viewer may not see from entries returned to a non-owner.
     * Returns nothing when the viewer may not see the library at all.
     */
    redactEntriesForViewer<T extends CollectionEntry>(
        entries: T[],
        viewerId: string | undefined,
        canViewLibrary: boolean,
    ): T[] {
        if (!canViewLibrary) return [];
        return entries.map((entry) => {
            if (entry.libraryUserId === viewerId || !entry.collectionsMap) {
                return entry;
            }
            entry.collectionsMap = entry.collectionsMap.filter(
                (map) => map.collection?.isPublic,
            );
            return entry;
        });
    }

    async findAllByIdIn(
        collectionEntryIds: string[],
        dto?: FindCollectionEntriesDto,
    ) {
        const findOptions = buildBaseFindOptions<CollectionEntry>({
            ...dto,
            orderBy: undefined,
        });

        return await this.collectionEntriesRepository.find({
            ...findOptions,
            where: {
                id: In(collectionEntryIds),
            },
            order: {
                createdAt: dto?.orderBy?.addedDate,
                game: {
                    firstReleaseDate: dto?.orderBy?.releaseDate,
                },
            },
            relations: this.relations,
        });
    }

    async findAllBy(by: FindOptionsWhere<CollectionEntry>) {
        return this.collectionEntriesRepository.findBy(by);
    }

    /**
     * Strictly after `sinceDate`, for entries updated in the window: an entry
     * started and finished in the same window counts in both.
     */
    async countStartedAndFinishedAfter(
        userId: string,
        sinceDate: Date,
    ): Promise<{ started: number; finished: number }> {
        const row = await this.collectionEntriesRepository
            .createQueryBuilder("ce")
            .select(
                "COUNT(CASE WHEN ce.startedAt > :sinceDate THEN 1 END)",
                "started",
            )
            .addSelect(
                "COUNT(CASE WHEN ce.finishedAt > :sinceDate THEN 1 END)",
                "finished",
            )
            .where("ce.libraryUserId = :userId", { userId })
            .andWhere("ce.updatedAt >= :sinceDate", { sinceDate })
            .getRawOne<{
                started: number | string;
                finished: number | string;
            }>();

        return {
            started: Number(row?.started ?? 0),
            finished: Number(row?.finished ?? 0),
        };
    }

    /** A non-blank search that normalization empties matches nothing, before any query runs. */
    private isUnmatchableSearch(search?: string) {
        return (
            !!search &&
            search.trim() !== "" &&
            normalizeGameSearchQuery(search) === ""
        );
    }

    /**
     * Two-phase listing (design 2): an id page ordered by the requested key, then hydration of
     * that page with the usual relations, the owner's review rating and synced playtime.
     */
    private async findEntryPage(
        scope: CollectionEntriesScope,
        access: LibraryAccess,
        viewerId: string | undefined,
        dto: FindCollectionEntriesDto,
    ): Promise<[CollectionEntryListItemDto[], number]> {
        const params = { scope, access, viewerId, dto };
        const query = buildCollectionEntriesQuery(
            this.collectionEntriesRepository.manager,
            params,
        );
        applyCollectionEntriesSort(query, params);
        const idPage = await query
            .select("ce.id", "id")
            .addSelect("COUNT(*) OVER ()", "total")
            .limit(dto.limit || 20)
            .offset(dto.offset ?? 0)
            .getRawMany<{ id: string; total: number | string }>();
        if (idPage.length === 0) {
            // Only an empty page (offset past the end) needs the separate count.
            return [
                [],
                await buildCollectionEntriesQuery(
                    this.collectionEntriesRepository.manager,
                    params,
                ).getCount(),
            ];
        }
        const total = Number(idPage[0].total);

        const entries = await this.collectionEntriesRepository.find({
            select: LISTING_SELECT,
            where: {
                id: In(idPage.map((row) => row.id)),
                // Same predicate as the id page: an entry hidden mid-request must not hydrate.
                visibility: In(resolveListingVisibilityLevels(access, dto)),
            },
            relations: this.relations,
        });
        const byId = new Map(entries.map((entry) => [entry.id, entry]));
        const page = idPage
            .map((row) => byId.get(row.id))
            .filter((entry): entry is CollectionEntry => entry !== undefined);

        return [
            this.redactEntriesForViewer(
                await this.attachListingMetadata(scope.ownerId, page),
                viewerId,
                access.canViewLibrary,
            ),
            total,
        ];
    }

    /** Attaches the owner's review rating and the game's summed synced playtime to one page. */
    private async attachListingMetadata(
        ownerId: string,
        entries: CollectionEntry[],
    ): Promise<CollectionEntryListItemDto[]> {
        const entryIds = entries.map((entry) => entry.id);
        const gameIds = [...new Set(entries.map((entry) => entry.gameId))];
        if (entryIds.length === 0) return [];

        const manager = this.collectionEntriesRepository.manager;
        const [ratings, playtimes] = await Promise.all([
            manager.query(
                "SELECT `collectionEntryId` AS `id`, `rating` FROM `review` WHERE `collectionEntryId` IN (?)",
                [entryIds],
            ),
            manager.query(
                `SELECT up.gameId, SUM(up.totalPlaytimeSeconds) AS seconds FROM user_playtime up WHERE up.profileUserId = ? AND up.gameId IN (?) AND ${countedPlaytimeSql("up")} GROUP BY up.gameId`,
                [ownerId, gameIds],
            ),
        ]);
        const ratingByEntryId = new Map<string, number>(
            ratings.map((row: { id: string; rating: number }) => [
                row.id,
                Number(row.rating),
            ]),
        );
        const playtimeByGameId = new Map<number, number>(
            playtimes.map((row: { gameId: number; seconds: number }) => [
                Number(row.gameId),
                Number(row.seconds ?? 0),
            ]),
        );

        return entries.map((entry) => {
            const item = entry as CollectionEntryListItemDto;
            item.rating = ratingByEntryId.get(entry.id) ?? null;
            item.playtimeSeconds = playtimeByGameId.get(entry.gameId) ?? 0;
            return item;
        });
    }

    async findAllByCollectionIdWithPermissions(
        userId: string | undefined,
        collectionId: string,
        dto?: FindCollectionEntriesForCollectionIdDto,
    ): Promise<[CollectionEntryListItemDto[], number]> {
        const listingDto = dto ?? {};
        if (this.isUnmatchableSearch(listingDto.search)) return [[], 0];

        const collection =
            await this.collectionsService.findOneById(collectionId);
        if (!collection) {
            return [[], 0];
        }
        const access = await this.libraryAccessService.resolve(
            userId,
            collection.libraryUserId,
        );
        const isOwner = collection.libraryUserId === userId;
        if (!isOwner && (!collection.isPublic || !access.canViewLibrary)) {
            return [[], 0];
        }

        return this.findEntryPage(
            {
                type: "collection",
                ownerId: collection.libraryUserId,
                collectionId,
            },
            access,
            userId,
            listingDto,
        );
    }

    /** Start and finish dates of every entry the viewer can see, for stats that only count them. */
    async findPlayDatesForLibrary(targetUserId: string, access: LibraryAccess) {
        if (!access.canViewLibrary) return [];
        return this.collectionEntriesRepository.find({
            // id keeps entries with no dates (planned games); TypeORM drops rows whose selected columns are all null.
            select: { id: true, startedAt: true, finishedAt: true },
            where: {
                libraryUserId: targetUserId,
                visibility: In(access.visibleEntryLevels),
            },
        });
    }

    /** Game ids in a user's own library without loading relations or counts. */
    async findGameIdsForUser(
        userId: string,
        options?: { finishedOnly?: boolean },
    ): Promise<number[]> {
        const entries = await this.collectionEntriesRepository.find({
            select: { gameId: true },
            where: {
                libraryUserId: userId,
                ...(options?.finishedOnly && { finishedAt: Not(IsNull()) }),
            },
        });
        return entries.map((entry) => entry.gameId);
    }

    /** Same meaning as `findGameIdsForUser(userId).length`, without loading the rows. */
    async countByUserId(userId: string): Promise<number> {
        return this.collectionEntriesRepository.count({
            where: { libraryUserId: userId },
        });
    }

    async findAllByUserIdWithPermissions(
        userId: string | undefined,
        targetUserId: string,
        dto: FindCollectionEntriesDto,
    ): Promise<[CollectionEntryListItemDto[], number]> {
        if (this.isUnmatchableSearch(dto.search)) return [[], 0];

        const access = await this.libraryAccessService.resolve(
            userId,
            targetUserId,
        );
        if (!access.canViewLibrary) return [[], 0];

        return this.findEntryPage(
            { type: "library", ownerId: targetUserId },
            access,
            userId,
            dto,
        );
    }

    /**
     * Find all entries created or played in the period, even if edited later.
     * @param userId
     * @param period
     */
    async findAllByUserIdInPeriod(
        userId: string,
        period: { startDate: Date; endDate: Date },
    ) {
        return this.collectionEntriesRepository.find({
            where: [
                {
                    libraryUserId: userId,
                    createdAt: Between(period.startDate, period.endDate),
                },
                {
                    libraryUserId: userId,
                    startedAt: Between(period.startDate, period.endDate),
                },
                {
                    libraryUserId: userId,
                    finishedAt: Between(period.startDate, period.endDate),
                },
                {
                    libraryUserId: userId,
                    droppedAt: Between(period.startDate, period.endDate),
                },
                {
                    libraryUserId: userId,
                    plannedAt: Between(period.startDate, period.endDate),
                },
            ],
            relations: this.relations,
        });
    }

    async findFavoritesByUserId(
        userId: string | undefined,
        targetUserId: string,
        dto: FindCollectionEntriesDto,
    ): Promise<[CollectionEntryListItemDto[], number]> {
        if (this.isUnmatchableSearch(dto.search)) return [[], 0];

        const access = await this.libraryAccessService.resolve(
            userId,
            targetUserId,
        );
        if (!access.canViewLibrary) return [[], 0];

        return this.findEntryPage(
            { type: "favorites", ownerId: targetUserId },
            access,
            userId,
            dto,
        );
    }

    /**
     * Create or update a user's Collection Entry
     * @param userId
     * @param createEntryDto
     * @param createOnly
     * @param source origin recorded in the status history; imports pass `import`
     */
    @Transactional()
    async createOrUpdate(
        userId: string,
        createEntryDto: CreateUpdateCollectionEntryDto,
        createOnly = false,
        source: "manual" | "import" = "manual",
    ) {
        const {
            collectionIds,
            gameId,
            platformIds,
            finishedAt,
            startedAt,
            status,
            relatedGameIds,
            visibility,
        } = createEntryDto;

        const uniqueCollectionIds = Array.from(new Set(collectionIds));
        const uniquePlatformIds = Array.from(new Set(platformIds));

        if (uniquePlatformIds.length === 0) {
            throw new HttpException(
                "At least one platform id must be informed",
                HttpStatus.BAD_REQUEST,
            );
        }

        const ownedPlatforms = uniquePlatformIds.map((id) => ({
            id: id,
        }));

        // Serialize creation across import/manual callers; user/game has no unique constraint.
        const library = await this.collectionEntriesRepository.manager
            .getRepository(Library)
            .findOne({
                where: { userId },
                lock: { mode: "pessimistic_write" },
            });
        if (!library)
            throw new HttpException("Library not found", HttpStatus.NOT_FOUND);

        const inferredStatusAndDates = await this.inferStatusAndAssociatedDates(
            userId,
            uniqueCollectionIds,
            status,
            finishedAt,
        );

        const possibleExistingEntry = await this.findOneByUserIdAndGameId(
            userId,
            gameId,
        );

        if (createOnly && possibleExistingEntry) return false;

        // Re-saving with the same status keeps the stored status dates (design 11).
        const storedStatusDates =
            possibleExistingEntry &&
            inferredStatusAndDates.status === possibleExistingEntry.status
                ? {
                      plannedAt: possibleExistingEntry.plannedAt,
                      startedAt:
                          startedAt !== undefined
                              ? startedAt
                              : possibleExistingEntry.startedAt,
                      droppedAt: possibleExistingEntry.droppedAt,
                      finishedAt:
                          finishedAt !== undefined
                              ? finishedAt
                              : possibleExistingEntry.finishedAt,
                  }
                : {};

        const updatedPartialEntity: DeepPartial<CollectionEntry> = {
            ...possibleExistingEntry,
            libraryUserId: userId,
            finishedAt,
            gameId,
            // Updated automatically with @ManyToMany
            ownedPlatforms,
            visibility:
                visibility ??
                possibleExistingEntry?.visibility ??
                LibraryVisibility.Public,
            ...inferredStatusAndDates,
            ...storedStatusDates,
            // A sent start date wins over the inferred one on a status change (spec: Start date editing).
            ...(startedAt !== undefined ? { startedAt } : {}),
        };

        const upsertedEntry =
            await this.collectionEntriesRepository.save(updatedPartialEntity);

        // History outlives deleted entries, so re-adding a game earns nothing. Read before appending.
        const isFirstManualAdd =
            !possibleExistingEntry &&
            source === "manual" &&
            !(await this.statusHistoryRepository().existsBy({
                libraryUserId: userId,
                gameId,
            }));
        const previousStatus = possibleExistingEntry?.status ?? null;
        const statusChanged =
            !possibleExistingEntry ||
            possibleExistingEntry.status !== upsertedEntry.status;
        const isFirstFinish =
            statusChanged &&
            upsertedEntry.status === CollectionEntryStatus.FINISHED &&
            !(await this.hasFinishedStatusHistory(userId, gameId));

        if (statusChanged) {
            await this.appendStatusHistory(
                [
                    {
                        libraryUserId: userId,
                        gameId,
                        collectionEntryId: upsertedEntry.id,
                        fromStatus: previousStatus,
                        toStatus: upsertedEntry.status,
                    },
                ],
                source,
            );
        }

        if (
            possibleExistingEntry &&
            LIBRARY_VISIBILITY_RANK[updatedPartialEntity.visibility!] >
                LIBRARY_VISIBILITY_RANK[possibleExistingEntry.visibility]
        ) {
            await this.notificationsLifecycleService?.invalidateLibraryContent(
                userId,
                upsertedEntry.id,
            );
        }

        await this.updateAssociatedCollections(
            upsertedEntry.id,
            uniqueCollectionIds,
        );

        if (relatedGameIds) {
            await this.processRelatedEntries(
                upsertedEntry,
                relatedGameIds,
                uniquePlatformIds,
            );
        }

        if (isFirstManualAdd) {
            await this.levelService.registerLevelExpIncreaseActivity(
                userId,
                LevelIncreaseActivities.COLLECTION_ENTRY_CREATED,
                this.collectionEntriesRepository.manager,
            );
        }

        if (isFirstFinish) {
            await this.levelService.registerLevelExpIncreaseActivity(
                userId,
                LevelIncreaseActivities.GAME_FINISHED,
                this.collectionEntriesRepository.manager,
            );
        }

        for (const uniqueCollectionId of uniqueCollectionIds) {
            this.activitiesQueueService.register({
                sourceId: upsertedEntry.id,
                complementarySourceId: uniqueCollectionId,
                type: ActivityType.COLLECTION_ENTRY,
                profileUserId: userId,
            });
        }

        for (const metric of ["library_games", "games_finished"]) {
            this.achievementsQueueService.addTrackingJob({ userId, metric });
        }

        runOnTransactionCommit(() => {
            this.guildQueueService?.enqueueEvaluation(
                userId,
                "collection_entry",
            );
        });
    }

    @Transactional()
    async createForImport(
        userId: string,
        gameId: number,
        platformId: number,
        collectionId?: string | null,
    ) {
        const destination = collectionId
            ? await this.collectionsService.findOneById(collectionId)
            : null;
        if (destination && destination.libraryUserId !== userId)
            throw new HttpException(
                "Automatic-import collection does not belong to this user",
                HttpStatus.FORBIDDEN,
            );
        const created = await this.createOrUpdate(
            userId,
            {
                collectionIds: destination ? [destination.id] : [],
                gameId,
                platformIds: [platformId],
                status: CollectionEntryStatus.PLANNED,
                finishedAt: null,
            },
            true,
            "import",
        );
        return created === false ? ("skipped" as const) : ("imported" as const);
    }

    @Transactional()
    async createMissingForBatch(
        userId: string,
        candidates: ImporterResponseItemDto[],
        status: CollectionEntryStatus,
        collectionIds: string[],
    ) {
        if (!candidates.length) return [];
        const existing = await this.collectionEntriesRepository.find({
            select: { gameId: true },
            where: {
                libraryUserId: userId,
                gameId: In(candidates.map((candidate) => candidate.gameId)),
            },
        });
        const existingIds = new Set(existing.map((entry) => entry.gameId));
        const missing = candidates.filter(
            (candidate) => !existingIds.has(candidate.gameId),
        );
        if (!missing.length) return [];
        const dates = await this.inferStatusAndAssociatedDates(
            userId,
            [],
            status,
            null,
        );
        const entries = missing.map((candidate) => ({
            id: randomUUID(),
            libraryUserId: userId,
            gameId: candidate.gameId,
            ...dates,
        }));
        const toStatus = dates.status ?? CollectionEntryStatus.PLANNED;
        const manager = this.collectionEntriesRepository.manager;
        const junction =
            this.collectionEntriesRepository.metadata.relations.find(
                (relation) => relation.propertyName === "ownedPlatforms",
            )!.junctionEntityMetadata!.tableName;
        for (let offset = 0; offset < entries.length; offset += 500) {
            const page = entries.slice(offset, offset + 500);
            await this.collectionEntriesRepository.insert(page);
            await this.appendStatusHistory(
                page.map((entry) => ({
                    libraryUserId: userId,
                    gameId: entry.gameId,
                    collectionEntryId: entry.id,
                    fromStatus: null,
                    toStatus,
                })),
                "import",
            );
            await manager
                .createQueryBuilder()
                .insert()
                .into(junction)
                .values(
                    page.map((entry, index) => ({
                        collectionEntryId: entry.id,
                        gamePlatformId:
                            missing[offset + index].preferredPlatformId,
                    })),
                )
                .execute();
        }
        if (collectionIds.length) {
            const orders = await this.collectionEntryToCollectionRepository
                .createQueryBuilder("map")
                .select("map.collectionId", "collectionId")
                .addSelect("MAX(map.order)", "maxOrder")
                .where("map.collectionId IN (:...collectionIds)", {
                    collectionIds,
                })
                .groupBy("map.collectionId")
                .getRawMany<{ collectionId: string; maxOrder: number }>();
            const maxOrders = new Map(
                orders.map((row) => [row.collectionId, Number(row.maxOrder)]),
            );
            const maps = entries.flatMap((entry, index) =>
                collectionIds.map((collectionId) => ({
                    collectionEntryId: entry.id,
                    collectionId,
                    order:
                        (maxOrders.get(collectionId) ?? 0) +
                        (index + 1) * DEFAULT_ORDERING_GAP,
                })),
            );
            for (let offset = 0; offset < maps.length; offset += 500)
                await this.collectionEntryToCollectionRepository.insert(
                    maps.slice(offset, offset + 500),
                );
        }
        return entries;
    }

    private async updateAssociatedCollections(
        collectionEntryId: string,
        collectionIds: string[],
    ) {
        // Deletes stale relations
        await this.collectionEntryToCollectionRepository.delete({
            collectionEntryId,
            collectionId: Not(In(collectionIds)),
        });

        const existingMaps =
            await this.collectionEntryToCollectionRepository.findBy({
                collectionEntryId,
            });

        const existingCollectionIds = new Set(
            existingMaps.map((map) => map.collectionId),
        );

        const newCollectionIds = collectionIds.filter(
            (collectionId) => !existingCollectionIds.has(collectionId),
        );

        if (newCollectionIds.length === 0) return;

        const maxOrdersRaw = await this.collectionEntryToCollectionRepository
            .createQueryBuilder("cetc")
            .select("cetc.collectionId", "collectionId")
            .addSelect("MAX(cetc.order)", "maxOrder")
            .where("cetc.collectionId IN (:...collectionIds)", {
                collectionIds: newCollectionIds,
            })
            .groupBy("cetc.collectionId")
            .getRawMany<{ collectionId: string; maxOrder: number }>();

        const maxOrderMap = new Map<string, number>(
            maxOrdersRaw.map((row) => [row.collectionId, Number(row.maxOrder)]),
        );

        for (const collectionId of newCollectionIds) {
            const lastOrder = maxOrderMap.get(collectionId) ?? 0;
            const newOrder = lastOrder + DEFAULT_ORDERING_GAP;

            await this.collectionEntryToCollectionRepository.insert({
                collectionEntryId,
                collectionId,
                order: newOrder,
            });
        }
    }

    /**
     * Infer a collection entry's status from it's parent collection and automatically returns the associated status date
     * (e.g. startedAt, finishedAt) if relevant.
     * Also rejects collection ids (unique) that don't exist or belong to another user.
     * @private
     */
    private async inferStatusAndAssociatedDates(
        userId: string,
        collectionIds: string[],
        status: CollectionEntryStatus,
        finishedAt: Date | null | undefined,
    ): Promise<
        Partial<
            Pick<
                CollectionEntry,
                | "status"
                | "startedAt"
                | "finishedAt"
                | "droppedAt"
                | "plannedAt"
            >
        >
    > {
        const associatedCollections =
            await this.collectionsService.findAllByIds(collectionIds);

        if (
            associatedCollections.length !== collectionIds.length ||
            associatedCollections.some(
                (collection) => collection.libraryUserId !== userId,
            )
        ) {
            throw new HttpException(
                "Collection does not belong to this user.",
                HttpStatus.FORBIDDEN,
            );
        }

        const firstCollectionWithDefaultStatus = associatedCollections.find(
            (collection) => collection.defaultEntryStatus != undefined,
        );

        const matchingStatus =
            firstCollectionWithDefaultStatus?.defaultEntryStatus ?? status;

        if (matchingStatus == undefined) {
            return {};
        }

        return match(matchingStatus)
            .with(CollectionEntryStatus.PLANNED, () => ({
                status: CollectionEntryStatus.PLANNED,
                plannedAt: new Date(),
                startedAt: null,
                finishedAt: null,
                droppedAt: null,
            }))
            .with(CollectionEntryStatus.PLAYING, () => ({
                status: CollectionEntryStatus.PLAYING,
                startedAt: new Date(),
                finishedAt: null,
                droppedAt: null,
            }))
            .with(CollectionEntryStatus.DROPPED, () => ({
                status: CollectionEntryStatus.DROPPED,
                droppedAt: new Date(),
                finishedAt: null,
            }))
            .with(CollectionEntryStatus.FINISHED, () => ({
                status: CollectionEntryStatus.FINISHED,
                finishedAt: finishedAt ?? new Date(),
                droppedAt: null,
            }))
            .with(CollectionEntryStatus.ONGOING, () => ({
                status: CollectionEntryStatus.ONGOING,
                startedAt: new Date(),
                finishedAt: null,
                droppedAt: null,
            }))
            .exhaustive();
    }

    /**
     * Creates collection entries entities for each related game id, if necessary.
     * @param parentEntry
     * @param relatedGameIds
     * @param platformIds
     * @private
     */
    private async processRelatedEntries(
        parentEntry: CollectionEntry,
        relatedGameIds: number[],
        platformIds: number[],
    ) {
        const ownedPlatforms = platformIds.map((id) => ({ id }));

        for (const relatedGameId of relatedGameIds) {
            const existing = await this.findOneByUserIdAndGameId(
                parentEntry.libraryUserId,
                relatedGameId,
            );

            if (existing) continue;

            const relatedEntry: DeepPartial<CollectionEntry> = {
                libraryUserId: parentEntry.libraryUserId,
                gameId: relatedGameId,
                ownedPlatforms,
                status: parentEntry.status,
                visibility: parentEntry.visibility,
                startedAt: parentEntry.startedAt,
                finishedAt: parentEntry.finishedAt,
                droppedAt: parentEntry.droppedAt,
                plannedAt: parentEntry.plannedAt,
            };

            const savedEntry =
                await this.collectionEntriesRepository.save(relatedEntry);
            await this.appendStatusHistory(
                [
                    {
                        libraryUserId: parentEntry.libraryUserId,
                        gameId: relatedGameId,
                        collectionEntryId: savedEntry.id,
                        fromStatus: null,
                        toStatus: parentEntry.status,
                    },
                ],
                "related",
            );
        }
    }

    private statusHistoryRepository() {
        return this.collectionEntriesRepository.manager.getRepository(
            CollectionEntryStatusHistory,
        );
    }

    /**
     * Appends one row per created or changed entry, in the caller's transaction. A save with an
     * unchanged status must not call this (design 11).
     */
    private async appendStatusHistory(
        rows: Array<{
            libraryUserId: string;
            gameId: number;
            collectionEntryId: string;
            fromStatus: CollectionEntryStatus | null;
            toStatus: CollectionEntryStatus;
        }>,
        source: CollectionEntryStatusHistorySource,
    ) {
        if (rows.length === 0) return;
        const occurredAt = new Date();
        await this.statusHistoryRepository().insert(
            rows.map((row) => ({ ...row, source, occurredAt })),
        );
    }

    private async hasFinishedStatusHistory(userId: string, gameId: number) {
        return this.statusHistoryRepository().existsBy({
            libraryUserId: userId,
            gameId,
            toStatus: CollectionEntryStatus.FINISHED,
        });
    }

    async changeFavoriteStatus(
        userId: string,
        gameId: number,
        isFavorite: boolean,
    ) {
        const entity = await this.findOneByUserIdAndGameIdOrFail(
            userId,
            gameId,
        );

        await this.collectionEntriesRepository.update(
            {
                id: entity.id,
            },
            {
                isFavorite,
            },
        );
    }

    /**
     * Changes the visibility of one entry. Touches no activity, level or achievement.
     */
    async changeVisibility(
        userId: string,
        gameId: number,
        visibility: LibraryVisibility,
    ) {
        const entity = await this.findOneByUserIdAndGameIdOrFail(
            userId,
            gameId,
        );
        if (entity.visibility === visibility) return;

        await this.collectionEntriesRepository.update(
            { id: entity.id },
            { visibility },
        );

        if (
            LIBRARY_VISIBILITY_RANK[visibility] >
            LIBRARY_VISIBILITY_RANK[entity.visibility]
        ) {
            await this.notificationsLifecycleService?.invalidateLibraryContent(
                userId,
                entity.id,
            );
        }
    }

    /**
     * Locks the reviews and activities of the given entries, invalidates their notifications and
     * deactivates their statistics. Runs inside the caller's transaction so bulk removal reuses it.
     */
    async cleanupRemovedEntries(manager: EntityManager, entryIds: string[]) {
        if (entryIds.length === 0) return;

        for (const type of ["review", "activity"] as const) {
            const sources = await manager.query(
                `SELECT id FROM ${type} WHERE collectionEntryId IN (?) ORDER BY id FOR UPDATE`,
                [entryIds],
            );
            for (const source of sources) {
                await this.notificationsLifecycleService?.invalidateContent(
                    type,
                    source.id,
                    manager,
                );
                await deactivateStatisticsContent(manager, type, source.id);
            }
        }
    }

    /** Bulk actions compute one date set per request, ignoring collection default statuses (design 5). */
    async inferStatusDatesForBulk(
        userId: string,
        status: CollectionEntryStatus,
    ) {
        return this.inferStatusAndAssociatedDates(userId, [], status, null);
    }

    /** Games the user ever had in the library, deleted entries included; re-adding them earns no XP. */
    async findEverAddedGameIdsForBulk(
        userId: string,
        gameIds: number[],
    ): Promise<number[]> {
        if (gameIds.length === 0) return [];
        const rows = await this.statusHistoryRepository().find({
            select: { gameId: true },
            where: {
                libraryUserId: userId,
                gameId: In([...new Set(gameIds)]),
            },
        });
        return rows.map(({ gameId }) => Number(gameId));
    }

    /** Game ids of these that already have a stored finish, so a batch resolves it with one read. */
    async findFinishedGameIdsForBulk(
        userId: string,
        gameIds: number[],
    ): Promise<number[]> {
        if (gameIds.length === 0) return [];
        const rows = await this.statusHistoryRepository().find({
            select: { gameId: true },
            where: {
                libraryUserId: userId,
                gameId: In([...new Set(gameIds)]),
                toStatus: CollectionEntryStatus.FINISHED,
            },
        });
        return rows.map(({ gameId }) => Number(gameId));
    }

    /** Bulk actions append history only for the entries whose status actually changed. */
    async appendStatusHistoryForBulk(
        rows: Array<{
            libraryUserId: string;
            gameId: number;
            collectionEntryId: string;
            fromStatus: CollectionEntryStatus | null;
            toStatus: CollectionEntryStatus;
        }>,
    ) {
        return this.appendStatusHistory(rows, "manual");
    }

    /**
     * Removes a collection entry. Will also remove any entity that references it and has the DELETE cascade on.
     * @param userId
     * @param entryId
     */
    async delete(userId: string, entryId: string) {
        const entry = await this.collectionEntriesRepository.findOne({
            where: {
                id: entryId,
                libraryUserId: userId,
            },
        });

        if (!entry) {
            throw new HttpException("Entry not found.", HttpStatus.NOT_FOUND);
        }

        await this.collectionEntriesRepository.manager.transaction(
            async (manager) => {
                await this.cleanupRemovedEntries(manager, [entry.id]);
                await manager.getRepository(CollectionEntry).delete(entry.id);
            },
        );
    }

    async findIconsForOwnedPlatforms(entryId: string) {
        return this.iconsForOwnedPlatforms(
            await this.findOneByIdOrFail(entryId),
        );
    }

    async findIconsForOwnedPlatformsForViewer(
        viewerId: string | undefined,
        entryId: string,
    ) {
        const { entry } = await this.resolveEntryForViewer(viewerId, entryId);
        return this.iconsForOwnedPlatforms(entry);
    }

    private iconsForOwnedPlatforms(entry: CollectionEntry) {
        const ownedPlatforms = entry.ownedPlatforms;
        if (ownedPlatforms.length === 0) return [];
        const abbreviations = ownedPlatforms.map(
            (platform) => platform.abbreviation || platform.name,
        );
        return getIconNamesForPlatformAbbreviations(abbreviations);
    }
}
