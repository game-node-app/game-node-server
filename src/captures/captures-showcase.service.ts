import {
    BadRequestException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { BillingService } from "../billing/billing.service";
import { Game } from "../game/game-repository/entities/game.entity";
import { SupporterPreferencesService } from "../profile/supporter-preferences/supporter-preferences.service";
import { ProfileCoverCaptureResponseDto } from "../profile/dto/profile-response.dto";
import {
    CAPTURE_MAX_SHOWCASE_SLOTS,
    CaptureProcessingStatus,
    ShowcaseLayout,
} from "./captures.constants";
import { CapturesHydrationHelper } from "./captures-hydration.util";
import {
    ApplyPaletteAccentDto,
    CaptureCropDto,
    CaptureShowcaseResponseDto,
    UpdateShowcaseDto,
} from "./dto/capture.dto";
import { CaptureShowcase } from "./entities/capture-showcase.entity";
import { Capture } from "./entities/capture.entity";
import type { ShowcaseSlotData } from "./entities/capture-showcase.entity";

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const ACCENT_PATTERN_MESSAGE = "hexColor must be a #RRGGBB color.";

/**
 * Stable, date-keyed position of the showcase's first slot. Keeps the daily rotation
 * deterministic for every visitor on the same UTC day.
 */
export function showcaseRotationOffset(date: Date, slotCount: number): number {
    if (slotCount < 2) return 0;

    const key = date.toISOString().slice(0, 10);
    let hash = 2166136261;
    for (let index = 0; index < key.length; index++) {
        hash ^= key.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) % slotCount;
}

function rotateSlots<T>(slots: T[], offset: number): T[] {
    if (offset === 0 || slots.length < 2) return slots;
    return [...slots.slice(offset), ...slots.slice(0, offset)];
}

@Injectable()
export class CapturesShowcaseService {
    constructor(
        @InjectRepository(CaptureShowcase)
        private readonly showcaseRepository: Repository<CaptureShowcase>,
        @InjectRepository(Capture)
        private readonly captureRepository: Repository<Capture>,
        private readonly hydrationHelper: CapturesHydrationHelper,
        private readonly billingService: BillingService,
        private readonly supporterPreferencesService: SupporterPreferencesService,
        @InjectRepository(Game)
        private readonly gameRepository: Repository<Game>,
    ) {}

    async getShowcase(
        targetUserId: string,
        viewerUserId?: string,
    ): Promise<CaptureShowcaseResponseDto> {
        const [showcase, isSupporter] = await Promise.all([
            this.showcaseRepository.findOneBy({
                profileUserId: targetUserId,
            }),
            this.billingService.isSupporter(targetUserId),
        ]);

        const layout = showcase?.layout ?? ShowcaseLayout.MOSAIC;
        const configuredSlots = showcase?.slots ?? [];
        const coverCaptureId = showcase?.coverCaptureId ?? null;
        const heroUsesAsCover = showcase?.heroUsesAsCover ?? false;
        const dailyRotation = showcase?.dailyRotation ?? false;
        const heroCaptionOverride = showcase?.heroCaptionOverride ?? null;

        const referencedIds = new Set<string>(
            configuredSlots.map((slot) => slot.captureId),
        );
        if (coverCaptureId) referencedIds.add(coverCaptureId);
        if (heroUsesAsCover && !coverCaptureId && configuredSlots[0]) {
            referencedIds.add(configuredSlots[0].captureId);
        }

        const captures =
            referencedIds.size > 0
                ? await this.captureRepository.find({
                      where: {
                          id: In([...referencedIds]),
                          processingStatus: CaptureProcessingStatus.READY,
                      },
                  })
                : [];
        const visibleIds = await this.hydrationHelper.visibleCaptureIds(
            captures,
            viewerUserId,
        );
        const visibleCaptures = captures.filter((capture) =>
            visibleIds.has(capture.id),
        );
        const captureById = new Map(
            visibleCaptures.map((capture) => [capture.id, capture]),
        );

        // Slots whose capture was deleted or is not visible simply disappear.
        let slots: ShowcaseSlotData[] = configuredSlots.filter((slot) =>
            captureById.has(slot.captureId),
        );
        if (dailyRotation && isSupporter) {
            slots = rotateSlots(
                slots,
                showcaseRotationOffset(new Date(), slots.length),
            );
        }

        const pinnedCaptureIds = new Set(slots.map((slot) => slot.captureId));
        const allOwnedByTarget = visibleCaptures.every(
            (capture) => capture.profileUserId === targetUserId,
        );
        const hydrated = await this.hydrationHelper.hydrateMany(
            visibleCaptures,
            {
                viewerUserId,
                pinnedCaptureIds,
                ...(allOwnedByTarget
                    ? {
                          supporterUserIds: isSupporter
                              ? new Set([targetUserId])
                              : new Set<string>(),
                      }
                    : {}),
            },
        );

        const resolvedCover =
            (coverCaptureId ? hydrated.get(coverCaptureId) : undefined) ??
            (heroUsesAsCover && slots[0]
                ? hydrated.get(slots[0].captureId)
                : undefined) ??
            null;

        return {
            profileUserId: targetUserId,
            layout,
            slots: slots.flatMap((slot, position) => {
                const capture = hydrated.get(slot.captureId);
                if (!capture) return [];
                return [
                    {
                        position,
                        capture,
                        crop:
                            slot.crop ??
                            captureById.get(slot.captureId)?.crop ??
                            null,
                    },
                ];
            }),
            coverCapture: resolvedCover,
            heroUsesAsCover,
            dailyRotation,
            heroCaptionOverride,
            isSupporter,
        };
    }

    /**
     * Lightweight cover capture for profile read endpoints. Mirrors `getShowcase`'s cover
     * resolution but only reads the columns needed to render the banner, skipping hydration.
     */
    async findCoverCapturesForProfiles(
        userIds: string[],
        viewerUserId: string | undefined,
        supporterUserIds: ReadonlySet<string>,
    ): Promise<Map<string, ProfileCoverCaptureResponseDto>> {
        const covers = new Map<string, ProfileCoverCaptureResponseDto>();
        const uniqueUserIds = [...new Set(userIds)];
        if (uniqueUserIds.length === 0) return covers;

        const showcases = await this.showcaseRepository.find({
            where: { profileUserId: In(uniqueUserIds) },
        });

        const referencedIds = new Set<string>();
        for (const showcase of showcases) {
            if (showcase.coverCaptureId) {
                referencedIds.add(showcase.coverCaptureId);
            }
            if (showcase.heroUsesAsCover) {
                for (const slot of showcase.slots ?? []) {
                    referencedIds.add(slot.captureId);
                }
            }
        }
        if (referencedIds.size === 0) return covers;

        const captures = await this.captureRepository.find({
            where: {
                id: In([...referencedIds]),
                processingStatus: CaptureProcessingStatus.READY,
            },
            select: {
                id: true,
                profileUserId: true,
                gameId: true,
                storageKey: true,
                previewStorageKey: true,
                crop: true,
                playtimeMinutesAtCapture: true,
                visibility: true,
            },
        });
        const visibleIds = await this.hydrationHelper.visibleCaptureIds(
            captures,
            viewerUserId,
        );
        const visibleById = new Map(
            captures
                .filter((capture) => visibleIds.has(capture.id))
                .map((capture) => [capture.id, capture]),
        );

        const winningByUser = new Map<string, Capture>();
        for (const showcase of showcases) {
            const coverCaptureId = showcase.coverCaptureId ?? null;
            const heroUsesAsCover = showcase.heroUsesAsCover ?? false;
            const dailyRotation = showcase.dailyRotation ?? false;

            let cover = coverCaptureId
                ? visibleById.get(coverCaptureId)
                : undefined;
            if (!cover && heroUsesAsCover) {
                // Deleted or hidden slots disappear, exactly like `getShowcase`.
                let visibleSlots = (showcase.slots ?? []).filter((slot) =>
                    visibleById.has(slot.captureId),
                );
                if (
                    dailyRotation &&
                    supporterUserIds.has(showcase.profileUserId)
                ) {
                    visibleSlots = rotateSlots(
                        visibleSlots,
                        showcaseRotationOffset(new Date(), visibleSlots.length),
                    );
                }
                cover = visibleSlots[0]
                    ? visibleById.get(visibleSlots[0].captureId)
                    : undefined;
            }
            if (cover && cover.storageKey) {
                winningByUser.set(showcase.profileUserId, cover);
            }
        }
        if (winningByUser.size === 0) return covers;

        const gameIds = [
            ...new Set(
                [...winningByUser.values()]
                    .map((capture) => capture.gameId)
                    .filter((gameId): gameId is number => gameId != null),
            ),
        ];
        const games =
            gameIds.length > 0
                ? await this.gameRepository.find({
                      where: { id: In(gameIds) },
                      select: { id: true, name: true },
                  })
                : [];
        const gameById = new Map(games.map((game) => [Number(game.id), game]));

        for (const [userId, capture] of winningByUser) {
            const game =
                capture.gameId != null
                    ? gameById.get(Number(capture.gameId))
                    : undefined;
            covers.set(userId, {
                id: capture.id,
                imageUrl: capture.storageKey!,
                previewImageUrl: capture.previewStorageKey ?? null,
                crop: (capture.crop ?? null) as CaptureCropDto | null,
                game: game ? { id: Number(game.id), name: game.name } : null,
                playtimeMinutesAtCapture:
                    capture.playtimeMinutesAtCapture ?? null,
            });
        }
        return covers;
    }

    /** Single-profile counterpart of `findCoverCapturesForProfiles`. */
    async findCoverCaptureForProfile(
        userId: string,
        viewerUserId: string | undefined,
        isSupporter: boolean,
    ): Promise<ProfileCoverCaptureResponseDto | null> {
        const covers = await this.findCoverCapturesForProfiles(
            [userId],
            viewerUserId,
            isSupporter ? new Set([userId]) : new Set<string>(),
        );
        return covers.get(userId) ?? null;
    }

    async updateShowcase(
        userId: string,
        dto: UpdateShowcaseDto,
    ): Promise<CaptureShowcaseResponseDto> {
        if (dto.slots.length > CAPTURE_MAX_SHOWCASE_SLOTS) {
            throw new BadRequestException(
                `A showcase holds at most ${CAPTURE_MAX_SHOWCASE_SLOTS} captures.`,
            );
        }

        const slots: ShowcaseSlotData[] = [];
        const seenCaptureIds = new Set<string>();
        for (const slot of dto.slots) {
            if (seenCaptureIds.has(slot.captureId)) continue;
            seenCaptureIds.add(slot.captureId);
            slots.push({
                captureId: slot.captureId,
                crop: slot.crop ?? null,
            });
        }

        const requestedCaptureIds = [...seenCaptureIds];
        if (dto.coverCaptureId && !seenCaptureIds.has(dto.coverCaptureId)) {
            requestedCaptureIds.push(dto.coverCaptureId);
        }

        const [isSupporter, existing, loadedCaptures] = await Promise.all([
            this.billingService.isSupporter(userId),
            this.showcaseRepository.findOneBy({ profileUserId: userId }),
            requestedCaptureIds.length > 0
                ? this.captureRepository.find({
                      where: {
                          id: In(requestedCaptureIds),
                          processingStatus: CaptureProcessingStatus.READY,
                      },
                  })
                : Promise.resolve([]),
        ]);

        if (dto.layout === ShowcaseLayout.COLLAGE && !isSupporter) {
            throw new ForbiddenException(
                "Collage showcase layout requires GameNode Supporter.",
            );
        }
        if (dto.dailyRotation === true && !isSupporter) {
            throw new ForbiddenException(
                "Daily showcase rotation requires GameNode Supporter.",
            );
        }

        const ownedCaptures = new Map(
            loadedCaptures.map((capture) => [capture.id, capture]),
        );
        for (const captureId of seenCaptureIds) {
            const capture = ownedCaptures.get(captureId);
            if (!capture || capture.profileUserId !== userId) {
                throw new BadRequestException(
                    "One or more captures do not belong to this user.",
                );
            }
        }

        if (dto.coverCaptureId) {
            const cover = ownedCaptures.get(dto.coverCaptureId);
            if (!cover || cover.profileUserId !== userId) {
                throw new BadRequestException(
                    "Cover capture does not belong to this user.",
                );
            }
        }

        const heroUsesAsCover =
            dto.heroUsesAsCover ?? existing?.heroUsesAsCover ?? false;
        let coverCaptureId: string | null =
            dto.coverCaptureId !== undefined
                ? dto.coverCaptureId
                : (existing?.coverCaptureId ?? null);
        if (heroUsesAsCover && slots[0]) {
            coverCaptureId = slots[0].captureId;
        }

        const showcase =
            existing ??
            this.showcaseRepository.create({
                profileUserId: userId,
                slots: [],
                heroUsesAsCover: false,
                dailyRotation: false,
                heroCaptionOverride: null,
            });
        showcase.layout = dto.layout;
        showcase.slots = slots;
        showcase.coverCaptureId = coverCaptureId;
        showcase.heroUsesAsCover = heroUsesAsCover;
        showcase.dailyRotation =
            dto.dailyRotation ?? existing?.dailyRotation ?? false;
        showcase.heroCaptionOverride =
            dto.heroCaptionOverride !== undefined
                ? dto.heroCaptionOverride
                : (existing?.heroCaptionOverride ?? null);

        // A slot crop is also written to the capture, so gallery and preview renders agree.
        // Only the crop is written: the loaded rows can be stale by now.
        const capturesToUpdate: Capture[] = [];
        for (const slot of slots) {
            if (!slot.crop) continue;
            const capture = ownedCaptures.get(slot.captureId);
            if (!capture) continue;
            capture.crop = slot.crop;
            capturesToUpdate.push(capture);
        }

        await Promise.all([
            ...capturesToUpdate.map(({ id, crop }) =>
                this.captureRepository.update(
                    { id, profileUserId: userId },
                    { crop },
                ),
            ),
            this.showcaseRepository.save(showcase),
        ]);

        // Load cover if it was carried over from `existing` and not among the submitted captures.
        if (coverCaptureId && !ownedCaptures.has(coverCaptureId)) {
            const existingCover = await this.captureRepository.findOneBy({
                id: coverCaptureId,
            });
            if (existingCover)
                ownedCaptures.set(existingCover.id, existingCover);
        }

        return this.buildShowcaseResponse(
            userId,
            showcase,
            isSupporter,
            ownedCaptures,
            userId,
        );
    }

    async setCoverCapture(
        userId: string,
        captureId: string,
    ): Promise<CaptureShowcaseResponseDto> {
        const [capture, existing, isSupporter] = await Promise.all([
            this.captureRepository.findOneBy({ id: captureId }),
            this.showcaseRepository.findOneBy({ profileUserId: userId }),
            this.billingService.isSupporter(userId),
        ]);
        if (
            !capture ||
            capture.processingStatus !== CaptureProcessingStatus.READY
        ) {
            throw new NotFoundException("Capture not found.");
        }
        if (capture.profileUserId !== userId) {
            throw new ForbiddenException(
                "You can only use your own captures as the showcase cover.",
            );
        }

        const showcase =
            existing ??
            this.showcaseRepository.create({
                profileUserId: userId,
                slots: [],
                heroUsesAsCover: false,
                dailyRotation: false,
                heroCaptionOverride: null,
            });
        showcase.coverCaptureId = captureId;

        const slotCaptureIds = (showcase.slots ?? [])
            .map((slot) => slot.captureId)
            .filter((id) => id !== captureId);
        const [, slotCaptures] = await Promise.all([
            this.showcaseRepository.save(showcase),
            slotCaptureIds.length > 0
                ? this.captureRepository.find({
                      where: {
                          id: In(slotCaptureIds),
                          processingStatus: CaptureProcessingStatus.READY,
                      },
                  })
                : Promise.resolve([]),
        ]);

        const captureById = new Map<string, Capture>([[capture.id, capture]]);
        for (const slotCapture of slotCaptures) {
            captureById.set(slotCapture.id, slotCapture);
        }

        return this.buildShowcaseResponse(
            userId,
            showcase,
            isSupporter,
            captureById,
            userId,
        );
    }

    async applyPaletteAccent(
        userId: string,
        dto: ApplyPaletteAccentDto,
    ): Promise<{ accentColor: string }> {
        const isSupporter = await this.billingService.isSupporter(userId);
        if (!isSupporter) {
            throw new ForbiddenException(
                "Applying an extracted color as profile accent requires GameNode Supporter.",
            );
        }
        if (!HEX_COLOR.test(dto.hexColor)) {
            throw new BadRequestException(ACCENT_PATTERN_MESSAGE);
        }

        // Palette extraction emits uppercase colors; store the same normalized value.
        const accentColor = dto.hexColor.toUpperCase();
        await this.supporterPreferencesService.update(userId, {
            accentColor,
            showSupporterTheme: true,
        });

        return { accentColor };
    }

    private async buildShowcaseResponse(
        targetUserId: string,
        showcase: CaptureShowcase,
        isSupporter: boolean,
        captureById: Map<string, Capture>,
        viewerUserId?: string,
    ): Promise<CaptureShowcaseResponseDto> {
        const configuredSlots = showcase.slots ?? [];
        const coverCaptureId = showcase.coverCaptureId ?? null;
        const heroUsesAsCover = showcase.heroUsesAsCover ?? false;
        const dailyRotation = showcase.dailyRotation ?? false;
        const heroCaptionOverride = showcase.heroCaptionOverride ?? null;

        let slots: ShowcaseSlotData[] = configuredSlots.filter((slot) =>
            captureById.has(slot.captureId),
        );
        if (dailyRotation && isSupporter) {
            slots = rotateSlots(
                slots,
                showcaseRotationOffset(new Date(), slots.length),
            );
        }

        const capturesToHydrate: Capture[] = [];
        const seen = new Set<string>();
        for (const slot of slots) {
            const capture = captureById.get(slot.captureId);
            if (capture && !seen.has(capture.id)) {
                seen.add(capture.id);
                capturesToHydrate.push(capture);
            }
        }
        if (coverCaptureId) {
            const cover = captureById.get(coverCaptureId);
            if (cover && !seen.has(cover.id)) {
                seen.add(cover.id);
                capturesToHydrate.push(cover);
            }
        }

        const pinnedCaptureIds = new Set(slots.map((slot) => slot.captureId));
        const hydrated = await this.hydrationHelper.hydrateMany(
            capturesToHydrate,
            {
                viewerUserId,
                pinnedCaptureIds,
                supporterUserIds: isSupporter
                    ? new Set([targetUserId])
                    : new Set<string>(),
            },
        );

        const resolvedCover =
            (coverCaptureId ? hydrated.get(coverCaptureId) : undefined) ??
            (heroUsesAsCover && slots[0]
                ? hydrated.get(slots[0].captureId)
                : undefined) ??
            null;

        return {
            profileUserId: targetUserId,
            layout: showcase.layout,
            slots: slots.flatMap((slot, position) => {
                const capture = hydrated.get(slot.captureId);
                if (!capture) return [];
                return [
                    {
                        position,
                        capture,
                        crop:
                            slot.crop ??
                            captureById.get(slot.captureId)?.crop ??
                            null,
                    },
                ];
            }),
            coverCapture: resolvedCover,
            heroUsesAsCover,
            dailyRotation,
            heroCaptionOverride,
            isSupporter,
        };
    }
}
