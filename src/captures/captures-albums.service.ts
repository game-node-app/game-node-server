import {
    BadRequestException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { BillingService } from "../billing/billing.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { ContentTranslationSourceType } from "../translation/translation.registry";
import {
    CAPTURE_FREE_ALBUM_LIMIT,
    CaptureProcessingStatus,
    CaptureVisibility,
} from "./captures.constants";
import {
    CapturesHydrationHelper,
    isCaptureSpoiler,
    isCaptureVisibleToViewer,
} from "./captures-hydration.util";
import {
    AddCaptureAlbumItemsDto,
    CaptureAlbumDetailDto,
    CaptureAlbumSummaryDto,
    CreateCaptureAlbumDto,
    UpdateCaptureAlbumDto,
} from "./dto/capture.dto";
import { CaptureAlbumItem } from "./entities/capture-album-item.entity";
import { CaptureAlbum } from "./entities/capture-album.entity";
import { Capture } from "./entities/capture.entity";
import type { CaptureViewerContext } from "./captures-hydration.util";

const ALBUM_COVER_IMAGE_LIMIT = 3;

/** Item id plus the album and capture fields that decide visibility. */
interface AlbumItemVisibilityRow {
    id: string;
    albumProfileUserId: string;
    albumVisibility: CaptureVisibility;
    captureProfileUserId: string;
    captureVisibility: CaptureVisibility;
    captureProcessingStatus: CaptureProcessingStatus;
}

@Injectable()
export class CapturesAlbumsService {
    constructor(
        @InjectRepository(CaptureAlbum)
        private readonly albumRepository: Repository<CaptureAlbum>,
        @InjectRepository(CaptureAlbumItem)
        private readonly itemRepository: Repository<CaptureAlbumItem>,
        @InjectRepository(Capture)
        private readonly captureRepository: Repository<Capture>,
        private readonly hydrationHelper: CapturesHydrationHelper,
        private readonly billingService: BillingService,
        private readonly contentTranslationQueue: ContentTranslationQueueService,
    ) {}

    async listUserAlbums(
        targetUserId: string,
        viewerUserId?: string,
    ): Promise<CaptureAlbumSummaryDto[]> {
        const albums = await this.albumRepository.find({
            where: { profileUserId: targetUserId },
            order: { createdAt: "DESC" },
        });
        if (albums.length === 0) return [];

        const isOwner = viewerUserId === targetUserId;
        const needsFollowCheck = albums.some(
            (album) => album.visibility === CaptureVisibility.FOLLOWERS,
        );
        const isFollower =
            !isOwner && viewerUserId && needsFollowCheck
                ? await this.hydrationHelper.isFollowing(
                      viewerUserId,
                      targetUserId,
                  )
                : false;
        const visibleAlbums = albums.filter((album) =>
            this.canViewAlbum(album, viewerUserId, isFollower),
        );
        if (visibleAlbums.length === 0) return [];

        const items = await this.itemRepository.find({
            select: {
                id: true,
                albumId: true,
                captureId: true,
                position: true,
                capture: {
                    id: true,
                    profileUserId: true,
                    visibility: true,
                    processingStatus: true,
                    storageKey: true,
                    capturedAt: true,
                    createdAt: true,
                    gameId: true,
                },
            },
            where: { albumId: In(visibleAlbums.map((album) => album.id)) },
            relations: { capture: true },
            order: { position: "ASC" },
        });
        const hasFollowersCapture = items.some(
            (item) =>
                item.capture?.visibility === CaptureVisibility.FOLLOWERS &&
                item.capture.profileUserId !== viewerUserId,
        );
        const isFollowerForCaptures =
            isFollower ||
            (!isOwner &&
                Boolean(viewerUserId) &&
                !needsFollowCheck &&
                hasFollowersCapture &&
                (await this.hydrationHelper.isFollowing(
                    viewerUserId,
                    targetUserId,
                )));
        const viewerContext: CaptureViewerContext = {
            viewerUserId,
            followedUserIds: isFollowerForCaptures
                ? new Set([targetUserId])
                : new Set<string>(),
        };
        const visibleIds = await this.hydrationHelper.visibleCaptureIds(
            items.map((item) => item.capture).filter(Boolean),
            viewerUserId,
            viewerContext,
        );
        const itemsByAlbum = new Map<string, CaptureAlbumItem[]>();
        for (const item of items) {
            if (
                !item.capture ||
                item.capture.processingStatus !==
                    CaptureProcessingStatus.READY ||
                !visibleIds.has(item.captureId)
            ) {
                continue;
            }
            const list = itemsByAlbum.get(item.albumId) ?? [];
            list.push(item);
            itemsByAlbum.set(item.albumId, list);
        }

        const coverCaptureIds = [
            ...new Set(
                visibleAlbums
                    .map((album) => itemsByAlbum.get(album.id)?.[0]?.captureId)
                    .filter((captureId): captureId is string =>
                        Boolean(captureId),
                    ),
            ),
        ];
        const coverCaptures =
            coverCaptureIds.length > 0
                ? await this.captureRepository.find({
                      where: {
                          id: In(coverCaptureIds),
                          processingStatus: CaptureProcessingStatus.READY,
                      },
                  })
                : [];
        const hydratedCovers = await this.hydrationHelper.hydrateMany(
            coverCaptures,
            { viewerUserId },
        );

        return visibleAlbums.map((album) => {
            const albumItems = itemsByAlbum.get(album.id) ?? [];
            const cover = albumItems[0]
                ? (hydratedCovers.get(albumItems[0].captureId) ?? null)
                : null;
            return this.buildSummary(album, albumItems, cover);
        });
    }

    async createAlbum(
        userId: string,
        dto: CreateCaptureAlbumDto,
    ): Promise<CaptureAlbumDetailDto> {
        const captureIds = this.dedupeCaptureIds(dto.captureIds ?? []);
        const [isSupporter, albumCount] = await Promise.all([
            this.billingService.isSupporter(userId),
            this.albumRepository.count({ where: { profileUserId: userId } }),
        ]);
        if (!isSupporter && albumCount >= CAPTURE_FREE_ALBUM_LIMIT) {
            throw new ForbiddenException(
                "Free accounts can create up to 3 albums. Upgrade to Supporter for unlimited albums.",
            );
        }

        await this.loadOwnedCaptures(captureIds, userId);

        const album = this.albumRepository.create({
            profileUserId: userId,
            title: dto.title,
            intro: dto.intro ?? null,
            visibility: dto.visibility ?? CaptureVisibility.PUBLIC,
        });
        const saved = await this.albumRepository.save(album);

        if (captureIds.length > 0) {
            const items = captureIds.map((captureId, position) =>
                this.itemRepository.create({
                    albumId: saved.id,
                    captureId,
                    position,
                    chapterTitle: null,
                    narrativeText: null,
                }),
            );
            await this.itemRepository.save(items);
        }

        if (saved.intro) {
            void this.contentTranslationQueue.enqueue(
                ContentTranslationSourceType.CAPTURE_ALBUM_INTRO,
                saved.id,
            );
        }

        return this.getAlbumDetail(saved.id, userId);
    }

    async getAlbumDetail(
        albumId: string,
        viewerUserId?: string,
    ): Promise<CaptureAlbumDetailDto> {
        const [album, items] = await Promise.all([
            this.albumRepository.findOneBy({ id: albumId }),
            this.loadAlbumItems(albumId),
        ]);
        if (!album) throw new NotFoundException("Album not found.");

        const viewerContext = await this.assertAlbumVisibility(
            album,
            viewerUserId,
        );
        const visibleItems = await this.filterVisibleItems(
            items,
            viewerUserId,
            viewerContext,
        );
        const hydrated = await this.hydrationHelper.hydrateMany(
            visibleItems.map((item) => item.capture),
            { viewerUserId },
        );

        const itemDtos = visibleItems.flatMap((item) => {
            const capture = hydrated.get(item.captureId);
            if (!capture) return [];
            return [
                {
                    id: item.id,
                    albumId: item.albumId,
                    captureId: item.captureId,
                    position: item.position,
                    chapterTitle: item.chapterTitle,
                    narrativeText: item.narrativeText,
                    createdAt: item.createdAt,
                    capture,
                },
            ];
        });
        const cover = visibleItems[0]
            ? (hydrated.get(visibleItems[0].captureId) ?? null)
            : null;

        return {
            ...this.buildSummary(album, visibleItems, cover),
            items: itemDtos,
            minSpoilerThresholdMinutes:
                this.minSpoilerThresholdMinutes(visibleItems),
        };
    }

    /**
     * Album ids the viewer may see. Batched for the translation read endpoint: one album read
     * plus one follow read for up to 50 ids.
     */
    async filterVisibleAlbumIds(
        viewerUserId: string | undefined,
        albumIds: string[],
    ): Promise<string[]> {
        if (albumIds.length === 0) return [];

        const albums = await this.albumRepository.find({
            select: { id: true, profileUserId: true, visibility: true },
            where: { id: In(albumIds) },
        });
        const context = await this.hydrationHelper.resolveViewerContext(
            viewerUserId,
            albums
                .filter(
                    (album) => album.visibility === CaptureVisibility.FOLLOWERS,
                )
                .map((album) => album.profileUserId),
        );
        return albums
            .filter((album) =>
                this.canViewAlbum(
                    album,
                    viewerUserId,
                    context.followedUserIds.has(album.profileUserId),
                ),
            )
            .map((album) => album.id);
    }

    /**
     * Album item ids whose album and capture the viewer may see, matching
     * {@link filterVisibleItems}. One join plus one follow read for up to 50 ids.
     */
    async filterVisibleAlbumItemIds(
        viewerUserId: string | undefined,
        itemIds: string[],
    ): Promise<string[]> {
        if (itemIds.length === 0) return [];

        const rows: AlbumItemVisibilityRow[] = await this.itemRepository
            .createQueryBuilder("item")
            .innerJoin(CaptureAlbum, "album", "album.id = item.albumId")
            .innerJoin(Capture, "capture", "capture.id = item.captureId")
            .select("item.id", "id")
            .addSelect("album.profileUserId", "albumProfileUserId")
            .addSelect("album.visibility", "albumVisibility")
            .addSelect("capture.profileUserId", "captureProfileUserId")
            .addSelect("capture.visibility", "captureVisibility")
            .addSelect("capture.processingStatus", "captureProcessingStatus")
            .where("item.id IN (:...itemIds)", { itemIds })
            .getRawMany();
        const context = await this.hydrationHelper.resolveViewerContext(
            viewerUserId,
            rows.flatMap((row) => [
                row.albumProfileUserId,
                row.captureProfileUserId,
            ]),
        );

        return rows
            .filter(
                (row) =>
                    row.captureProcessingStatus ===
                        CaptureProcessingStatus.READY &&
                    this.canViewAlbum(
                        {
                            profileUserId: row.albumProfileUserId,
                            visibility: row.albumVisibility,
                        },
                        viewerUserId,
                        context.followedUserIds.has(row.albumProfileUserId),
                    ) &&
                    isCaptureVisibleToViewer(
                        {
                            profileUserId: row.captureProfileUserId,
                            visibility: row.captureVisibility,
                        },
                        viewerUserId,
                        context.followedUserIds.has(row.captureProfileUserId),
                    ),
            )
            .map((row) => row.id);
    }

    async updateAlbum(
        userId: string,
        albumId: string,
        dto: UpdateCaptureAlbumDto,
    ): Promise<CaptureAlbumDetailDto> {
        const album = await this.findAlbumOrFail(albumId);
        this.assertOwner(album, userId);

        const previousIntro = album.intro;
        const narrativeChanged: CaptureAlbumItem[] = [];
        if (dto.title !== undefined) album.title = dto.title;
        if (dto.intro !== undefined) album.intro = dto.intro;
        if (dto.visibility !== undefined) album.visibility = dto.visibility;

        if (dto.items && dto.items.length > 0) {
            await this.albumRepository.manager.transaction(async (manager) => {
                await manager.getRepository(CaptureAlbum).save(album);

                const itemRepository = manager.getRepository(CaptureAlbumItem);
                const items = await itemRepository.find({
                    where: { albumId },
                    order: { position: "ASC" },
                });
                const itemById = new Map(items.map((item) => [item.id, item]));
                const dirtyIds = new Set<string>();

                for (const change of dto.items!) {
                    const item = itemById.get(change.itemId);
                    if (!item) {
                        throw new BadRequestException(
                            "One or more items do not belong to this album.",
                        );
                    }
                    if (
                        change.chapterTitle !== undefined &&
                        item.chapterTitle !== change.chapterTitle
                    ) {
                        item.chapterTitle = change.chapterTitle;
                        dirtyIds.add(item.id);
                    }
                    if (
                        change.narrativeText !== undefined &&
                        item.narrativeText !== change.narrativeText
                    ) {
                        item.narrativeText = change.narrativeText;
                        narrativeChanged.push(item);
                        dirtyIds.add(item.id);
                    }
                    if (
                        change.position !== undefined &&
                        item.position !== change.position
                    ) {
                        item.position = change.position;
                        dirtyIds.add(item.id);
                    }
                }

                if (dto.items!.some((item) => item.position !== undefined)) {
                    const ordered = [...items].sort(
                        (left, right) =>
                            left.position - right.position ||
                            left.createdAt.getTime() -
                                right.createdAt.getTime(),
                    );
                    ordered.forEach((item, index) => {
                        if (item.position !== index) {
                            item.position = index;
                            dirtyIds.add(item.id);
                        }
                    });
                }

                const dirtyItems = items.filter((item) =>
                    dirtyIds.has(item.id),
                );
                if (dirtyItems.length > 0) {
                    await itemRepository.save(dirtyItems);
                }
            });
        } else {
            await this.albumRepository.save(album);
        }

        if (
            dto.intro !== undefined &&
            album.intro &&
            album.intro !== previousIntro
        ) {
            void this.contentTranslationQueue.enqueue(
                ContentTranslationSourceType.CAPTURE_ALBUM_INTRO,
                album.id,
            );
        }
        for (const item of narrativeChanged) {
            if (item.narrativeText) {
                void this.contentTranslationQueue.enqueue(
                    ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE,
                    item.id,
                );
            }
        }

        return this.getAlbumDetail(albumId, userId);
    }

    async addAlbumItems(
        userId: string,
        albumId: string,
        dto: AddCaptureAlbumItemsDto,
    ): Promise<CaptureAlbumDetailDto> {
        const album = await this.findAlbumOrFail(albumId);
        this.assertOwner(album, userId);

        const requestedIds = this.dedupeCaptureIds(dto.captureIds);
        const [, existing] = await Promise.all([
            this.loadOwnedCaptures(requestedIds, userId),
            this.itemRepository.find({
                select: { captureId: true, position: true },
                where: { albumId },
            }),
        ]);
        const existingIds = new Set(existing.map((item) => item.captureId));
        const captureIds = requestedIds.filter(
            (captureId) => !existingIds.has(captureId),
        );

        if (captureIds.length > 0) {
            const maxPosition = existing.reduce(
                (max, item) => Math.max(max, item.position),
                -1,
            );
            const items = captureIds.map((captureId, index) =>
                this.itemRepository.create({
                    albumId,
                    captureId,
                    position: maxPosition + 1 + index,
                    chapterTitle: dto.chapterTitle ?? null,
                    narrativeText: dto.narrativeText ?? null,
                }),
            );
            await this.itemRepository.save(items);
            for (const item of items) {
                if (item.narrativeText) {
                    void this.contentTranslationQueue.enqueue(
                        ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE,
                        item.id,
                    );
                }
            }
        }

        return this.getAlbumDetail(albumId, userId);
    }

    async removeAlbumItem(
        userId: string,
        albumId: string,
        itemId: string,
    ): Promise<CaptureAlbumDetailDto> {
        const album = await this.findAlbumOrFail(albumId);
        this.assertOwner(album, userId);

        const item = await this.itemRepository.findOneBy({
            id: itemId,
            albumId,
        });
        if (!item) throw new NotFoundException("Album item not found.");

        await this.itemRepository.delete({ id: itemId, albumId });
        // Single-query position shift avoids O(N) individual UPDATEs on large albums.
        await this.itemRepository
            .createQueryBuilder()
            .update(CaptureAlbumItem)
            .set({ position: () => "`position` - 1" })
            .where("albumId = :albumId AND position > :position", {
                albumId,
                position: item.position,
            })
            .execute();

        return this.getAlbumDetail(albumId, userId);
    }

    async deleteAlbum(userId: string, albumId: string): Promise<void> {
        const album = await this.findAlbumOrFail(albumId);
        this.assertOwner(album, userId);
        await this.albumRepository.delete({ id: albumId });
    }

    private async findAlbumOrFail(albumId: string): Promise<CaptureAlbum> {
        const album = await this.albumRepository.findOneBy({ id: albumId });
        if (!album) throw new NotFoundException("Album not found.");
        return album;
    }

    private assertOwner(album: CaptureAlbum, userId: string): void {
        if (album.profileUserId !== userId) {
            throw new ForbiddenException(
                "You can only change your own albums.",
            );
        }
    }

    private canViewAlbum(
        album: Pick<CaptureAlbum, "profileUserId" | "visibility">,
        viewerUserId: string | undefined,
        isFollower: boolean,
    ): boolean {
        if (viewerUserId === album.profileUserId) return true;
        if (album.visibility === CaptureVisibility.PUBLIC) return true;
        return (
            album.visibility === CaptureVisibility.FOLLOWERS &&
            Boolean(viewerUserId) &&
            isFollower
        );
    }

    private async assertAlbumVisibility(
        album: CaptureAlbum,
        viewerUserId?: string,
    ): Promise<CaptureViewerContext | undefined> {
        if (viewerUserId === album.profileUserId) {
            return { viewerUserId, followedUserIds: new Set<string>() };
        }
        if (album.visibility === CaptureVisibility.PUBLIC) {
            return undefined;
        }
        if (
            album.visibility === CaptureVisibility.FOLLOWERS &&
            viewerUserId &&
            (await this.hydrationHelper.isFollowing(
                viewerUserId,
                album.profileUserId,
            ))
        ) {
            return {
                viewerUserId,
                followedUserIds: new Set([album.profileUserId]),
            };
        }
        throw new ForbiddenException("This album is not visible to you.");
    }

    private async loadAlbumItems(albumId: string): Promise<CaptureAlbumItem[]> {
        return this.itemRepository.find({
            where: { albumId },
            relations: { capture: true },
            order: { position: "ASC" },
        });
    }

    /** Items whose capture is deleted or hidden by visibility never reach the album render. */
    private async filterVisibleItems(
        items: CaptureAlbumItem[],
        viewerUserId?: string,
        viewerContext?: CaptureViewerContext,
    ): Promise<CaptureAlbumItem[]> {
        if (items.length === 0) return [];
        const visibleIds = await this.hydrationHelper.visibleCaptureIds(
            items.map((item) => item.capture),
            viewerUserId,
            viewerContext,
        );
        return items.filter(
            (item) =>
                item.capture?.processingStatus ===
                    CaptureProcessingStatus.READY &&
                visibleIds.has(item.captureId),
        );
    }

    private buildSummary(
        album: CaptureAlbum,
        items: CaptureAlbumItem[],
        coverCapture: CaptureAlbumSummaryDto["coverCapture"],
    ): CaptureAlbumSummaryDto {
        const years = items
            .map((item) => item.capture?.capturedAt ?? item.capture?.createdAt)
            .filter((date): date is Date => date instanceof Date)
            .map((date) => date.getUTCFullYear());
        const gameIds = new Set(
            items.map((item) => item.capture?.gameId ?? null),
        );
        const homogeneousGameId =
            gameIds.size === 1 ? ([...gameIds][0] ?? null) : null;

        return {
            id: album.id,
            profileUserId: album.profileUserId,
            title: album.title,
            intro: album.intro,
            visibility: album.visibility,
            itemCount: items.length,
            coverCapture,
            coverImages: items
                .slice(0, ALBUM_COVER_IMAGE_LIMIT)
                // Items are filtered to `ready` captures, so the key exists.
                .map((item) => item.capture.storageKey!),
            earliestYear: years.length > 0 ? Math.min(...years) : null,
            latestYear: years.length > 0 ? Math.max(...years) : null,
            primaryGameName:
                homogeneousGameId != null &&
                coverCapture?.game?.id === homogeneousGameId
                    ? coverCapture.game.name
                    : null,
            createdAt: album.createdAt,
            updatedAt: album.updatedAt,
        };
    }

    private minSpoilerThresholdMinutes(
        items: CaptureAlbumItem[],
    ): number | null {
        const thresholds = items
            .filter(
                (item) =>
                    isCaptureSpoiler(item.capture) &&
                    item.capture.spoilerThresholdMinutes != null,
            )
            .map((item) => item.capture.spoilerThresholdMinutes as number);
        return thresholds.length > 0 ? Math.min(...thresholds) : null;
    }

    private dedupeCaptureIds(captureIds: string[]): string[] {
        return [...new Set(captureIds)];
    }

    private async loadOwnedCaptures(
        captureIds: string[],
        userId: string,
    ): Promise<Map<string, Capture>> {
        if (captureIds.length === 0) return new Map();

        const captures = await this.captureRepository.find({
            where: {
                id: In(captureIds),
                processingStatus: CaptureProcessingStatus.READY,
            },
        });
        const captureById = new Map(
            captures.map((capture) => [capture.id, capture]),
        );
        for (const captureId of captureIds) {
            const capture = captureById.get(captureId);
            if (!capture || capture.profileUserId !== userId) {
                throw new BadRequestException(
                    "One or more captures do not belong to this user.",
                );
            }
        }
        return captureById;
    }
}
