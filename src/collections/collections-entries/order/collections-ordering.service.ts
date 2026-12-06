import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { CollectionEntryToCollection } from "../entities/collection-entry-to-collection.entity";
import { In, Repository } from "typeorm";
import { CollectionEntryUpdateOrderingDto } from "../dto/collection-entry-update-ordering.dto";
import { CollectionEntryFullOrderingDto } from "../dto/collection-entry-full-ordering.dto";
import { Collection } from "../../entities/collection.entity";
import {
    DEFAULT_ORDERING_GAP,
    DEFAULT_ORDERING_NORMALIZATION_THRESHOLD,
} from "../../../utils/ordering";

const ORDERING_UPDATE_CHUNK_SIZE = 500;

/**
 * Service responsible for handling collection to collection entry ordering.
 */
@Injectable()
export class CollectionsOrderingService {
    constructor(
        @InjectRepository(CollectionEntryToCollection)
        private readonly collectionEntryToCollectionRepository: Repository<CollectionEntryToCollection>,
    ) {}

    public async reOrderEntryInCollection(
        userId: string,
        dto: CollectionEntryUpdateOrderingDto,
    ) {
        const { collectionId, entryId, previousEntryId, nextEntryId } = dto;
        if (previousEntryId == undefined && nextEntryId == undefined) {
            throw new HttpException(
                "At least one of previousEntryId or nextEntryId must be defined.",
                HttpStatus.BAD_REQUEST,
            );
        }

        await this.collectionEntryToCollectionRepository.manager.transaction(
            async (manager) => {
                // Same lock as saveCollectionOrder, so a PATCH and a PUT serialize.
                const collection = await manager
                    .getRepository(Collection)
                    .findOne({
                        where: { id: collectionId },
                        lock: { mode: "pessimistic_write" },
                    });
                if (!collection) {
                    throw new HttpException(
                        "Collection not found.",
                        HttpStatus.NOT_FOUND,
                    );
                }
                if (collection.libraryUserId !== userId) {
                    throw new HttpException(
                        "User is not the owner of the library.",
                        HttpStatus.FORBIDDEN,
                    );
                }

                const mapRepository = manager.getRepository(
                    CollectionEntryToCollection,
                );
                const affectedEntries = await mapRepository.find({
                    where: {
                        collectionEntryId: In(
                            [entryId, previousEntryId, nextEntryId].filter(
                                Boolean,
                            ),
                        ),
                        collection: {
                            id: collectionId,
                            libraryUserId: userId,
                        },
                    },
                    relations: {
                        collection: true,
                    },
                });

                const current = affectedEntries.find(
                    (e) => e.collectionEntryId === entryId,
                );

                const before = affectedEntries.find(
                    (e) => e.collectionEntryId === previousEntryId,
                );

                const after = affectedEntries.find(
                    (e) => e.collectionEntryId === nextEntryId,
                );

                let newOrder: number = current!.order;
                if (before && after) {
                    // Place between the two
                    newOrder = (before.order + after.order) / 2;
                } else if (before) {
                    // Move to the *end* (after "before")
                    newOrder = before.order + DEFAULT_ORDERING_GAP;
                } else if (after) {
                    // Move to the *beginning* (before "after")
                    newOrder = after.order - DEFAULT_ORDERING_GAP;
                }

                await mapRepository.update(
                    {
                        collectionId: collectionId,
                        collectionEntryId: entryId,
                    },
                    {
                        order: newOrder,
                    },
                );

                if (
                    Math.abs(newOrder) <
                        DEFAULT_ORDERING_NORMALIZATION_THRESHOLD ||
                    !Number.isFinite(newOrder)
                ) {
                    await this.normalizeCollectionOrdering(
                        mapRepository,
                        collectionId,
                    );
                }
            },
        );
    }

    /**
     * Saves a collection's complete custom order.
     * The list must contain every current entry exactly once; otherwise nothing changes.
     */
    public async saveCollectionOrder(
        userId: string,
        collectionId: string,
        dto: CollectionEntryFullOrderingDto,
    ) {
        const { entryIds } = dto;

        await this.collectionEntryToCollectionRepository.manager.transaction(
            async (manager) => {
                const collection = await manager
                    .getRepository(Collection)
                    .findOne({
                        where: { id: collectionId },
                        lock: { mode: "pessimistic_write" },
                    });
                if (!collection) {
                    throw new HttpException(
                        "Collection not found.",
                        HttpStatus.NOT_FOUND,
                    );
                }
                if (collection.libraryUserId !== userId) {
                    throw new HttpException(
                        "User is not the owner of the library.",
                        HttpStatus.FORBIDDEN,
                    );
                }

                const mapRepository = manager.getRepository(
                    CollectionEntryToCollection,
                );
                const currentEntries = await mapRepository.find({
                    where: { collectionId },
                    lock: { mode: "pessimistic_write" },
                });
                const currentEntryIds = new Set(
                    currentEntries.map((entry) => entry.collectionEntryId),
                );
                const isSameEntrySet =
                    new Set(entryIds).size === entryIds.length &&
                    currentEntryIds.size === entryIds.length &&
                    entryIds.every((entryId) => currentEntryIds.has(entryId));
                if (!isSameEntrySet) {
                    throw new HttpException(
                        "The order must contain every entry of the collection exactly once.",
                        HttpStatus.CONFLICT,
                    );
                }

                for (
                    let offset = 0;
                    offset < entryIds.length;
                    offset += ORDERING_UPDATE_CHUNK_SIZE
                ) {
                    const chunk = entryIds.slice(
                        offset,
                        offset + ORDERING_UPDATE_CHUNK_SIZE,
                    );
                    const orderCases = chunk
                        .map(() => "WHEN ? THEN ?")
                        .join(" ");
                    await manager.query(
                        `UPDATE \`collection_entry_collections_collection\` SET \`order\` = CASE \`collectionEntryId\` ${orderCases} END WHERE \`collectionId\` = ? AND \`collectionEntryId\` IN (${chunk.map(() => "?").join(", ")})`,
                        [
                            ...chunk.flatMap((entryId, index) => [
                                entryId,
                                (offset + index + 1) * DEFAULT_ORDERING_GAP,
                            ]),
                            collectionId,
                            ...chunk,
                        ],
                    );
                }
            },
        );
    }

    /**
     * Normalizes the ordering of the entries in a collection.
     * Avoids issue where values are considered equal in DB float rounding (very, very rare, <99.99%).
     * @param collectionId
     * @private
     */
    private async normalizeCollectionOrdering(
        repository: Repository<CollectionEntryToCollection>,
        collectionId: string,
    ) {
        const entries = await repository.find({
            where: {
                collectionId: collectionId,
            },
            order: {
                order: "ASC",
            },
        });

        for (let i = 0; i < entries.length; i++) {
            entries[i].order = (i + 1) * DEFAULT_ORDERING_GAP;
        }

        await repository.save(entries);
    }
}
