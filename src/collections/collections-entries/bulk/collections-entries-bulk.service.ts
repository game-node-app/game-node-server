import {
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    Optional,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, In, Repository } from "typeorm";
import { runOnTransactionCommit, Transactional } from "typeorm-transactional";
import { AchievementsQueueService } from "../../../achievements/achievements-queue/achievements-queue.service";
import { GuildQueueService } from "../../../guild/guild-queue/guild-queue.service";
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
