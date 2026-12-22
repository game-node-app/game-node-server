import {
    BadRequestException,
    ForbiddenException,
    NotFoundException,
} from "@nestjs/common";
import {
    CaptureProcessingStatus,
    CaptureVisibility,
    ShowcaseLayout,
} from "./captures.constants";
import { CapturesAlbumsService } from "./captures-albums.service";
import {
    CapturesShowcaseService,
    showcaseRotationOffset,
} from "./captures-showcase.service";
import {
    computeViewerShouldBlur,
    isCaptureVisibleToViewer,
} from "./captures-hydration.util";
import { CaptureAlbum } from "./entities/capture-album.entity";
import { CaptureAlbumItem } from "./entities/capture-album-item.entity";
import { ContentTranslationSourceType } from "../translation/translation.registry";

let captureSequence = 0;

function captureFixture(overrides: Record<string, unknown> = {}) {
    captureSequence++;
    const id = (overrides.id as string) ?? `capture-${captureSequence}`;
    const createdAt = new Date(Date.UTC(2023, 0, 1, 12));
    return {
        id,
        profileUserId: "owner",
        gameId: 10,
        gameName: "Hollow Knight",
        visibility: CaptureVisibility.PUBLIC,
        processingStatus: CaptureProcessingStatus.READY,
        crop: null,
        storageKey: `${id}.webp`,
        previewStorageKey: `${id}-preview.jpg`,
        playtimeMinutesAtCapture: null,
        isSpoiler: false,
        communitySpoilerFlags: 0,
        spoilerThresholdMinutes: null,
        capturedAt: createdAt,
        createdAt,
        updatedAt: createdAt,
        ...overrides,
    };
}

function hydrationFixture(
    options: {
        hiddenIds?: Set<string>;
        following?: boolean;
        followedUserIds?: Set<string>;
    } = {},
) {
    const hydration = {
        isFollowing: jest.fn(async () => options.following ?? false),
        resolveViewerContext: jest.fn(
            async (
                viewerUserId: string | undefined,
                ownerUserIds: string[],
            ) => ({
                viewerUserId,
                followedUserIds: new Set(
                    ownerUserIds.filter(
                        (ownerId) =>
                            ownerId !== viewerUserId &&
                            (options.followedUserIds?.has(ownerId) ??
                                options.following ??
                                false),
                    ),
                ),
            }),
        ),
        visibleCaptureIds: jest.fn(async (captures: any[]) => {
            const hidden = options.hiddenIds ?? new Set<string>();
            return new Set(
                captures
                    .filter((capture) => !hidden.has(capture.id))
                    .map((capture) => capture.id),
            );
        }),
        hydrateMany: jest.fn(
            async (captures: any[], hydrationOptions: any = {}) => {
                const result = new Map<string, any>();
                for (const capture of captures) {
                    result.set(capture.id, {
                        id: capture.id,
                        profileUserId: capture.profileUserId,
                        gameId: capture.gameId,
                        storageKey: capture.storageKey,
                        crop: capture.crop ?? null,
                        isPinnedInShowcase:
                            hydrationOptions.pinnedCaptureIds?.has(
                                capture.id,
                            ) ?? false,
                        game:
                            capture.gameId != null
                                ? {
                                      id: capture.gameId,
                                      name: capture.gameName ?? "Game",
                                      coverUrl: null,
                                  }
                                : null,
                    });
                }
                return result;
            },
        ),
        hydrateOne: jest.fn(),
    };
    return hydration;
}

function captureRepositoryFixture(captures: any[]) {
    return {
        find: jest.fn(async ({ where }: any) => {
            const ids: string[] = where?.id?.value ?? [];
            return captures.filter(
                (capture) =>
                    ids.includes(capture.id) &&
                    (!where?.processingStatus ||
                        capture.processingStatus === where.processingStatus),
            );
        }),
        findOneBy: jest.fn(async ({ id }: any) => {
            return captures.find((capture) => capture.id === id) ?? null;
        }),
        save: jest.fn(async (value: any) => value),
        update: jest.fn(async (_where: any, _changes: any) => ({ affected: 1 })),
    };
}

function showcaseRepositoryFixture(initial: any = null) {
    let row = initial;
    return {
        get row() {
            return row;
        },
        find: jest.fn(async ({ where }: any = {}) => {
            const ids: unknown[] = where?.profileUserId?.value ?? [];
            const rows = Array.isArray(row) ? row : row ? [row] : [];
            return rows.filter((item) => ids.includes(item.profileUserId));
        }),
        findOneBy: jest.fn(async () =>
            Array.isArray(row) ? (row[0] ?? null) : row,
        ),
        create: jest.fn((value: any) => ({ ...value })),
        save: jest.fn(async (value: any) => {
            if (Array.isArray(row)) {
                const index = row.findIndex(
                    (item) => item.profileUserId === value.profileUserId,
                );
                if (index >= 0) row[index] = { ...row[index], ...value };
                else row.push(value);
                return value;
            }
            row = { ...(row ?? {}), ...value };
            return row;
        }),
    };
}

function gameRepositoryFixture(games: any[]) {
    return {
        find: jest.fn(async ({ where }: any) => {
            const ids: unknown[] = where?.id?.value ?? [];
            return games.filter((game) =>
                ids.some((id) => Number(id) === Number(game.id)),
            );
        }),
    };
}

function showcaseFixture(
    options: {
        supporter?: boolean;
        captures?: any[];
        showcase?: any;
        hiddenIds?: Set<string>;
        games?: any[];
        following?: boolean;
        followedUserIds?: Set<string>;
    } = {},
) {
    const showcaseRepository = showcaseRepositoryFixture(
        options.showcase ?? null,
    );
    const captures = options.captures ?? [];
    const captureRepository = captureRepositoryFixture(captures);
    const derivedGames = new Map<number, string>();
    for (const capture of captures) {
        if (capture.gameId != null) {
            derivedGames.set(
                Number(capture.gameId),
                capture.gameName ?? "Game",
            );
        }
    }
    const gameRepository = gameRepositoryFixture(
        options.games ?? [...derivedGames].map(([id, name]) => ({ id, name })),
    );
    const hydration = hydrationFixture({
        hiddenIds: options.hiddenIds,
        following: options.following,
        followedUserIds: options.followedUserIds,
    });
    const billingService = {
        isSupporter: jest.fn(async () => options.supporter ?? false),
        findSupporterUserIdsIn: jest.fn(async () => new Set<string>()),
    };
    const supporterPreferencesService = {
        update: jest.fn(async (_userId: string, dto: any) => ({
            accentColor: dto.accentColor ?? null,
            showSupporterTheme: dto.showSupporterTheme ?? true,
        })),
    };

    const service = new CapturesShowcaseService(
        showcaseRepository as any,
        captureRepository as any,
        hydration as any,
        billingService as any,
        supporterPreferencesService as any,
        gameRepository as any,
    );

    return {
        service,
        showcaseRepository,
        captureRepository,
        hydration,
        billingService,
        supporterPreferencesService,
        gameRepository,
    };
}

describe("CapturesShowcaseService", () => {
    describe("supporter gates", () => {
        it("rejects the collage layout for free accounts", async () => {
            const { service } = showcaseFixture({ supporter: false });

            await expect(
                service.updateShowcase("owner", {
                    layout: ShowcaseLayout.COLLAGE,
                    slots: [],
                }),
            ).rejects.toThrow(
                "Collage showcase layout requires GameNode Supporter.",
            );
        });

        it("rejects daily rotation for free accounts", async () => {
            const { service } = showcaseFixture({ supporter: false });

            await expect(
                service.updateShowcase("owner", {
                    layout: ShowcaseLayout.MOSAIC,
                    slots: [],
                    dailyRotation: true,
                }),
            ).rejects.toThrow(
                "Daily showcase rotation requires GameNode Supporter.",
            );
        });

        it("allows the ultrawide layout for free accounts", async () => {
            const { service } = showcaseFixture({ supporter: false });

            const result = await service.updateShowcase("owner", {
                layout: ShowcaseLayout.ULTRAWIDE,
                slots: [],
            });

            expect(result.layout).toBe(ShowcaseLayout.ULTRAWIDE);
            expect(result.dailyRotation).toBe(false);
        });

        it("allows collage and daily rotation for supporters", async () => {
            const { service } = showcaseFixture({ supporter: true });

            const result = await service.updateShowcase("owner", {
                layout: ShowcaseLayout.COLLAGE,
                slots: [],
                dailyRotation: true,
            });

            expect(result.layout).toBe(ShowcaseLayout.COLLAGE);
            expect(result.dailyRotation).toBe(true);
        });
    });

    describe("slot validation", () => {
        it("rejects more than seven slots", async () => {
            const { service } = showcaseFixture({ supporter: true });
            const slots = Array.from({ length: 8 }, (_, index) => ({
                captureId: `capture-${index}`,
            }));

            await expect(
                service.updateShowcase("owner", {
                    layout: ShowcaseLayout.MOSAIC,
                    slots,
                }),
            ).rejects.toBeInstanceOf(BadRequestException);
        });

        it("deduplicates repeated capture ids", async () => {
            const owned = captureFixture({ id: "owned" });
            const { service, showcaseRepository } = showcaseFixture({
                supporter: true,
                captures: [owned],
            });

            const result = await service.updateShowcase("owner", {
                layout: ShowcaseLayout.MOSAIC,
                slots: [{ captureId: "owned" }, { captureId: "owned" }],
            });

            const saved = showcaseRepository.save.mock.calls[0][0];
            expect(saved.slots).toHaveLength(1);
            expect(result.slots).toHaveLength(1);
            expect(result.slots[0].capture.isPinnedInShowcase).toBe(true);
        });

        it("rejects captures owned by someone else", async () => {
            const owned = captureFixture({ id: "owned" });
            const foreign = captureFixture({
                id: "foreign",
                profileUserId: "someone-else",
            });
            const { service } = showcaseFixture({
                supporter: true,
                captures: [owned, foreign],
            });

            await expect(
                service.updateShowcase("owner", {
                    layout: ShowcaseLayout.MOSAIC,
                    slots: [{ captureId: "owned" }, { captureId: "foreign" }],
                }),
            ).rejects.toThrow(
                "One or more captures do not belong to this user.",
            );
        });

        it("rejects a cover capture owned by someone else", async () => {
            const foreign = captureFixture({
                id: "foreign",
                profileUserId: "someone-else",
            });
            const { service } = showcaseFixture({
                supporter: true,
                captures: [foreign],
            });

            await expect(
                service.updateShowcase("owner", {
                    layout: ShowcaseLayout.MOSAIC,
                    slots: [],
                    coverCaptureId: "foreign",
                }),
            ).rejects.toThrow("Cover capture does not belong to this user.");
        });

        it("stores per-slot crops on the slot and the capture", async () => {
            const owned = captureFixture({ id: "owned" });
            const { service, captureRepository, showcaseRepository } =
                showcaseFixture({
                    supporter: true,
                    captures: [owned],
                });
            const crop = {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
                zoom: 1,
                aspect: "16:9",
            };

            await service.updateShowcase("owner", {
                layout: ShowcaseLayout.PANORAMA,
                slots: [{ captureId: "owned", crop: crop as any }],
            });

            expect(captureRepository.save).not.toHaveBeenCalled();
            expect(captureRepository.update.mock.calls).toEqual([
                [{ id: "owned", profileUserId: "owner" }, { crop }],
            ]);
            expect(
                showcaseRepository.save.mock.calls[0][0].slots[0].crop,
            ).toEqual(crop);
        });

        it("accepts a cover capture that is not one of the slots", async () => {
            const pinned = captureFixture({ id: "pinned" });
            const coverOnly = captureFixture({ id: "cover-only" });
            const { service, showcaseRepository } = showcaseFixture({
                supporter: true,
                captures: [pinned, coverOnly],
            });

            const result = await service.updateShowcase("owner", {
                layout: ShowcaseLayout.GRID,
                slots: [{ captureId: "pinned" }],
                coverCaptureId: "cover-only",
            });

            expect(
                showcaseRepository.save.mock.calls[0][0].coverCaptureId,
            ).toBe("cover-only");
            expect(result.coverCapture?.id).toBe("cover-only");
            expect(result.slots).toHaveLength(1);
        });

        it("uses the first slot as the cover when heroUsesAsCover is set", async () => {
            const first = captureFixture({ id: "first" });
            const second = captureFixture({ id: "second" });
            const { service, showcaseRepository } = showcaseFixture({
                supporter: true,
                captures: [first, second],
            });

            await service.updateShowcase("owner", {
                layout: ShowcaseLayout.FILM,
                slots: [{ captureId: "first" }, { captureId: "second" }],
                coverCaptureId: "second",
                heroUsesAsCover: true,
            });

            expect(
                showcaseRepository.save.mock.calls[0][0].coverCaptureId,
            ).toBe("first");
        });
    });

    describe("setCoverCapture", () => {
        it("rejects captures owned by someone else", async () => {
            const foreign = captureFixture({
                id: "foreign",
                profileUserId: "someone-else",
            });
            const { service } = showcaseFixture({ captures: [foreign] });

            await expect(
                service.setCoverCapture("owner", "foreign"),
            ).rejects.toBeInstanceOf(ForbiddenException);
        });

        it("rejects missing captures", async () => {
            const { service } = showcaseFixture();

            await expect(
                service.setCoverCapture("owner", "missing"),
            ).rejects.toBeInstanceOf(NotFoundException);
        });

        it("creates or updates the showcase cover and returns it", async () => {
            const owned = captureFixture({ id: "owned" });
            const { service, showcaseRepository } = showcaseFixture({
                captures: [owned],
            });

            const result = await service.setCoverCapture("owner", "owned");

            expect(showcaseRepository.save).toHaveBeenCalled();
            expect(
                showcaseRepository.save.mock.calls[0][0].coverCaptureId,
            ).toBe("owned");
            expect(result.coverCapture?.id).toBe("owned");
        });
    });

    describe("applyPaletteAccent", () => {
        it("rejects free accounts without touching preferences", async () => {
            const { service, supporterPreferencesService } = showcaseFixture({
                supporter: false,
            });

            await expect(
                service.applyPaletteAccent("owner", { hexColor: "#3A7BD5" }),
            ).rejects.toThrow(
                "Applying an extracted color as profile accent requires GameNode Supporter.",
            );
            expect(supporterPreferencesService.update).not.toHaveBeenCalled();
        });

        it("normalizes the color and enables the supporter theme", async () => {
            const { service, supporterPreferencesService } = showcaseFixture({
                supporter: true,
            });

            const result = await service.applyPaletteAccent("owner", {
                hexColor: "#3a7bd5",
            });

            expect(result).toEqual({ accentColor: "#3A7BD5" });
            expect(supporterPreferencesService.update).toHaveBeenCalledWith(
                "owner",
                { accentColor: "#3A7BD5", showSupporterTheme: true },
            );
        });

        it("rejects malformed colors", async () => {
            const { service } = showcaseFixture({ supporter: true });

            await expect(
                service.applyPaletteAccent("owner", { hexColor: "#3A7BD" }),
            ).rejects.toBeInstanceOf(BadRequestException);
        });
    });

    describe("daily rotation", () => {
        it("rotates by the UTC date while preserving every slot", async () => {
            jest.useFakeTimers();
            jest.setSystemTime(new Date("2026-03-15T12:00:00.000Z"));
            try {
                const captures = ["one", "two", "three"].map((id) =>
                    captureFixture({ id }),
                );
                const { service } = showcaseFixture({
                    supporter: true,
                    captures,
                    showcase: {
                        profileUserId: "owner",
                        layout: ShowcaseLayout.GRID,
                        slots: captures.map((capture) => ({
                            captureId: capture.id,
                            crop: null,
                        })),
                        coverCaptureId: null,
                        heroUsesAsCover: false,
                        dailyRotation: true,
                        heroCaptionOverride: null,
                    },
                });

                const offset = showcaseRotationOffset(new Date(), 3);
                const result = await service.getShowcase("owner", "visitor");

                expect(offset).toBeGreaterThanOrEqual(0);
                expect(offset).toBeLessThan(3);
                expect(result.slots).toHaveLength(3);
                expect(result.slots[0].capture.id).toBe(captures[offset].id);
                expect(
                    new Set(result.slots.map((slot) => slot.capture.id)),
                ).toEqual(new Set(captures.map((capture) => capture.id)));
            } finally {
                jest.useRealTimers();
            }
        });

        it("keeps the configured order for free accounts", async () => {
            const captures = ["one", "two", "three"].map((id) =>
                captureFixture({ id }),
            );
            const { service } = showcaseFixture({
                supporter: false,
                captures,
                showcase: {
                    profileUserId: "owner",
                    layout: ShowcaseLayout.GRID,
                    slots: captures.map((capture) => ({
                        captureId: capture.id,
                        crop: null,
                    })),
                    coverCaptureId: null,
                    heroUsesAsCover: false,
                    dailyRotation: true,
                    heroCaptionOverride: null,
                },
            });

            const result = await service.getShowcase("owner", "visitor");

            expect(result.slots.map((slot) => slot.capture.id)).toEqual([
                "one",
                "two",
                "three",
            ]);
        });
    });

    describe("visibility", () => {
        it("drops slots the viewer may not see", async () => {
            const visible = captureFixture({ id: "visible" });
            const hidden = captureFixture({
                id: "hidden",
                visibility: CaptureVisibility.PRIVATE,
            });
            const { service } = showcaseFixture({
                supporter: true,
                captures: [visible, hidden],
                hiddenIds: new Set(["hidden"]),
                showcase: {
                    profileUserId: "owner",
                    layout: ShowcaseLayout.MOSAIC,
                    slots: [
                        { captureId: "visible", crop: null },
                        { captureId: "hidden", crop: null },
                    ],
                    coverCaptureId: "hidden",
                    heroUsesAsCover: false,
                    dailyRotation: false,
                    heroCaptionOverride: null,
                },
            });

            const result = await service.getShowcase("owner", "visitor");

            expect(result.slots.map((slot) => slot.capture.id)).toEqual([
                "visible",
            ]);
            expect(result.coverCapture).toBeNull();
        });

        it("returns the default empty showcase when no row exists", async () => {
            const { service } = showcaseFixture();

            const result = await service.getShowcase("owner", "visitor");

            expect(result).toMatchObject({
                profileUserId: "owner",
                layout: ShowcaseLayout.MOSAIC,
                slots: [],
                coverCapture: null,
                heroUsesAsCover: false,
                dailyRotation: false,
                heroCaptionOverride: null,
            });
        });
    });

    describe("findCoverCapturesForProfiles", () => {
        const crop = {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            zoom: 1,
            aspect: "16:9",
        };

        function showcaseOf(overrides: Record<string, unknown> = {}) {
            return {
                profileUserId: "owner",
                layout: ShowcaseLayout.MOSAIC,
                slots: [],
                coverCaptureId: null,
                heroUsesAsCover: false,
                dailyRotation: false,
                heroCaptionOverride: null,
                ...overrides,
            };
        }

        it("resolves the pinned cover capture with game, crop and playtime", async () => {
            const cover = captureFixture({
                id: "cover",
                crop,
                previewStorageKey: "cover-preview.jpg",
                playtimeMinutesAtCapture: 512,
            });
            const { service } = showcaseFixture({
                captures: [cover],
                games: [{ id: 10, name: "Hollow Knight" }],
                showcase: showcaseOf({ coverCaptureId: "cover" }),
            });

            const covers = await service.findCoverCapturesForProfiles(
                ["owner"],
                "visitor",
                new Set(),
            );

            expect(covers.get("owner")).toEqual({
                id: "cover",
                imageUrl: "cover.webp",
                previewImageUrl: "cover-preview.jpg",
                crop,
                game: { id: 10, name: "Hollow Knight" },
                playtimeMinutesAtCapture: 512,
            });
        });

        it.each([
            ["private", CaptureVisibility.PRIVATE],
            ["followers-only", CaptureVisibility.FOLLOWERS],
        ])(
            "omits a %s cover the viewer may not see",
            async (_label, visibility) => {
                const cover = captureFixture({ id: "cover", visibility });
                const showcase = showcaseOf({ coverCaptureId: "cover" });

                const stranger = showcaseFixture({
                    captures: [cover],
                    showcase,
                    hiddenIds: new Set(["cover"]),
                });
                await expect(
                    stranger.service.findCoverCapturesForProfiles(
                        ["owner"],
                        "visitor",
                        new Set(),
                    ),
                ).resolves.toEqual(new Map());

                const owner = showcaseFixture({ captures: [cover], showcase });
                const ownerCovers =
                    await owner.service.findCoverCapturesForProfiles(
                        ["owner"],
                        "owner",
                        new Set(),
                    );
                expect(ownerCovers.get("owner")?.id).toBe("cover");

                const follower = showcaseFixture({
                    captures: [cover],
                    showcase,
                    followedUserIds: new Set(["owner"]),
                });
                const followerCovers =
                    await follower.service.findCoverCapturesForProfiles(
                        ["owner"],
                        "follower",
                        new Set(),
                    );
                expect(followerCovers.get("owner")?.id).toBe("cover");
            },
        );

        it("falls back to the first hero slot when heroUsesAsCover is set", async () => {
            const first = captureFixture({ id: "first" });
            const second = captureFixture({ id: "second" });
            const { service } = showcaseFixture({
                captures: [first, second],
                showcase: showcaseOf({
                    slots: [{ captureId: "first" }, { captureId: "second" }],
                    heroUsesAsCover: true,
                }),
            });

            const covers = await service.findCoverCapturesForProfiles(
                ["owner"],
                "visitor",
                new Set(),
            );

            expect(covers.get("owner")?.id).toBe("first");
        });

        it("rotates the hero fallback daily for supporters", async () => {
            jest.useFakeTimers();
            jest.setSystemTime(new Date("2026-03-15T12:00:00.000Z"));
            try {
                const captures = ["one", "two", "three"].map((id) =>
                    captureFixture({ id }),
                );
                const { service } = showcaseFixture({
                    supporter: true,
                    captures,
                    showcase: showcaseOf({
                        slots: captures.map((capture) => ({
                            captureId: capture.id,
                        })),
                        heroUsesAsCover: true,
                        dailyRotation: true,
                    }),
                });

                const offset = showcaseRotationOffset(new Date(), 3);
                const covers = await service.findCoverCapturesForProfiles(
                    ["owner"],
                    "visitor",
                    new Set(["owner"]),
                );

                expect(covers.get("owner")?.id).toBe(captures[offset].id);
            } finally {
                jest.useRealTimers();
            }
        });

        it("ignores captures that are not READY", async () => {
            const pending = captureFixture({
                id: "pending",
                processingStatus: CaptureProcessingStatus.PROCESSING,
                storageKey: null,
            });
            const { service } = showcaseFixture({
                captures: [pending],
                showcase: showcaseOf({ coverCaptureId: "pending" }),
            });

            const covers = await service.findCoverCapturesForProfiles(
                ["owner"],
                "owner",
                new Set(),
            );

            expect(covers.size).toBe(0);
        });

        it("resolves a batch for multiple users and skips empty ones", async () => {
            const first = captureFixture({
                id: "a",
                profileUserId: "user-a",
            });
            const second = captureFixture({
                id: "b",
                profileUserId: "user-b",
                gameId: 20,
                gameName: "Celeste",
            });
            const { service } = showcaseFixture({
                captures: [first, second],
                games: [
                    { id: 10, name: "Hollow Knight" },
                    { id: 20, name: "Celeste" },
                ],
                showcase: [
                    showcaseOf({
                        profileUserId: "user-a",
                        coverCaptureId: "a",
                    }),
                    showcaseOf({
                        profileUserId: "user-b",
                        coverCaptureId: "b",
                    }),
                    showcaseOf({ profileUserId: "user-c" }),
                ],
            });

            const covers = await service.findCoverCapturesForProfiles(
                ["user-a", "user-a", "user-b", "user-c"],
                undefined,
                new Set(),
            );

            expect([...covers.keys()].sort()).toEqual(["user-a", "user-b"]);
            expect(covers.get("user-a")?.game?.name).toBe("Hollow Knight");
            expect(covers.get("user-b")?.game?.name).toBe("Celeste");
        });

        it("returns an empty map when no users or no showcases reference captures", async () => {
            const { service } = showcaseFixture();

            await expect(
                service.findCoverCapturesForProfiles([], undefined, new Set()),
            ).resolves.toEqual(new Map());
            await expect(
                service.findCoverCapturesForProfiles(
                    ["owner"],
                    undefined,
                    new Set(),
                ),
            ).resolves.toEqual(new Map());
        });
    });
});

function albumFixture(overrides: Record<string, unknown> = {}) {
    const createdAt = new Date(Date.UTC(2024, 0, 1));
    return {
        id: "album-1",
        profileUserId: "owner",
        title: "Journey",
        intro: null,
        visibility: CaptureVisibility.PUBLIC,
        createdAt,
        updatedAt: createdAt,
        ...overrides,
    };
}

function itemFixture(overrides: Record<string, unknown> = {}) {
    return {
        id: "item-1",
        albumId: "album-1",
        captureId: "capture-1",
        position: 0,
        chapterTitle: null,
        narrativeText: null,
        createdAt: new Date(Date.UTC(2024, 0, 1)),
        ...overrides,
    };
}

function itemRepositoryFixture(
    initial: any[],
    resolveCapture: (captureId: string) => any,
) {
    const items = [...initial];
    let nextId = items.length + 1;
    return {
        items,
        find: jest.fn(async ({ where, order }: any = {}) => {
            let result = items.filter(
                (item) => !where?.albumId || item.albumId === where.albumId,
            );
            if (order?.position === "ASC") {
                result = [...result].sort(
                    (left, right) => left.position - right.position,
                );
            }
            for (const item of result) {
                item.capture = item.capture ?? resolveCapture(item.captureId);
            }
            return result;
        }),
        findOneBy: jest.fn(async (where: any) => {
            return (
                items.find((item) =>
                    Object.entries(where).every(
                        ([key, value]) => item[key] === value,
                    ),
                ) ?? null
            );
        }),
        create: jest.fn((value: any) => ({
            id: `item-${nextId++}`,
            createdAt: new Date(Date.UTC(2024, 0, 1)),
            chapterTitle: null,
            narrativeText: null,
            ...value,
            capture: resolveCapture(value.captureId),
        })),
        save: jest.fn(async (value: any) => {
            const list = Array.isArray(value) ? value : [value];
            for (const item of list) {
                if (!items.includes(item)) items.push(item);
            }
            return value;
        }),
        delete: jest.fn(async (where: any) => {
            for (let index = items.length - 1; index >= 0; index--) {
                const matches = Object.entries(where).every(
                    ([key, value]) => items[index][key] === value,
                );
                if (matches) items.splice(index, 1);
            }
        }),
        createQueryBuilder: jest.fn(() => {
            let params: { albumId?: string; position?: number } = {};
            const builder: any = {
                update: jest.fn(() => builder),
                set: jest.fn(() => builder),
                where: jest.fn((_sql: string, p: any) => {
                    params = p ?? {};
                    return builder;
                }),
                execute: jest.fn(async () => {
                    for (const item of items) {
                        if (
                            item.albumId === params.albumId &&
                            item.position > (params.position ?? -1)
                        ) {
                            item.position -= 1;
                        }
                    }
                    return { affected: 1 };
                }),
            };
            return builder;
        }),
    };
}

function albumRepositoryFixture(initial: any[], itemRepository: any) {
    const albums = [...initial];
    let nextId = albums.length + 1;
    const repository: any = {
        albums,
        find: jest.fn(async ({ where }: any = {}) => {
            let result = albums;
            if (where?.id?.value) {
                const ids: string[] = where.id.value;
                result = result.filter((album) => ids.includes(album.id));
            }
            return result.filter(
                (album) =>
                    !where?.profileUserId ||
                    album.profileUserId === where.profileUserId,
            );
        }),
        findOneBy: jest.fn(async (where: any) => {
            return albums.find((album) => album.id === where.id) ?? null;
        }),
        count: jest.fn(async ({ where }: any) => {
            return albums.filter(
                (album) => album.profileUserId === where.profileUserId,
            ).length;
        }),
        create: jest.fn((value: any) => ({
            id: `album-${nextId++}`,
            intro: null,
            visibility: CaptureVisibility.PUBLIC,
            createdAt: new Date(Date.UTC(2024, 0, 1)),
            updatedAt: new Date(Date.UTC(2024, 0, 1)),
            ...value,
        })),
        save: jest.fn(async (value: any) => {
            const list = Array.isArray(value) ? value : [value];
            for (const album of list) {
                if (!albums.includes(album)) albums.push(album);
            }
            return value;
        }),
        delete: jest.fn(async ({ id }: any) => {
            const index = albums.findIndex((album) => album.id === id);
            if (index >= 0) albums.splice(index, 1);
        }),
    };
    repository.manager = {
        transaction: jest.fn(async (callback: (manager: any) => unknown) =>
            callback({
                getRepository: (entity: unknown) => {
                    if (entity === CaptureAlbum) return repository;
                    if (entity === CaptureAlbumItem) {
                        return itemRepository;
                    }
                    throw new Error("Unexpected repository");
                },
            }),
        ),
    };
    return repository;
}

function albumsFixture(
    options: {
        supporter?: boolean;
        albums?: any[];
        items?: any[];
        captures?: any[];
        following?: boolean;
        followedUserIds?: Set<string>;
        hiddenIds?: Set<string>;
    } = {},
) {
    const captures = options.captures ?? [];
    const itemRepository = itemRepositoryFixture(
        options.items ?? [],
        (captureId) =>
            captures.find((capture) => capture.id === captureId) ?? null,
    );
    const albumRepository = albumRepositoryFixture(
        options.albums ?? [],
        itemRepository,
    );
    const captureRepository = captureRepositoryFixture(captures);
    const hydration = hydrationFixture({
        following: options.following,
        followedUserIds: options.followedUserIds,
        hiddenIds: options.hiddenIds,
    });
    const billingService = {
        isSupporter: jest.fn(async () => options.supporter ?? false),
    };
    const contentTranslationQueue = {
        enqueue: jest.fn(async () => undefined),
    };
    const service = new CapturesAlbumsService(
        albumRepository as any,
        itemRepository as any,
        captureRepository as any,
        hydration as any,
        billingService as any,
        contentTranslationQueue as any,
    );

    return {
        service,
        albumRepository,
        itemRepository,
        captureRepository,
        hydration,
        billingService,
        contentTranslationQueue,
    };
}

describe("CapturesAlbumsService", () => {
    describe("free album limit", () => {
        it("rejects a fourth album for free accounts", async () => {
            const albums = Array.from({ length: 3 }, (_, index) =>
                albumFixture({ id: `album-${index}` }),
            );
            const { service } = albumsFixture({
                supporter: false,
                albums,
            });

            await expect(
                service.createAlbum("owner", { title: "Fourth" }),
            ).rejects.toThrow(
                "Free accounts can create up to 3 albums. Upgrade to Supporter for unlimited albums.",
            );
        });

        it("allows a fourth album for supporters", async () => {
            const albums = Array.from({ length: 3 }, (_, index) =>
                albumFixture({ id: `album-${index}` }),
            );
            const { service, albumRepository } = albumsFixture({
                supporter: true,
                albums,
            });

            const result = await service.createAlbum("owner", {
                title: "Fourth",
            });

            expect(result.title).toBe("Fourth");
            expect(albumRepository.albums).toHaveLength(4);
        });
    });

    describe("chapter creation and narrative", () => {
        it("creates an album with ordered initial items", async () => {
            const captures = [
                captureFixture({ id: "capture-1" }),
                captureFixture({ id: "capture-2" }),
            ];
            const { service } = albumsFixture({
                supporter: true,
                captures,
            });

            const result = await service.createAlbum("owner", {
                title: "Journey",
                captureIds: ["capture-1", "capture-2"],
            });

            expect(result.items.map((item) => item.captureId)).toEqual([
                "capture-1",
                "capture-2",
            ]);
            expect(result.items.map((item) => item.position)).toEqual([0, 1]);
            expect(result.itemCount).toBe(2);
            expect(result.coverImages).toEqual([
                "capture-1.webp",
                "capture-2.webp",
            ]);
        });

        it("reorders chapters by position and renumbers them", async () => {
            const captures = [
                captureFixture({ id: "capture-1" }),
                captureFixture({ id: "capture-2" }),
                captureFixture({ id: "capture-3" }),
            ];
            const items = [
                itemFixture({
                    id: "item-1",
                    captureId: "capture-1",
                    position: 0,
                }),
                itemFixture({
                    id: "item-2",
                    captureId: "capture-2",
                    position: 1,
                }),
                itemFixture({
                    id: "item-3",
                    captureId: "capture-3",
                    position: 2,
                }),
            ];
            const { service, itemRepository } = albumsFixture({
                supporter: true,
                albums: [albumFixture()],
                items,
                captures,
            });

            const result = await service.updateAlbum("owner", "album-1", {
                items: [
                    { itemId: "item-1", position: 2 },
                    { itemId: "item-2", position: 0 },
                    { itemId: "item-3", position: 1 },
                ],
            });

            const positionById = new Map(
                itemRepository.items.map((item) => [item.id, item.position]),
            );
            expect(positionById.get("item-2")).toBe(0);
            expect(positionById.get("item-3")).toBe(1);
            expect(positionById.get("item-1")).toBe(2);
            expect(result.items.map((item) => item.captureId)).toEqual([
                "capture-2",
                "capture-3",
                "capture-1",
            ]);
        });

        it("edits chapter titles and narrative text without reordering", async () => {
            const captures = [
                captureFixture({ id: "capture-1" }),
                captureFixture({ id: "capture-2" }),
            ];
            const items = [
                itemFixture({
                    id: "item-1",
                    captureId: "capture-1",
                    position: 0,
                }),
                itemFixture({
                    id: "item-2",
                    captureId: "capture-2",
                    position: 1,
                }),
            ];
            const { service, itemRepository } = albumsFixture({
                supporter: true,
                albums: [albumFixture()],
                items,
                captures,
            });

            await service.updateAlbum("owner", "album-1", {
                items: [
                    {
                        itemId: "item-1",
                        chapterTitle: "The fall",
                        narrativeText: "The knight descends.",
                    },
                ],
            });

            const edited = itemRepository.items.find(
                (item) => item.id === "item-1",
            );
            expect(edited).toMatchObject({
                chapterTitle: "The fall",
                narrativeText: "The knight descends.",
                position: 0,
            });
            expect(
                itemRepository.items.find((item) => item.id === "item-2")
                    .position,
            ).toBe(1);
        });

        it("rejects items from a different album", async () => {
            const { service } = albumsFixture({
                supporter: true,
                albums: [albumFixture()],
                items: [],
                captures: [],
            });

            await expect(
                service.updateAlbum("owner", "album-1", {
                    items: [{ itemId: "missing", position: 0 }],
                }),
            ).rejects.toBeInstanceOf(BadRequestException);
        });

        it("appends non-duplicate captures after the last position", async () => {
            const captures = [
                captureFixture({ id: "capture-1" }),
                captureFixture({ id: "capture-2" }),
            ];
            const { service, itemRepository } = albumsFixture({
                supporter: true,
                albums: [albumFixture()],
                items: [
                    itemFixture({
                        id: "item-1",
                        captureId: "capture-1",
                        position: 0,
                    }),
                ],
                captures,
            });

            const result = await service.addAlbumItems("owner", "album-1", {
                captureIds: ["capture-1", "capture-2"],
                chapterTitle: "Chapter II",
            });

            expect(result.itemCount).toBe(2);
            const appended = itemRepository.items.find(
                (item) => item.captureId === "capture-2",
            );
            expect(appended).toMatchObject({
                position: 1,
                chapterTitle: "Chapter II",
            });
        });

        it("rejects appending captures owned by someone else", async () => {
            const foreign = captureFixture({
                id: "capture-foreign",
                profileUserId: "someone-else",
            });
            const { service } = albumsFixture({
                supporter: true,
                albums: [albumFixture()],
                captures: [foreign],
            });

            await expect(
                service.addAlbumItems("owner", "album-1", {
                    captureIds: ["capture-foreign"],
                }),
            ).rejects.toBeInstanceOf(BadRequestException);
        });
    });

    describe("album items", () => {
        it("normalizes positions after removing an item", async () => {
            const captures = [
                captureFixture({ id: "capture-1" }),
                captureFixture({ id: "capture-2" }),
                captureFixture({ id: "capture-3" }),
            ];
            const items = [
                itemFixture({
                    id: "item-1",
                    captureId: "capture-1",
                    position: 0,
                }),
                itemFixture({
                    id: "item-2",
                    captureId: "capture-2",
                    position: 1,
                }),
                itemFixture({
                    id: "item-3",
                    captureId: "capture-3",
                    position: 2,
                }),
            ];
            const { service, itemRepository } = albumsFixture({
                supporter: true,
                albums: [albumFixture()],
                items,
                captures,
            });

            const result = await service.removeAlbumItem(
                "owner",
                "album-1",
                "item-2",
            );

            expect(itemRepository.items.map((item) => item.position)).toEqual([
                0, 1,
            ]);
            expect(result.items.map((item) => item.captureId)).toEqual([
                "capture-1",
                "capture-3",
            ]);
        });

        it("deletes an album only for its owner", async () => {
            const { service, albumRepository } = albumsFixture({
                albums: [albumFixture()],
            });

            await expect(
                service.deleteAlbum("someone-else", "album-1"),
            ).rejects.toBeInstanceOf(ForbiddenException);
            expect(albumRepository.albums).toHaveLength(1);

            await service.deleteAlbum("owner", "album-1");
            expect(albumRepository.albums).toHaveLength(0);
        });
    });

    describe("album visibility", () => {
        const albums = [
            albumFixture({
                id: "public",
                visibility: CaptureVisibility.PUBLIC,
            }),
            albumFixture({
                id: "followers",
                visibility: CaptureVisibility.FOLLOWERS,
            }),
            albumFixture({
                id: "private",
                visibility: CaptureVisibility.PRIVATE,
            }),
        ];

        it("shows every album to its owner", async () => {
            const { service } = albumsFixture({ albums });

            const result = await service.listUserAlbums("owner", "owner");

            expect(result.map((album) => album.id)).toEqual([
                "public",
                "followers",
                "private",
            ]);
        });

        it("shows public and followers albums to followers", async () => {
            const { service } = albumsFixture({
                albums,
                following: true,
            });

            const result = await service.listUserAlbums("owner", "follower");

            expect(result.map((album) => album.id)).toEqual([
                "public",
                "followers",
            ]);
        });

        it("shows only public albums to anonymous visitors", async () => {
            const { service } = albumsFixture({ albums });

            const result = await service.listUserAlbums("owner", undefined);

            expect(result.map((album) => album.id)).toEqual(["public"]);
        });

        it("rejects reading a private album", async () => {
            const { service } = albumsFixture({ albums });

            await expect(
                service.getAlbumDetail("private", "visitor"),
            ).rejects.toBeInstanceOf(ForbiddenException);
        });

        it("rejects a followers album when the viewer does not follow", async () => {
            const { service } = albumsFixture({
                albums,
                following: false,
            });

            await expect(
                service.getAlbumDetail("followers", "visitor"),
            ).rejects.toBeInstanceOf(ForbiddenException);
        });

        it("hides captures the viewer may not see from the album", async () => {
            const captures = [
                captureFixture({ id: "visible" }),
                captureFixture({
                    id: "hidden",
                    visibility: CaptureVisibility.PRIVATE,
                }),
            ];
            const items = [
                itemFixture({
                    id: "item-1",
                    captureId: "visible",
                    position: 0,
                }),
                itemFixture({
                    id: "item-2",
                    captureId: "hidden",
                    position: 1,
                }),
            ];
            const { service } = albumsFixture({
                albums: [albumFixture()],
                items,
                captures,
                hiddenIds: new Set(["hidden"]),
            });

            const result = await service.getAlbumDetail("album-1", "visitor");

            expect(result.itemCount).toBe(1);
            expect(result.items.map((item) => item.captureId)).toEqual([
                "visible",
            ]);
        });
    });

    describe("album summary", () => {
        it("computes cover images, year span and homogeneous game name", async () => {
            const captures = [
                captureFixture({
                    id: "capture-1",
                    capturedAt: new Date(Date.UTC(2020, 4, 1)),
                }),
                captureFixture({
                    id: "capture-2",
                    capturedAt: new Date(Date.UTC(2023, 7, 19)),
                }),
            ];
            const items = [
                itemFixture({
                    id: "item-1",
                    captureId: "capture-1",
                    position: 0,
                }),
                itemFixture({
                    id: "item-2",
                    captureId: "capture-2",
                    position: 1,
                }),
            ];
            const { service } = albumsFixture({
                albums: [albumFixture()],
                items,
                captures,
            });

            const result = await service.getAlbumDetail("album-1", "owner");

            expect(result.coverImages).toEqual([
                "capture-1.webp",
                "capture-2.webp",
            ]);
            expect(result.earliestYear).toBe(2020);
            expect(result.latestYear).toBe(2023);
            expect(result.primaryGameName).toBe("Hollow Knight");
            expect(result.coverCapture?.id).toBe("capture-1");
        });

        it("computes the lowest active spoiler threshold", async () => {
            const captures = [
                captureFixture({
                    id: "capture-1",
                    isSpoiler: true,
                    spoilerThresholdMinutes: 4800,
                }),
                captureFixture({
                    id: "capture-2",
                    isSpoiler: true,
                    spoilerThresholdMinutes: 2400,
                }),
                captureFixture({
                    id: "capture-3",
                    spoilerThresholdMinutes: 600,
                }),
            ];
            const items = captures.map((capture, index) =>
                itemFixture({
                    id: `item-${index + 1}`,
                    captureId: capture.id,
                    position: index,
                }),
            );
            const { service } = albumsFixture({
                albums: [albumFixture()],
                items,
                captures,
            });

            const result = await service.getAlbumDetail("album-1", "owner");

            expect(result.minSpoilerThresholdMinutes).toBe(2400);
        });
    });
});

describe("CapturesAlbumsService translation support", () => {
    function rawVisibilityBuilder(rows: any[]) {
        const builder: any = {};
        for (const method of ["innerJoin", "select", "addSelect", "where"]) {
            builder[method] = jest.fn(() => builder);
        }
        builder.getRawMany = jest.fn(async () => rows);
        return builder;
    }

    it("enqueues the intro translation on album creation", async () => {
        const { service, contentTranslationQueue } = albumsFixture();

        await service.createAlbum("owner", {
            title: "Trip",
            intro: "Our journey",
        });

        expect(contentTranslationQueue.enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.CAPTURE_ALBUM_INTRO,
            "album-1",
        );
    });

    it("enqueues changed intros and narratives, skipping cleared text", async () => {
        const album = albumFixture({ id: "album-1" });
        const capture = captureFixture({ id: "capture-1" });
        const item = itemFixture({
            id: "item-1",
            albumId: "album-1",
            captureId: "capture-1",
        });
        const { service, contentTranslationQueue } = albumsFixture({
            albums: [album],
            items: [item],
            captures: [capture],
        });

        await service.updateAlbum("owner", "album-1", {
            intro: "New intro",
        });
        expect(contentTranslationQueue.enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.CAPTURE_ALBUM_INTRO,
            "album-1",
        );

        contentTranslationQueue.enqueue.mockClear();
        await service.updateAlbum("owner", "album-1", {
            items: [{ itemId: "item-1", narrativeText: "Story" }],
        });
        expect(contentTranslationQueue.enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE,
            "item-1",
        );

        contentTranslationQueue.enqueue.mockClear();
        await service.updateAlbum("owner", "album-1", {
            items: [{ itemId: "item-1", narrativeText: null }],
        });
        expect(contentTranslationQueue.enqueue).not.toHaveBeenCalled();
    });

    it("enqueues narratives set when items are appended", async () => {
        const album = albumFixture({ id: "album-1" });
        const capture = captureFixture({ id: "capture-2" });
        const { service, contentTranslationQueue } = albumsFixture({
            albums: [album],
            captures: [capture],
        });

        await service.addAlbumItems("owner", "album-1", {
            captureIds: ["capture-2"],
            narrativeText: "Narrative",
        });

        expect(contentTranslationQueue.enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE,
            "item-1",
        );
    });

    it("filters albums by visibility", async () => {
        const albums = [
            albumFixture({ id: "public" }),
            albumFixture({
                id: "followers",
                visibility: CaptureVisibility.FOLLOWERS,
            }),
            albumFixture({
                id: "private",
                visibility: CaptureVisibility.PRIVATE,
            }),
        ];
        const ids = ["public", "followers", "private"];
        const anonymous = albumsFixture({ albums });
        const viewer = albumsFixture({ albums });
        const follower = albumsFixture({
            albums,
            followedUserIds: new Set(["owner"]),
        });
        const owner = albumsFixture({ albums });

        await expect(
            anonymous.service.filterVisibleAlbumIds(undefined, ids),
        ).resolves.toEqual(["public"]);
        await expect(
            viewer.service.filterVisibleAlbumIds("visitor", ids),
        ).resolves.toEqual(["public"]);
        await expect(
            follower.service.filterVisibleAlbumIds("visitor", ids),
        ).resolves.toEqual(["public", "followers"]);
        await expect(
            owner.service.filterVisibleAlbumIds("owner", ids),
        ).resolves.toEqual(ids);
    });

    it("filters album items by both album and capture visibility", async () => {
        const rows = [
            {
                id: "visible",
                albumProfileUserId: "owner",
                albumVisibility: CaptureVisibility.PUBLIC,
                captureProfileUserId: "owner",
                captureProcessingStatus: CaptureProcessingStatus.READY,
                captureVisibility: CaptureVisibility.PUBLIC,
            },
            {
                id: "followersCapture",
                albumProfileUserId: "owner",
                albumVisibility: CaptureVisibility.PUBLIC,
                captureProfileUserId: "owner",
                captureProcessingStatus: CaptureProcessingStatus.READY,
                captureVisibility: CaptureVisibility.FOLLOWERS,
            },
            {
                id: "privateCapture",
                albumProfileUserId: "owner",
                albumVisibility: CaptureVisibility.PUBLIC,
                captureProfileUserId: "owner",
                captureProcessingStatus: CaptureProcessingStatus.READY,
                captureVisibility: CaptureVisibility.PRIVATE,
            },
            {
                id: "followersAlbum",
                albumProfileUserId: "owner",
                albumVisibility: CaptureVisibility.FOLLOWERS,
                captureProfileUserId: "owner",
                captureProcessingStatus: CaptureProcessingStatus.READY,
                captureVisibility: CaptureVisibility.PUBLIC,
            },
        ];
        const ids = rows.map((row) => row.id);
        const anonymous = albumsFixture();
        anonymous.itemRepository.createQueryBuilder.mockReturnValueOnce(
            rawVisibilityBuilder(rows),
        );
        const viewer = albumsFixture();
        viewer.itemRepository.createQueryBuilder.mockReturnValueOnce(
            rawVisibilityBuilder(rows),
        );
        const follower = albumsFixture({
            followedUserIds: new Set(["owner"]),
        });
        follower.itemRepository.createQueryBuilder.mockReturnValueOnce(
            rawVisibilityBuilder(rows),
        );
        const owner = albumsFixture();
        owner.itemRepository.createQueryBuilder.mockReturnValueOnce(
            rawVisibilityBuilder(rows),
        );

        await expect(
            anonymous.service.filterVisibleAlbumItemIds(undefined, ids),
        ).resolves.toEqual(["visible"]);
        await expect(
            viewer.service.filterVisibleAlbumItemIds("visitor", ids),
        ).resolves.toEqual(["visible"]);
        await expect(
            follower.service.filterVisibleAlbumItemIds("visitor", ids),
        ).resolves.toEqual(["visible", "followersCapture", "followersAlbum"]);
        await expect(
            owner.service.filterVisibleAlbumItemIds("owner", ids),
        ).resolves.toEqual(ids);
    });
});

describe("capture viewer rules", () => {
    it("never blurs the owner's own capture", () => {
        const capture = captureFixture({
            isSpoiler: true,
            spoilerThresholdMinutes: 4800,
        });

        expect(computeViewerShouldBlur(capture as any, "owner", null)).toBe(
            false,
        );
    });

    it("blurs spoilers until the viewer reaches the threshold", () => {
        const capture = captureFixture({
            isSpoiler: true,
            spoilerThresholdMinutes: 4800,
        });

        expect(computeViewerShouldBlur(capture as any, "viewer", 4799)).toBe(
            true,
        );
        expect(computeViewerShouldBlur(capture as any, "viewer", 4800)).toBe(
            false,
        );
        expect(computeViewerShouldBlur(capture as any, "viewer", null)).toBe(
            true,
        );
    });

    it("treats the community flag threshold as a spoiler", () => {
        const capture = captureFixture({
            communitySpoilerFlags: 3,
        });

        expect(computeViewerShouldBlur(capture as any, "viewer", null)).toBe(
            true,
        );
    });

    it("enforces public, followers and private visibility", () => {
        expect(
            isCaptureVisibleToViewer(
                {
                    profileUserId: "owner",
                    visibility: CaptureVisibility.PUBLIC,
                },
                "visitor",
                false,
            ),
        ).toBe(true);
        expect(
            isCaptureVisibleToViewer(
                {
                    profileUserId: "owner",
                    visibility: CaptureVisibility.FOLLOWERS,
                },
                "visitor",
                true,
            ),
        ).toBe(true);
        expect(
            isCaptureVisibleToViewer(
                {
                    profileUserId: "owner",
                    visibility: CaptureVisibility.FOLLOWERS,
                },
                "visitor",
                false,
            ),
        ).toBe(false);
        expect(
            isCaptureVisibleToViewer(
                {
                    profileUserId: "owner",
                    visibility: CaptureVisibility.PRIVATE,
                },
                "visitor",
                true,
            ),
        ).toBe(false);
        expect(
            isCaptureVisibleToViewer(
                {
                    profileUserId: "owner",
                    visibility: CaptureVisibility.PRIVATE,
                },
                "owner",
                false,
            ),
        ).toBe(true);
    });
});
