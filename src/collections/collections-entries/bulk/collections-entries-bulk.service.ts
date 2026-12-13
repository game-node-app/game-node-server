import {
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    Optional,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { EntityManager, In, Repository } from "typeorm";
import { runOnTransactionCommit, Transactional } from "typeorm-transactional";
import { ActivitiesQueueService } from "../../../activities/activities-queue/activities-queue.service";
import { ActivityType } from "../../../activities/activities-queue/activities-queue.constants";
import { AchievementsQueueService } from "../../../achievements/achievements-queue/achievements-queue.service";
import { GuildQueueService } from "../../../guild/guild-queue/guild-queue.service";
import { LevelService } from "../../../level/level.service";
import {
    LevelActivitiesToIncreaseAmountMap,
    LevelIncreaseActivities,
} from "../../../level/level.constants";
import { Library } from "../../../libraries/entities/library.entity";
import { LibraryAccessService } from "../../../libraries/library-access.service";
import {
    LIBRARY_VISIBILITY_RANK,
    LibraryVisibility,
} from "../../../libraries/library-visibility.constants";
import { NotificationsLifecycleService } from "../../../notifications/notifications-lifecycle.service";
import { DEFAULT_ORDERING_GAP } from "../../../utils/ordering";
import { Collection } from "../../entities/collection.entity";
import { CollectionsService } from "../../collections.service";
import { buildCollectionEntriesQuery } from "../collection-entries-query.builder";
import { CollectionEntryStatus } from "../collections-entries.constants";
import { CollectionsEntriesService } from "../collections-entries.service";
import { CollectionEntryToCollection } from "../entities/collection-entry-to-collection.entity";
import { CollectionEntry } from "../entities/collection-entry.entity";
import {
    BulkCollectionEntriesDto,
    BulkCollectionsActionDto,
    isBulkSelectionProvided,
} from "./dto/bulk-collection-entries.dto";
import type { BulkCollectionEntriesAction } from "./dto/bulk-collection-entries.dto";

const BULK_CHUNK_SIZE = 500;
/** The spec rejects selections above this size before writing. */
export const BULK_SELECTION_LIMIT = 5000;

type BulkSelectionRow = {
    id: string;
    gameId: number;
    status: CollectionEntryStatus;
    visibility: LibraryVisibility;
    isFavorite: boolean;
};

type StatusDates = Awaited<
    ReturnType<CollectionsEntriesService["inferStatusDatesForBulk"]>
>;

type PreparedBulkAction =
    | {
          type: "status";
          action: Extract<BulkCollectionEntriesAction, { type: "status" }>;
          dates: StatusDates;
      }
    | {
          type: "collections";
          action: BulkCollectionsActionDto;
          addCollectionIds: string[];
          removeCollectionIds: string[];
          maxOrders: Map<string, number>;
          nextAppend: Map<string, number>;
      }
    | {
          type: "favorite";
          action: Extract<BulkCollectionEntriesAction, { type: "favorite" }>;
      }
    | {
          type: "visibility";
          action: Extract<BulkCollectionEntriesAction, { type: "visibility" }>;
      }
    | {
          type: "remove";
          action: Extract<BulkCollectionEntriesAction, { type: "remove" }>;
      };

/** One onboarding pick, already resolved to the platform its entry should own. */
export type OnboardingPick = {
    gameId: number;
    status: CollectionEntryStatus;
    isFavorite: boolean;
    platformIds: number[];
};

type StatusEntry = Pick<
    CollectionEntry,
    "id" | "gameId" | "status" | "isFavorite" | "startedAt" | "finishedAt"
>;

/**
 * Owner bulk actions (design 5): one transaction, one library lock, set-based updates in chunks of
 * 500. Selection is always restricted to the caller's entries; side effects follow the importer
 * (status history, one achievement job per metric, one guild evaluation, no feed activity or XP).
 */
@Injectable()
export class CollectionsEntriesBulkService {
    constructor(
        @InjectRepository(CollectionEntry)
        private readonly collectionEntriesRepository: Repository<CollectionEntry>,
        private readonly collectionsEntriesService: CollectionsEntriesService,
        private readonly collectionsService: CollectionsService,
        private readonly libraryAccessService: LibraryAccessService,
        private readonly achievementsQueueService: AchievementsQueueService,
        private readonly levelService: LevelService,
        private readonly activitiesQueueService: ActivitiesQueueService,
        @Optional()
        @Inject(NotificationsLifecycleService)
        private readonly notificationsLifecycleService?:
            | NotificationsLifecycleService
            | undefined,
        @Optional()
        private readonly guildQueueService?: GuildQueueService,
    ) {}

    @Transactional()
    async apply(
        userId: string,
        dto: BulkCollectionEntriesDto,
    ): Promise<{ changed: number }> {
        if (
            isBulkSelectionProvided(dto.entryIds) ===
            isBulkSelectionProvided(dto.filters)
        ) {
            throw new HttpException(
                "Send either entryIds or filters, but not both",
                HttpStatus.BAD_REQUEST,
            );
        }

        const manager = this.collectionEntriesRepository.manager;

        // Serialize with imports and other bulk actions, like createOrUpdate does.
        const library = await manager.getRepository(Library).findOne({
            where: { userId },
            lock: { mode: "pessimistic_write" },
        });
        if (!library)
            throw new HttpException("Library not found", HttpStatus.NOT_FOUND);

        const selection = await this.resolveSelection(userId, dto);
        const prepared = await this.prepareAction(userId, dto.action);

        let changed = 0;
        for (
            let offset = 0;
            offset < selection.length;
            offset += BULK_CHUNK_SIZE
        ) {
            changed += await this.applyChunk(
                manager,
                userId,
                selection.slice(offset, offset + BULK_CHUNK_SIZE),
                prepared,
            );
        }

        // Evaluated once from the final library state, not per entry (like the importer), and only
        // after commit so a rolled-back request enqueues nothing.
        runOnTransactionCommit(() => {
            for (const metric of ["library_games", "games_finished"] as const)
                this.achievementsQueueService.addTrackingJob({
                    userId,
                    metric,
                });
            this.guildQueueService?.enqueueEvaluation(
                userId,
                "collection_entry",
            );
        });

        return { changed };
    }

    /**
     * The onboarding game picks in one transaction: one library lock, then a constant number of
     * statements whatever the pick count. Created entries get their platform, public visibility and
     * favourite; existing ones only the picks' status (with its dates) and favourite.
     */
    @Transactional()
    async saveOnboardingPicks(
        userId: string,
        picks: OnboardingPick[],
    ): Promise<{ changed: number; createdGameIds: number[] }> {
        if (picks.length === 0) return { changed: 0, createdGameIds: [] };

        const manager = this.collectionEntriesRepository.manager;

        // Same lock order as createOrUpdate and apply, so a concurrent import is never overwritten.
        const library = await manager.getRepository(Library).findOne({
            where: { userId },
            lock: { mode: "pessimistic_write" },
        });
        if (!library)
            throw new HttpException("Library not found", HttpStatus.NOT_FOUND);

        const existing = await manager.getRepository(CollectionEntry).find({
            select: {
                id: true,
                gameId: true,
                status: true,
                isFavorite: true,
                startedAt: true,
                finishedAt: true,
            },
            where: {
                libraryUserId: userId,
                gameId: In(picks.map(({ gameId }) => gameId)),
            },
        });
        const entryByGameId = new Map<number, StatusEntry>(
            existing.map((entry) => [entry.gameId, entry]),
        );

        const created: Array<{ id: string; pick: OnboardingPick }> = [];
        const statusChanged: Array<{
            entry: StatusEntry;
            pick: OnboardingPick;
        }> = [];
        const favoriteChanged: Array<{
            entry: StatusEntry;
            pick: OnboardingPick;
        }> = [];
        for (const pick of picks) {
            const entry = entryByGameId.get(pick.gameId);
            if (!entry) {
                created.push({ id: randomUUID(), pick });
                continue;
            }
            if (entry.status !== pick.status)
                statusChanged.push({ entry, pick });
            if (Boolean(entry.isFavorite) !== pick.isFavorite)
                favoriteChanged.push({ entry, pick });
        }

        const entryRepository = manager.getRepository(CollectionEntry);
        if (created.length) {
            const datesByStatus = await this.statusDatesFor(
                userId,
                created.map(({ pick }) => pick.status),
            );
            await entryRepository.insert(
                created.map(({ id, pick }) => ({
                    id,
                    libraryUserId: userId,
                    gameId: pick.gameId,
                    status: pick.status,
                    isFavorite: pick.isFavorite,
                    visibility: LibraryVisibility.Public,
                    ...datesByStatus.get(pick.status),
                })),
            );
            await this.insertOwnedPlatforms(
                manager,
                created.flatMap(({ id, pick }) =>
                    [...new Set(pick.platformIds)].map((gamePlatformId) => ({
                        collectionEntryId: id,
                        gamePlatformId,
                    })),
                ),
            );
        }

        if (statusChanged.length) {
            const datesByStatus = await this.statusDatesFor(
                userId,
                statusChanged.map(({ pick }) => pick.status),
            );
            const byStatus = new Map<
                CollectionEntryStatus,
                Array<{ entry: StatusEntry; pick: OnboardingPick }>
            >();
            for (const change of statusChanged) {
                const group = byStatus.get(change.pick.status) ?? [];
                group.push(change);
                byStatus.set(change.pick.status, group);
            }
            for (const [status, changes] of byStatus)
                await this.updateStatuses(
                    manager,
                    status,
                    changes.map(({ entry }) => entry.id),
                    datesByStatus.get(status)!,
                );
        }

        for (const isFavorite of [true, false]) {
            const entryIds = favoriteChanged
                .filter(({ pick }) => pick.isFavorite === isFavorite)
                .map(({ entry }) => entry.id);
            if (entryIds.length === 0) continue;
            await entryRepository.update({ id: In(entryIds) }, { isFavorite });
        }

        const finishCandidates = [...created, ...statusChanged]
            .filter(
                ({ pick }) => pick.status === CollectionEntryStatus.FINISHED,
            )
            .map(({ pick }) => pick.gameId);
        // Before the history insert: every finish in this request is about to add a row.
        const finishedBefore = new Set(
            await this.collectionsEntriesService.findFinishedGameIdsForBulk(
                userId,
                finishCandidates,
            ),
        );
        const firstFinishes = finishCandidates.filter(
            (gameId) => !finishedBefore.has(gameId),
        );

        const addedBefore = new Set(
            await this.collectionsEntriesService.findEverAddedGameIdsForBulk(
                userId,
                created.map(({ pick }) => pick.gameId),
            ),
        );
        const firstAdds = created.filter(
            ({ pick }) => !addedBefore.has(pick.gameId),
        );

        // One read for the collections of the entries whose status moved (their feed activity).
        const collectionMaps = statusChanged.length
            ? await manager.getRepository(CollectionEntryToCollection).find({
                  select: { collectionEntryId: true, collectionId: true },
                  where: {
                      collectionEntryId: In(
                          statusChanged.map(({ entry }) => entry.id),
                      ),
                  },
              })
            : [];

        await this.collectionsEntriesService.appendStatusHistoryForBulk([
            ...created.map(({ id, pick }) => ({
                libraryUserId: userId,
                gameId: pick.gameId,
                collectionEntryId: id,
                fromStatus: null,
                toStatus: pick.status,
            })),
            ...statusChanged.map(({ entry, pick }) => ({
                libraryUserId: userId,
                gameId: entry.gameId,
                collectionEntryId: entry.id,
                fromStatus: entry.status,
                toStatus: pick.status,
            })),
        ]);

        const changed = new Set(
            [...created, ...statusChanged, ...favoriteChanged].map(
                ({ pick }) => pick.gameId,
            ),
        );
        if (changed.size > 0) {
            // One grant per request, with the same first-time rules as a single manual add.
            const exp =
                firstAdds.length *
                    LevelActivitiesToIncreaseAmountMap[
                        LevelIncreaseActivities.COLLECTION_ENTRY_CREATED
                    ] +
                firstFinishes.length *
                    LevelActivitiesToIncreaseAmountMap[
                        LevelIncreaseActivities.GAME_FINISHED
                    ];
            if (exp > 0)
                await this.levelService.increaseExp(userId, exp, manager);
            runOnTransactionCommit(() => {
                for (const metric of [
                    "library_games",
                    "games_finished",
                ] as const)
                    this.achievementsQueueService.addTrackingJob({
                        userId,
                        metric,
                    });
                this.guildQueueService?.enqueueEvaluation(
                    userId,
                    "collection_entry",
                );
                for (const map of collectionMaps)
                    this.activitiesQueueService.register({
                        sourceId: map.collectionEntryId,
                        complementarySourceId: map.collectionId,
                        type: ActivityType.COLLECTION_ENTRY,
                        profileUserId: userId,
                    });
            });
        }

        return {
            changed: changed.size,
            createdGameIds: created.map(({ pick }) => pick.gameId),
        };
    }

    private async statusDatesFor(
        userId: string,
        statuses: CollectionEntryStatus[],
    ): Promise<Map<CollectionEntryStatus, StatusDates>> {
        const dates = new Map<CollectionEntryStatus, StatusDates>();
        for (const status of new Set(statuses))
            dates.set(
                status,
                await this.collectionsEntriesService.inferStatusDatesForBulk(
                    userId,
                    status,
                ),
            );
        return dates;
    }

    /** One UPDATE per status, keeping a stored date exactly like the per-entry status change. */
    private async updateStatuses(
        manager: EntityManager,
        status: CollectionEntryStatus,
        entryIds: string[],
        dates: StatusDates,
    ) {
        if (entryIds.length === 0) return;
        const parameters: unknown[] = [];
        const assignments = Object.entries(dates).flatMap(([column, value]) => {
            // A stored start date always survives the change, even when the new status clears it.
            if (column === "startedAt" && value == null) return [];
            if (value == null) return [`${column} = NULL`];
            parameters.push(value);
            return [
                column === "startedAt" ||
                (column === "finishedAt" &&
                    status === CollectionEntryStatus.FINISHED)
                    ? `${column} = COALESCE(${column}, ?)`
                    : `${column} = ?`,
            ];
        });
        parameters.push(entryIds);
        await manager.query(
            `UPDATE collection_entry SET ${assignments.join(", ")} WHERE id IN (?)`,
            parameters,
        );
    }

    private async insertOwnedPlatforms(
        manager: EntityManager,
        rows: Array<{ collectionEntryId: string; gamePlatformId: number }>,
    ) {
        if (rows.length === 0) return;
        const junction =
            this.collectionEntriesRepository.metadata.relations.find(
                (relation) => relation.propertyName === "ownedPlatforms",
            )!.junctionEntityMetadata!.tableName;
        await manager
            .createQueryBuilder()
            .insert()
            .into(junction)
            .values(rows)
            .execute();
    }

    private async resolveSelection(
        userId: string,
        dto: BulkCollectionEntriesDto,
    ): Promise<BulkSelectionRow[]> {
        if (isBulkSelectionProvided(dto.entryIds)) {
            const ids = [...new Set(dto.entryIds)];
            if (ids.length === 0) return [];
            const entries = await this.collectionEntriesRepository.find({
                select: {
                    id: true,
                    gameId: true,
                    status: true,
                    visibility: true,
                    isFavorite: true,
                },
                where: { libraryUserId: userId, id: In(ids) },
            });
            return entries.map((entry) => ({
                ...entry,
                isFavorite: Boolean(entry.isFavorite),
            }));
        }

        const access = await this.libraryAccessService.resolve(userId, userId);
        const rows = await buildCollectionEntriesQuery(
            this.collectionEntriesRepository.manager,
            {
                scope: { type: "library", ownerId: userId },
                access,
                viewerId: userId,
                dto: dto.filters!,
            },
        )
            .select("ce.id", "id")
            .addSelect("ce.gameId", "gameId")
            .addSelect("ce.status", "status")
            .addSelect("ce.visibility", "visibility")
            .addSelect("ce.isFavorite", "isFavorite")
            .limit(BULK_SELECTION_LIMIT + 1)
            .getRawMany<{
                id: string;
                gameId: number;
                status: CollectionEntryStatus;
                visibility: LibraryVisibility;
                isFavorite: number;
            }>();

        if (rows.length > BULK_SELECTION_LIMIT) {
            throw new HttpException(
                `Bulk selections are limited to ${BULK_SELECTION_LIMIT} entries.`,
                HttpStatus.BAD_REQUEST,
            );
        }

        return rows.map((row) => ({
            id: row.id,
            gameId: Number(row.gameId),
            status: row.status,
            visibility: row.visibility,
            isFavorite: Boolean(row.isFavorite),
        }));
    }

    private async prepareAction(
        userId: string,
        action: BulkCollectionEntriesAction,
    ): Promise<PreparedBulkAction> {
        if (action.type === "status")
            return {
                type: "status",
                action,
                dates: await this.collectionsEntriesService.inferStatusDatesForBulk(
                    userId,
                    action.status,
                ),
            };
        if (action.type === "collections")
            return this.prepareCollections(userId, action);
        switch (action.type) {
            case "favorite":
                return { type: "favorite", action };
            case "visibility":
                return { type: "visibility", action };
            case "remove":
                return { type: "remove", action };
        }
    }

    private async prepareCollections(
        userId: string,
        action: BulkCollectionsActionDto,
    ): Promise<Extract<PreparedBulkAction, { addCollectionIds: string[] }>> {
        const addCollectionIds = [...new Set(action.addCollectionIds ?? [])];
        const removeCollectionIds = [
            ...new Set(action.removeCollectionIds ?? []),
        ];
        const removeSet = new Set(removeCollectionIds);
        if (addCollectionIds.some((id) => removeSet.has(id))) {
            throw new HttpException(
                "A collection cannot be added and removed in the same action.",
                HttpStatus.BAD_REQUEST,
            );
        }
        const collectionIds = [
            ...new Set([...addCollectionIds, ...removeCollectionIds]),
        ];

        if (collectionIds.length) {
            const collections =
                await this.collectionsService.findAllByIds(collectionIds);
            if (
                collections.length !== collectionIds.length ||
                collections.some(
                    (collection) => collection.libraryUserId !== userId,
                )
            ) {
                throw new HttpException(
                    "Collection does not belong to this user.",
                    HttpStatus.FORBIDDEN,
                );
            }
        }

        const maxOrders = new Map<string, number>();
        if (addCollectionIds.length) {
            // Lock before MAX(order) like saveCollectionOrder does, so a concurrent full reorder
            // cannot commit between the read and the insert.
            await this.collectionEntriesRepository.manager
                .getRepository(Collection)
                .find({
                    where: { id: In(addCollectionIds) },
                    lock: { mode: "pessimistic_write" },
                });
            const orders = await this.collectionEntriesRepository.manager
                .getRepository(CollectionEntryToCollection)
                .createQueryBuilder("map")
                .select("map.collectionId", "collectionId")
                .addSelect("MAX(map.order)", "maxOrder")
                .where("map.collectionId IN (:...collectionIds)", {
                    collectionIds: addCollectionIds,
                })
                .groupBy("map.collectionId")
                .getRawMany<{ collectionId: string; maxOrder: number }>();
            for (const row of orders)
                maxOrders.set(row.collectionId, Number(row.maxOrder));
        }

        return {
            type: "collections",
            action,
            addCollectionIds,
            removeCollectionIds,
            maxOrders,
            nextAppend: new Map(addCollectionIds.map((id) => [id, 0])),
        };
    }

    private async applyChunk(
        manager: EntityManager,
        userId: string,
        chunk: BulkSelectionRow[],
        prepared: PreparedBulkAction,
    ): Promise<number> {
        switch (prepared.type) {
            case "status": {
                const { action, dates } = prepared;
                const changed = chunk.filter(
                    (entry) => entry.status !== action.status,
                );
                if (changed.length === 0) return 0;

                await manager
                    .getRepository(CollectionEntry)
                    .update(
                        { id: In(changed.map((entry) => entry.id)) },
                        dates,
                    );
                await this.collectionsEntriesService.appendStatusHistoryForBulk(
                    changed.map((entry) => ({
                        libraryUserId: userId,
                        gameId: entry.gameId,
                        collectionEntryId: entry.id,
                        fromStatus: entry.status,
                        toStatus: action.status,
                    })),
                );
                return changed.length;
            }
            case "collections":
                return this.applyCollections(
                    manager,
                    chunk,
                    prepared.addCollectionIds,
                    prepared.removeCollectionIds,
                    prepared.maxOrders,
                    prepared.nextAppend,
                );
            case "favorite": {
                const { action } = prepared;
                const changed = chunk.filter(
                    (entry) => entry.isFavorite !== action.isFavorite,
                );
                if (changed.length === 0) return 0;

                await manager
                    .getRepository(CollectionEntry)
                    .update(
                        { id: In(changed.map((entry) => entry.id)) },
                        { isFavorite: action.isFavorite },
                    );
                return changed.length;
            }
            case "visibility": {
                const { action } = prepared;
                // Lock and re-read: the selection may predate a concurrent visibility change, and
                // the rank comparison must use the value this update replaces.
                const current = await manager
                    .getRepository(CollectionEntry)
                    .find({
                        select: { id: true, visibility: true },
                        where: { id: In(chunk.map((entry) => entry.id)) },
                        lock: { mode: "pessimistic_write" },
                    });
                const changed = current.filter(
                    (entry) => entry.visibility !== action.visibility,
                );
                if (changed.length === 0) return 0;

                await manager
                    .getRepository(CollectionEntry)
                    .update(
                        { id: In(changed.map((entry) => entry.id)) },
                        { visibility: action.visibility },
                    );
                for (const entry of changed) {
                    if (
                        LIBRARY_VISIBILITY_RANK[action.visibility] >
                        LIBRARY_VISIBILITY_RANK[entry.visibility]
                    ) {
                        await this.notificationsLifecycleService?.invalidateLibraryContent(
                            userId,
                            entry.id,
                        );
                    }
                }
                return changed.length;
            }
            case "remove": {
                const entryIds = chunk.map((entry) => entry.id);
                await this.collectionsEntriesService.cleanupRemovedEntries(
                    manager,
                    entryIds,
                );
                await manager
                    .getRepository(CollectionEntry)
                    .delete({ id: In(entryIds) });
                return entryIds.length;
            }
        }
    }

    private async applyCollections(
        manager: EntityManager,
        chunk: BulkSelectionRow[],
        addCollectionIds: string[],
        removeCollectionIds: string[],
        maxOrders: Map<string, number>,
        nextAppend: Map<string, number>,
    ): Promise<number> {
        if (addCollectionIds.length === 0 && removeCollectionIds.length === 0)
            return 0;

        const entryIds = chunk.map((entry) => entry.id);
        const mapRepository = manager.getRepository(
            CollectionEntryToCollection,
        );
        const existing = await mapRepository.find({
            where: {
                collectionEntryId: In(entryIds),
                collectionId: In([...addCollectionIds, ...removeCollectionIds]),
            },
        });
        const existingKeys = new Set(
            existing.map(
                (map) => `${map.collectionEntryId}:${map.collectionId}`,
            ),
        );

        const changed = new Set<string>();
        for (const entry of chunk) {
            for (const collectionId of addCollectionIds) {
                if (!existingKeys.has(`${entry.id}:${collectionId}`))
                    changed.add(entry.id);
            }
            for (const collectionId of removeCollectionIds) {
                if (existingKeys.has(`${entry.id}:${collectionId}`))
                    changed.add(entry.id);
            }
        }

        if (removeCollectionIds.length) {
            await mapRepository.delete({
                collectionEntryId: In(entryIds),
                collectionId: In(removeCollectionIds),
            });
        }

        const maps: Array<Partial<CollectionEntryToCollection>> = [];
        for (const entry of chunk) {
            for (const collectionId of addCollectionIds) {
                if (existingKeys.has(`${entry.id}:${collectionId}`)) continue;
                const next = (nextAppend.get(collectionId) ?? 0) + 1;
                nextAppend.set(collectionId, next);
                maps.push({
                    collectionEntryId: entry.id,
                    collectionId,
                    order:
                        (maxOrders.get(collectionId) ?? 0) +
                        next * DEFAULT_ORDERING_GAP,
                });
            }
        }
        for (let offset = 0; offset < maps.length; offset += BULK_CHUNK_SIZE) {
            await mapRepository.insert(
                maps.slice(offset, offset + BULK_CHUNK_SIZE),
            );
        }

        return changed.size;
    }
}
