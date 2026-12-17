import { CapturesHydrationHelper } from "./captures-hydration.util";
import { loadCaptureReviewUsages } from "./capture-review-usage.util";
import { CapturesService } from "./captures.service";
import { Capture } from "./entities/capture.entity";
import { CaptureLike } from "./entities/capture-like.entity";
import { CaptureSave } from "./entities/capture-save.entity";
import { CaptureSpoilerVote } from "./entities/capture-spoiler-vote.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { Profile } from "../profile/entities/profile.entity";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import {
    CaptureProcessingStatus,
    CaptureSource,
    CaptureVisibility,
} from "./captures.constants";

function captureFixture(overrides: Partial<Capture> = {}): Capture {
    return {
        id: "capture-1",
        profileUserId: "owner",
        gameId: 10,
        platformId: null,
        platformLabel: null,
        storageKey: "file.webp",
        stagingStorageKey: null,
        processingStatus: CaptureProcessingStatus.READY,
        processingError: null,
        pinToShowcase: false,
        previewStorageKey: null,
        originalFilename: "file.png",
        originalFormat: "PNG",
        mimeType: "image/webp",
        sizeBytes: 1024,
        width: 1920,
        height: 1080,
        capturedAt: null,
        playtimeMinutesAtCapture: null,
        playtimeSource: null,
        achievementName: null,
        achievementUnlockedOffsetMinutes: null,
        caption: null,
        moments: [],
        crop: null,
        palette: [],
        isSpoiler: false,
        spoilerThresholdMinutes: null,
        communitySpoilerFlags: 0,
        visibility: CaptureVisibility.PUBLIC,
        source: CaptureSource.UPLOAD,
        externalId: null,
        detectionNote: null,
        likesCount: 0,
        commentsCount: 0,
        savesCount: 0,
        createdAt: new Date("2026-01-01T12:00:00Z"),
        updatedAt: new Date("2026-01-01T12:00:00Z"),
        ...overrides,
    } as Capture;
}

describe("capture review usages", () => {
    test("loads owner-only usages with game names ordered latest review then position", async () => {
        const query = jest.fn(async () => [
            {
                captureId: "capture-1",
                reviewId: "review-2",
                gameId: "20",
                gameName: "Celeste",
            },
            {
                captureId: "capture-1",
                reviewId: "review-1",
                gameId: 10,
                gameName: "Hollow Knight",
            },
        ]);
        const dataSource = { query };

        const usages = await loadCaptureReviewUsages(
            dataSource as any,
            [
                captureFixture({ id: "capture-1", profileUserId: "owner" }),
                captureFixture({ id: "capture-2", profileUserId: "owner" }),
                captureFixture({ id: "capture-3", profileUserId: "other" }),
            ],
            "owner",
        );

        expect(query).toHaveBeenCalledTimes(1);
        const [sql, params] = query.mock.calls[0] as unknown as [
            string,
            unknown[],
        ];
        expect(sql).toContain("review_capture");
        expect(sql).toContain("r.profileUserId = ?");
        expect(sql).toContain("ORDER BY");
        expect(sql).toContain("updatedAt DESC");
        expect(sql).toContain("rc.position ASC");
        expect(params).toEqual([["capture-1", "capture-2"], "owner"]);
        expect(usages.get("capture-1")).toEqual([
            { reviewId: "review-2", gameId: 20, gameName: "Celeste" },
            { reviewId: "review-1", gameId: 10, gameName: "Hollow Knight" },
        ]);
        expect(usages.get("capture-2")).toEqual([]);
        expect(usages.has("capture-3")).toBe(false);
    });

    test("does not query or expose usages to non-owners", async () => {
        const query = jest.fn(async () => []);
        const dataSource = { query };

        const usages = await loadCaptureReviewUsages(
            dataSource as any,
            [captureFixture({ id: "capture-1", profileUserId: "owner" })],
            "viewer",
        );

        expect(query).not.toHaveBeenCalled();
        expect(usages.size).toBe(0);
    });

    test("hydrates reviewUsages in CapturesService.hydrateCaptures for the owner only", async () => {
        const capture = captureFixture({ id: "capture-1" });
        const query = jest.fn(async () => [
            {
                captureId: "capture-1",
                reviewId: "review-1",
                gameId: 10,
                gameName: "Hollow Knight",
            },
        ]);
        const repo = () => ({
            find: jest.fn(async () => []),
            query: jest.fn(async () => []),
            createQueryBuilder: jest.fn(),
        });
        const service = new CapturesService(
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            repo() as any,
            { query } as any,
            {} as any,
            {} as any,
            {} as any,
            { findSupporterUserIdsIn: jest.fn(async () => new Set()) } as any,
            { enqueue: jest.fn() } as any,
            { enqueue: jest.fn() } as any,
        );
        const hints = {
            supporterUserIds: new Set<string>(),
            gamesById: new Map(),
            skipViewerInteractions: true,
            pinnedCaptureIds: new Set<string>(),
            viewerPlaytimeMinutesByGame: new Map<number, number>(),
        };

        const [owned] = await service.hydrateCaptures(
            [capture],
            "owner",
            hints as any,
        );
        expect(owned.reviewUsages).toEqual([
            { reviewId: "review-1", gameId: 10, gameName: "Hollow Knight" },
        ]);

        query.mockClear();
        const [foreign] = await service.hydrateCaptures(
            [capture],
            "viewer",
            hints as any,
        );
        expect(query).not.toHaveBeenCalled();
        expect(foreign.reviewUsages ?? []).toEqual([]);
    });

    test("hydrates reviewUsages in CapturesHydrationHelper.hydrateMany for the owner only", async () => {
        const capture = captureFixture({ id: "capture-1" });
        const query = jest.fn(async () => [
            {
                captureId: "capture-1",
                reviewId: "review-1",
                gameId: 10,
                gameName: "Hollow Knight",
            },
        ]);
        const emptyRepo = () => ({
            find: jest.fn(async () => []),
            findOne: jest.fn(async () => null),
        });
        const dataSource = {
            query,
            getRepository: jest.fn((entity: unknown) => {
                if (entity === Profile) {
                    return {
                        find: jest.fn(async () => [
                            {
                                userId: "owner",
                                username: "rook",
                                avatar: null,
                            },
                        ]),
                    };
                }
                if (entity === Game) {
                    return {
                        find: jest.fn(async () => [
                            { id: 10, name: "Hollow Knight", cover: null },
                        ]),
                    };
                }
                if (
                    entity === CaptureLike ||
                    entity === CaptureSave ||
                    entity === CaptureSpoilerVote ||
                    entity === UserPlaytime
                ) {
                    return emptyRepo();
                }
                return emptyRepo();
            }),
        };
        const helper = new CapturesHydrationHelper(
            dataSource as any,
            {
                findSupporterUserIdsIn: jest.fn(async () => new Set()),
            } as any,
        );

        const owned = await helper.hydrateMany([capture], {
            viewerUserId: "owner",
        });
        expect(owned.get("capture-1")!.reviewUsages).toEqual([
            { reviewId: "review-1", gameId: 10, gameName: "Hollow Knight" },
        ]);

        query.mockClear();
        const foreign = await helper.hydrateMany([capture], {
            viewerUserId: "viewer",
        });
        expect(query).not.toHaveBeenCalled();
        expect(foreign.get("capture-1")!.reviewUsages ?? []).toEqual([]);
    });
});
