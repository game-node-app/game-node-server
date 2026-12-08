import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { BillingService } from "../billing/billing.service";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { EGameExternalGameCategory } from "../game/game-repository/game-repository.constants";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Profile } from "../profile/entities/profile.entity";
import { SupporterPreferencesService } from "../profile/supporter-preferences/supporter-preferences.service";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import {
    CaptureBulkAction,
    CaptureCropAspect,
    CaptureMoment,
    CaptureSort,
    CaptureSource,
    CaptureVisibility,
    ShowcaseLayout,
} from "./captures.constants";
import { CapturesAlbumsService } from "./captures-albums.service";
import { CapturesHydrationHelper } from "./captures-hydration.util";
import { CapturesImageService } from "./captures-image.service";
import { CapturesShowcaseService } from "./captures-showcase.service";
import { CapturesService } from "./captures.service";
import { CaptureAlbumItem } from "./entities/capture-album-item.entity";
import { CaptureAlbum } from "./entities/capture-album.entity";
import { CaptureComment } from "./entities/capture-comment.entity";
import { CaptureLike } from "./entities/capture-like.entity";
import { CaptureReport } from "./entities/capture-report.entity";
import { CaptureSave } from "./entities/capture-save.entity";
import { CaptureShowcase } from "./entities/capture-showcase.entity";
import { CaptureSpoilerVote } from "./entities/capture-spoiler-vote.entity";
import { Capture } from "./entities/capture.entity";

const P95_CEILING_MS = 150;
const OWNER = "25300000-0000-4000-8000-000000000001";
const VIEWER = "25300000-0000-4000-8000-000000000002";
// A profile the viewer does not follow, so its followers-only capture stays out of the saved list.
const UNFOLLOWED = "25300000-0000-4000-8000-000000000003";
const NOISE_AUTHOR_COUNT = 100;
const NOISE_AUTHORS = Array.from(
    { length: NOISE_AUTHOR_COUNT },
    (_, i) => `25300000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`,
);
const ALL_USER_IDS = [OWNER, VIEWER, UNFOLLOWED, ...NOISE_AUTHORS];

const GAME_BASE = 9_850_000;
const GAME_COUNT = 5_000;
const OWNER_LIBRARY_COUNT = 500;
const OWNER_CAPTURE_COUNT = 5_000;
const NOISE_CAPTURES_PER_AUTHOR = 150; // 15,000 noise captures -> 20,000 total
const ALBUM_COUNT = 10;
const ITEMS_PER_ALBUM = 100;
const COMMENT_COUNT = 500;

const PALETTE_POOL = [
    "#1B1F2A",
    "#3A7BD5",
    "#C5D8F5",
    "#F2B35E",
    "#7A4B2A",
    "#E8E1D5",
    "#2E4057",
    "#048A81",
    "#54C6EB",
    "#8A89C0",
    "#CDA2AB",
    "#D95D39",
];
const MOMENTS = Object.values(CaptureMoment);
const VISIBILITIES = [
    CaptureVisibility.PUBLIC,
    CaptureVisibility.PUBLIC,
    CaptureVisibility.PUBLIC,
    CaptureVisibility.PUBLIC,
    CaptureVisibility.PUBLIC,
    CaptureVisibility.PUBLIC,
    CaptureVisibility.PUBLIC,
    CaptureVisibility.FOLLOWERS,
    CaptureVisibility.FOLLOWERS,
    CaptureVisibility.PRIVATE,
];

function percentile(samples: number[], p: number): number {
    const sorted = [...samples].sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) * p)];
}

async function measure(
    label: string,
    fn: () => Promise<unknown>,
    runs = 40,
): Promise<{ p50: number; p95: number; max: number }> {
    for (let i = 0; i < 3; i++) await fn();
    const samples: number[] = [];
    for (let i = 0; i < runs; i++) {
        const start = process.hrtime.bigint();
        await fn();
        samples.push(Number(process.hrtime.bigint() - start) / 1_000_000);
    }
    const p50 = percentile(samples, 0.5);
    const p95 = percentile(samples, 0.95);
    const max = Math.max(...samples);
    console.log(
        `[captures perf] ${label.padEnd(46)} p50=${p50.toFixed(1)}ms  p95=${p95.toFixed(1)}ms  max=${max.toFixed(1)}ms`,
    );
    return { p50, p95, max };
}

describe("captures endpoints performance (MySQL 8.4)", () => {
    let source: DataSource;
    let capturesService: CapturesService;
    let showcaseService: CapturesShowcaseService;
    let albumsService: CapturesAlbumsService;

    let targetCaptureId: string;
    let ownerCaptureIds: string[] = [];
    let mainAlbumId: string;
    let extraCaptureIdForAlbum: string;
    let savedPublicCaptureId: string;
    let savedLatePublicCaptureId: string;
    let savedFollowersCaptureId: string;
    let savedPrivateCaptureId: string;
    let savedOwnCaptureId: string;
    let savedUnfollowedCaptureId: string;

    async function cleanup(ds: DataSource) {
        const gameRange = [GAME_BASE, GAME_BASE + GAME_COUNT - 1];
        await ds.query("DELETE FROM capture_save WHERE profileUserId IN (?)", [
            ALL_USER_IDS,
        ]);
        await ds.query("DELETE FROM capture WHERE profileUserId IN (?)", [
            ALL_USER_IDS,
        ]);
        await ds.query("DELETE FROM capture_album WHERE profileUserId IN (?)", [
            ALL_USER_IDS,
        ]);
        await ds.query(
            "DELETE FROM capture_showcase WHERE profileUserId IN (?)",
            [ALL_USER_IDS],
        );
        await ds.query(
            "DELETE FROM user_follow WHERE followerUserId IN (?) OR followedUserId IN (?)",
            [ALL_USER_IDS, ALL_USER_IDS],
        );
        await ds.query("DELETE FROM user_playtime WHERE profileUserId IN (?)", [
            ALL_USER_IDS,
        ]);
        await ds.query(
            "DELETE FROM collection_entry WHERE libraryUserId IN (?)",
            [ALL_USER_IDS],
        );
        await ds.query("DELETE FROM library WHERE userId IN (?)", [
            ALL_USER_IDS,
        ]);
        await ds.query("DELETE FROM profile WHERE userId IN (?)", [
            ALL_USER_IDS,
        ]);
        await ds.query(
            "DELETE FROM game_external_game WHERE gameId BETWEEN ? AND ?",
            gameRange,
        );
        await ds.query("DELETE FROM game_cover WHERE gameId BETWEEN ? AND ?", [
            gameRange[0],
            gameRange[1],
        ]);
        await ds.query("DELETE FROM game WHERE id BETWEEN ? AND ?", gameRange);
    }

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        await cleanup(source);

        // 1. Seed 5,000 games + covers + Steam external game mappings + platform
        await source.query(
            "INSERT IGNORE INTO game_platform (id, name, abbreviation) VALUES (6, 'PC (Microsoft Windows)', 'PC')",
        );
        const gameRows = Array.from({ length: GAME_COUNT }, (_, i) => [
            GAME_BASE + i,
            i === 0
                ? "Hollow Knight"
                : i === 1
                  ? "Elden Ring"
                  : i === 2
                    ? "Cyberpunk 2077"
                    : `Capture Perf Game ${i}`,
            `capture-perf-game-${i}`,
        ]);
        for (let i = 0; i < gameRows.length; i += 1000) {
            await source.query("INSERT INTO game (id, name, slug) VALUES ?", [
                gameRows.slice(i, i + 1000),
            ]);
        }
        const coverRows = Array.from(
            { length: OWNER_LIBRARY_COUNT },
            (_, i) => [
                GAME_BASE + i,
                GAME_BASE + i,
                `//images.igdb.com/igdb/image/upload/t_thumb/co${i}.jpg`,
            ],
        );
        await source.query(
            "INSERT INTO game_cover (id, gameId, url) VALUES ?",
            [coverRows],
        );
        const extRows = Array.from({ length: 100 }, (_, i) => [
            9_850_000 + i,
            String(367520 + i),
            EGameExternalGameCategory.Steam,
            GAME_BASE + i,
        ]);
        await source.query(
            "INSERT INTO game_external_game (id, uid, category, gameId) VALUES ?",
            [extRows],
        );

        // 2. Seed profiles + libraries + follows
        const profileRows = ALL_USER_IDS.map((userId, i) => [
            userId,
            `capperf_${i}`,
            "public",
        ]);
        await source.query(
            "INSERT INTO profile (userId, username, libraryVisibility) VALUES ?",
            [profileRows],
        );
        await source.query("INSERT INTO library (userId) VALUES ?", [
            [[OWNER], [VIEWER]],
        ]);
        const followRows = [OWNER, ...NOISE_AUTHORS].map((followedUserId) => [
            VIEWER,
            followedUserId,
        ]);
        await source.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES ?",
            [followRows],
        );

        // 3. Seed OWNER library (500 entries) & playtime
        const entryRows = Array.from(
            { length: OWNER_LIBRARY_COUNT },
            (_, i) => [randomUUID(), GAME_BASE + i, OWNER, "public"],
        );
        await source.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, visibility) VALUES ?",
            [entryRows],
        );
        const playtimeRows = Array.from({ length: 200 }, (_, i) => [
            "steam",
            VIEWER,
            GAME_BASE + i,
            (i + 1) * 3600,
            6,
        ]);
        await source.query(
            "INSERT INTO user_playtime (source, profileUserId, gameId, totalPlaytimeSeconds, platformId) VALUES ?",
            [playtimeRows],
        );

        // 4. Seed 5,000 captures for OWNER + 15,000 captures across 100 followed authors
        const baseTs = Date.UTC(2026, 0, 1, 0, 0, 0);
        const allCaptures: unknown[][] = [];
        ownerCaptureIds = [];

        for (let i = 0; i < OWNER_CAPTURE_COUNT; i++) {
            const id = randomUUID();
            ownerCaptureIds.push(id);
            const createdAt = new Date(baseTs + i * 60_000);
            const vis = VISIBILITIES[i % VISIBILITIES.length];
            const gameId = GAME_BASE + (i % 100);
            const moments = JSON.stringify([
                MOMENTS[i % MOMENTS.length],
                MOMENTS[(i + 3) % MOMENTS.length],
            ]);
            const palette = JSON.stringify(
                Array.from(
                    { length: 6 },
                    (_, c) => PALETTE_POOL[(i + c) % PALETTE_POOL.length],
                ),
            );
            allCaptures.push([
                id,
                OWNER,
                gameId,
                `owner-${i}.webp`,
                "PNG",
                "image/webp",
                450_000 + (i % 100_000),
                2560,
                1440,
                i % 50 === 0
                    ? `Boss fight in Hollow Knight #${i}`
                    : `Caption #${i}`,
                moments,
                palette,
                i % 10 === 0 ? 1 : 0,
                i % 10 === 0 ? 1200 : null,
                vis,
                CaptureSource.UPLOAD,
                i % 250,
                0,
                0,
                createdAt,
                createdAt,
            ]);
        }

        for (let a = 0; a < NOISE_AUTHOR_COUNT; a++) {
            const authorId = NOISE_AUTHORS[a];
            for (let j = 0; j < NOISE_CAPTURES_PER_AUTHOR; j++) {
                const idx = a * NOISE_CAPTURES_PER_AUTHOR + j;
                const createdAt = new Date(baseTs + idx * 20_000);
                const vis = VISIBILITIES[idx % VISIBILITIES.length];
                const gameId = GAME_BASE + (idx % 200);
                allCaptures.push([
                    randomUUID(),
                    authorId,
                    gameId,
                    `noise-${idx}.webp`,
                    "JPG",
                    "image/webp",
                    300_000,
                    1920,
                    1080,
                    `Noise shot ${idx}`,
                    JSON.stringify([MOMENTS[idx % MOMENTS.length]]),
                    JSON.stringify(PALETTE_POOL.slice(0, 6)),
                    0,
                    null,
                    vis,
                    CaptureSource.UPLOAD,
                    idx % 50,
                    0,
                    0,
                    createdAt,
                    createdAt,
                ]);
            }
        }

        const captureCols =
            "(id, profileUserId, gameId, storageKey, originalFormat, mimeType, sizeBytes, width, height, caption, moments, palette, isSpoiler, spoilerThresholdMinutes, visibility, source, likesCount, commentsCount, savesCount, createdAt, updatedAt)";
        // Saved-list fixture: a legacy self-save and a followers-only capture from an author
        // the viewer does not follow. Both must stay out of `GET /captures/saved`.
        savedOwnCaptureId = randomUUID();
        savedUnfollowedCaptureId = randomUUID();
        const savedFixtureCreatedAt = new Date(baseTs + 86_400_000);
        allCaptures.push(
            [
                savedOwnCaptureId,
                VIEWER,
                null,
                "saved-own.webp",
                "PNG",
                "image/webp",
                100_000,
                1920,
                1080,
                null,
                JSON.stringify([]),
                JSON.stringify(PALETTE_POOL.slice(0, 6)),
                0,
                null,
                CaptureVisibility.PUBLIC,
                CaptureSource.UPLOAD,
                0,
                0,
                0,
                savedFixtureCreatedAt,
                savedFixtureCreatedAt,
            ],
            [
                savedUnfollowedCaptureId,
                UNFOLLOWED,
                null,
                "saved-unfollowed.webp",
                "PNG",
                "image/webp",
                100_000,
                1920,
                1080,
                null,
                JSON.stringify([]),
                JSON.stringify(PALETTE_POOL.slice(0, 6)),
                0,
                null,
                CaptureVisibility.FOLLOWERS,
                CaptureSource.UPLOAD,
                0,
                0,
                0,
                savedFixtureCreatedAt,
                savedFixtureCreatedAt,
            ],
        );
        for (let i = 0; i < allCaptures.length; i += 1000) {
            await source.query(`INSERT INTO capture ${captureCols} VALUES ?`, [
                allCaptures.slice(i, i + 1000),
            ]);
        }

        targetCaptureId = ownerCaptureIds[0];
        extraCaptureIdForAlbum = ownerCaptureIds[OWNER_CAPTURE_COUNT - 1];

        // 4b. Saved list: public, followed followers-only, private, own and unfollowed saves.
        // Save times deliberately oppose capture.createdAt order, so ordering proves the save keyset.
        savedPublicCaptureId = ownerCaptureIds[100];
        savedFollowersCaptureId = ownerCaptureIds[7];
        savedPrivateCaptureId = ownerCaptureIds[9];
        savedLatePublicCaptureId = ownerCaptureIds[200];
        const savedAtBase = Date.UTC(2026, 1, 1, 0, 0, 0);
        await source.query(
            "INSERT INTO capture_save (captureId, profileUserId, createdAt) VALUES ?",
            [
                [
                    [savedPrivateCaptureId, VIEWER, new Date(savedAtBase)],
                    [savedOwnCaptureId, VIEWER, new Date(savedAtBase + 60_000)],
                    [
                        savedUnfollowedCaptureId,
                        VIEWER,
                        new Date(savedAtBase + 120_000),
                    ],
                    [
                        savedPublicCaptureId,
                        VIEWER,
                        new Date(savedAtBase + 180_000),
                    ],
                    [
                        savedFollowersCaptureId,
                        VIEWER,
                        new Date(savedAtBase + 240_000),
                    ],
                    [
                        savedLatePublicCaptureId,
                        VIEWER,
                        new Date(savedAtBase + 300_000),
                    ],
                ],
            ],
        );
        await source.query(
            "UPDATE capture c SET c.savesCount = (SELECT COUNT(*) FROM capture_save s WHERE s.captureId = c.id) WHERE c.id IN (?)",
            [
                [
                    savedPublicCaptureId,
                    savedLatePublicCaptureId,
                    savedFollowersCaptureId,
                    savedPrivateCaptureId,
                ],
            ],
        );

        // 5. Seed 500 comments on targetCaptureId
        const commentRows = Array.from({ length: COMMENT_COUNT }, (_, i) => {
            const ts = new Date(baseTs + i * 10_000);
            return [
                randomUUID(),
                targetCaptureId,
                NOISE_AUTHORS[i % 20],
                `Comment number ${i}`,
                ts,
                ts,
            ];
        });
        await source.query(
            "INSERT INTO capture_comment (id, captureId, profileUserId, content, createdAt, updatedAt) VALUES ?",
            [commentRows],
        );

        // 6. Seed 10 albums with 100 items each (1,000 album items)
        const albumRows: unknown[][] = [];
        const albumItemRows: unknown[][] = [];
        for (let a = 0; a < ALBUM_COUNT; a++) {
            const albumId = randomUUID();
            if (a === 0) mainAlbumId = albumId;
            const ts = new Date(baseTs + a * 60_000);
            albumRows.push([
                albumId,
                OWNER,
                `Album ${a}`,
                `Intro for album ${a}`,
                CaptureVisibility.PUBLIC,
                ts,
                ts,
            ]);
            for (let pos = 0; pos < ITEMS_PER_ALBUM; pos++) {
                albumItemRows.push([
                    randomUUID(),
                    albumId,
                    ownerCaptureIds[a * ITEMS_PER_ALBUM + pos],
                    pos,
                    pos % 10 === 0 ? `Chapter ${pos}` : null,
                    null,
                ]);
            }
        }
        await source.query(
            "INSERT INTO capture_album (id, profileUserId, title, intro, visibility, createdAt, updatedAt) VALUES ?",
            [albumRows],
        );
        await source.query(
            "INSERT INTO capture_album_item (id, albumId, captureId, position, chapterTitle, narrativeText) VALUES ?",
            [albumItemRows],
        );

        // 7. Seed 7-slot showcase for OWNER
        await source.query(
            "INSERT INTO capture_showcase (profileUserId, layout, slots, coverCaptureId, heroUsesAsCover, dailyRotation) VALUES (?, ?, ?, ?, 0, 1)",
            [
                OWNER,
                ShowcaseLayout.MOSAIC,
                JSON.stringify(
                    ownerCaptureIds.slice(0, 7).map((captureId) => ({
                        captureId,
                        crop: null,
                    })),
                ),
                ownerCaptureIds[7],
            ],
        );

        // Refresh InnoDB statistics so MySQL picks the new composite indexes accurately
        await source.query("ANALYZE TABLE capture");
        await source.query("ANALYZE TABLE capture_save");
        await source.query("ANALYZE TABLE capture_comment");
        await source.query("ANALYZE TABLE capture_album");
        await source.query("ANALYZE TABLE capture_album_item");

        const billingStub = {
            isSupporter: async (userId: string) => userId === OWNER,
            findSupporterUserIdsIn: async (ids: string[]) =>
                new Set(ids.filter((id) => id === OWNER)),
        } as unknown as BillingService;

        const uploadStub = {
            saveBuffer: async () => ({
                fileNameWithExtension: "bench.webp",
                fileName: "bench",
                fileExt: "webp",
            }),
            delete: async () => undefined,
        } as unknown as UploadService;

        const imageService = new CapturesImageService();
        const steamSyncStub = {
            getPublicScreenshots: async () => ({ total: 0, items: [] }),
        } as unknown as SteamSyncService;
        const contentTranslationQueueStub = {
            enqueue: async () => undefined,
        } as unknown as ContentTranslationQueueService;
        const hydrationHelper = new CapturesHydrationHelper(
            source,
            billingStub,
        );

        capturesService = new CapturesService(
            source.getRepository(Capture),
            source.getRepository(CaptureLike),
            source.getRepository(CaptureSave),
            source.getRepository(CaptureComment),
            source.getRepository(CaptureSpoilerVote),
            source.getRepository(CaptureReport),
            source.getRepository(CaptureShowcase),
            source.getRepository(CaptureAlbum),
            source.getRepository(CaptureAlbumItem),
            source.getRepository(Profile),
            source.getRepository(Game),
            source.getRepository(GameExternalGame),
            source.getRepository(UserPlaytime),
            source.getRepository(UserFollow),
            source.getRepository(CollectionEntry),
            source.getRepository(UserConnection),
            source,
            uploadStub,
            imageService,
            steamSyncStub,
            billingStub,
            contentTranslationQueueStub,
            { enqueue: async () => undefined } as any,
        );

        showcaseService = new CapturesShowcaseService(
            source.getRepository(CaptureShowcase),
            source.getRepository(Capture),
            hydrationHelper,
            billingStub,
            {
                update: async (_u: string, dto: any) => dto,
            } as unknown as SupporterPreferencesService,
            source.getRepository(Game),
        );

        albumsService = new CapturesAlbumsService(
            source.getRepository(CaptureAlbum),
            source.getRepository(CaptureAlbumItem),
            source.getRepository(Capture),
            hydrationHelper,
            billingStub,
            contentTranslationQueueStub,
        );
    }, 180_000);

    afterAll(async () => {
        if (source?.isInitialized) {
            await cleanup(source);
            await source.destroy();
        }
    }, 60_000);

    it("keeps every read endpoint under 150 ms at p95", async () => {
        const advanceFeedCursor = async (
            criteria: "all" | "following",
            pages: number,
        ): Promise<string> => {
            let cursor: string | undefined;
            for (let page = 0; page < pages; page++) {
                const res = await capturesService.getFeed(
                    { criteria, cursor, limit: 10 },
                    VIEWER,
                );
                if (!res.nextCursor) break;
                cursor = res.nextCursor;
            }
            return cursor!;
        };
        const deepAllCursor = await advanceFeedCursor("all", 20);
        const deepFollowingCursor = await advanceFeedCursor("following", 20);
        const advanceGalleryCursor = async (
            sort: CaptureSort,
            pages: number,
        ): Promise<string> => {
            let cursor: string | undefined;
            for (let page = 0; page < pages; page++) {
                const res = await capturesService.findAllForUser(
                    OWNER,
                    { sort, cursor, limit: 100 },
                    VIEWER,
                );
                if (!res.nextCursor) break;
                cursor = res.nextCursor;
            }
            return cursor!;
        };
        const deepNewestCursor = await advanceGalleryCursor(
            CaptureSort.NEWEST,
            20,
        );
        const deepOldestCursor = await advanceGalleryCursor(
            CaptureSort.OLDEST,
            20,
        );
        const deepLikedCursor = await advanceGalleryCursor(
            CaptureSort.MOST_LIKED,
            20,
        );

        const cases: [string, () => Promise<unknown>][] = [
            ["GET /captures/quota", () => capturesService.getQuota(OWNER)],
            [
                "GET /captures/user/:id (owner newest)",
                () => capturesService.findAllForUser(OWNER, {}, OWNER),
            ],
            [
                "GET /captures/user/:id (visitor newest)",
                () => capturesService.findAllForUser(OWNER, {}, VIEWER),
            ],
            [
                "GET /captures/user/:id (newest, cursor page 21)",
                () =>
                    capturesService.findAllForUser(
                        OWNER,
                        { cursor: deepNewestCursor, limit: 60 },
                        VIEWER,
                    ),
            ],
            [
                "GET /captures/user/:id (oldest, cursor page 21)",
                () =>
                    capturesService.findAllForUser(
                        OWNER,
                        {
                            sort: CaptureSort.OLDEST,
                            cursor: deepOldestCursor,
                            limit: 60,
                        },
                        VIEWER,
                    ),
            ],
            [
                "GET /captures/user/:id (most_liked, cursor page 21)",
                () =>
                    capturesService.findAllForUser(
                        OWNER,
                        {
                            sort: CaptureSort.MOST_LIKED,
                            cursor: deepLikedCursor,
                            limit: 60,
                        },
                        VIEWER,
                    ),
            ],
            [
                "GET /captures/user/:id (anon most_liked)",
                () =>
                    capturesService.findAllForUser(OWNER, {
                        sort: CaptureSort.MOST_LIKED,
                    }),
            ],
            [
                "GET /captures/user/:id (gameId filter)",
                () =>
                    capturesService.findAllForUser(
                        OWNER,
                        { gameId: GAME_BASE },
                        VIEWER,
                    ),
            ],
            [
                "GET /captures/user/:id (albumId filter)",
                () =>
                    capturesService.findAllForUser(
                        OWNER,
                        { albumId: mainAlbumId },
                        VIEWER,
                    ),
            ],
            [
                "GET /captures/user/:id (excludeAlbumId filter)",
                () =>
                    capturesService.findAllForUser(
                        OWNER,
                        { excludeAlbumId: mainAlbumId },
                        OWNER,
                    ),
            ],
            [
                "GET /captures/user/:id (moment filter)",
                () =>
                    capturesService.findAllForUser(
                        OWNER,
                        { moment: CaptureMoment.BOSS },
                        VIEWER,
                    ),
            ],
            [
                "GET /captures/user/:id (search filter)",
                () =>
                    capturesService.findAllForUser(
                        OWNER,
                        { search: "Hollow Knight" },
                        VIEWER,
                    ),
            ],
            [
                "GET /captures/user/:id/summary (owner 5k)",
                () => capturesService.getUserSummary(OWNER, OWNER),
            ],
            [
                "GET /captures/user/:id/summary (visitor 5k)",
                () => capturesService.getUserSummary(OWNER, VIEWER),
            ],
            [
                "GET /captures/feed (all, 20k rows)",
                () => capturesService.getFeed({ criteria: "all" }, VIEWER),
            ],
            [
                "GET /captures/feed (all, cursor page 21)",
                () =>
                    capturesService.getFeed(
                        { criteria: "all", cursor: deepAllCursor },
                        VIEWER,
                    ),
            ],
            [
                "GET /captures/feed (following, 101 authors)",
                () =>
                    capturesService.getFeed({ criteria: "following" }, VIEWER),
            ],
            [
                "GET /captures/feed (following, cursor page 21)",
                () =>
                    capturesService.getFeed(
                        { criteria: "following", cursor: deepFollowingCursor },
                        VIEWER,
                    ),
            ],
            [
                "GET /captures/saved",
                () => capturesService.findSaved(VIEWER, { limit: 24 }),
            ],
            [
                "GET /captures/:id",
                () => capturesService.findOneById(targetCaptureId, VIEWER),
            ],
            [
                "GET /captures/:id/comments (500 comments)",
                () =>
                    capturesService.listComments(
                        targetCaptureId,
                        0,
                        24,
                        VIEWER,
                    ),
            ],
            [
                "POST /captures/detect-context (25 files)",
                () =>
                    capturesService.detectContext(OWNER, {
                        filenames: [
                            ...Array.from(
                                { length: 10 },
                                (_, i) =>
                                    `${367520 + i}_2026010112000${i}_1.jpg`,
                            ),
                            "HollowKnight_20260101120000.png",
                            "EldenRing_20260102120000.png",
                            "Cyberpunk2077_20260103120000.png",
                            "PS5_Hollow_Knight_20260104120000.jpg",
                            ...Array.from(
                                { length: 11 },
                                (_, i) => `Capture_Perf_Game_${i}_20260105.png`,
                            ),
                        ],
                    }),
            ],
            [
                "GET /captures/import/steam",
                () =>
                    capturesService.getSteamImportPreview(OWNER, {
                        page: 1,
                    }),
            ],
            [
                "GET /captures/showcase/user/:id",
                () => showcaseService.getShowcase(OWNER, VIEWER),
            ],
            [
                "GET /captures/albums/user/:id (10x100)",
                () => albumsService.listUserAlbums(OWNER, VIEWER),
            ],
            [
                "GET /captures/albums/:id (100 items)",
                () => albumsService.getAlbumDetail(mainAlbumId, VIEWER),
            ],
        ];

        for (const [label, fn] of cases) {
            const { p95 } = await measure(label, fn);
            expect(p95).toBeLessThan(P95_CEILING_MS);
        }
    }, 300_000);

    it("pages the profile gallery with a keyset cursor without gaps or repeats", async () => {
        const walk = async (sort: CaptureSort) => {
            const seen: string[] = [];
            let cursor: string | undefined;
            for (let page = 0; page < 60; page++) {
                const res = await capturesService.findAllForUser(
                    OWNER,
                    { sort, cursor, limit: 100 },
                    OWNER,
                );
                seen.push(...res.data.map((capture) => capture.id));
                cursor = res.nextCursor ?? undefined;
                if (!cursor) break;
            }
            return seen;
        };

        const newest = await walk(CaptureSort.NEWEST);
        expect(newest).toEqual([...ownerCaptureIds].reverse());
        expect(new Set(newest).size).toBe(OWNER_CAPTURE_COUNT);

        const mostLiked = await walk(CaptureSort.MOST_LIKED);
        expect(mostLiked).toHaveLength(OWNER_CAPTURE_COUNT);
        expect(new Set(mostLiked).size).toBe(OWNER_CAPTURE_COUNT);
    }, 120_000);

    it("leaves a visible album's captures out of the album picker", async () => {
        const walk = async (viewer?: string) => {
            const seen: string[] = [];
            let cursor: string | undefined;
            for (let page = 0; page < 60; page++) {
                const res = await capturesService.findAllForUser(
                    OWNER,
                    { excludeAlbumId: mainAlbumId, cursor, limit: 100 },
                    viewer,
                );
                seen.push(...res.data.map((capture) => capture.id));
                cursor = res.nextCursor ?? undefined;
                if (!cursor) break;
            }
            return seen;
        };
        const albumCaptureIds = new Set(
            ownerCaptureIds.slice(0, ITEMS_PER_ALBUM),
        );

        const forOwner = await walk(OWNER);
        expect(forOwner).toHaveLength(OWNER_CAPTURE_COUNT - ITEMS_PER_ALBUM);
        expect(forOwner.some((id) => albumCaptureIds.has(id))).toBe(false);

        // A private album must not leak its items through the exclusion.
        await source.query(
            "UPDATE capture_album SET visibility = ? WHERE id = ?",
            [CaptureVisibility.PRIVATE, mainAlbumId],
        );
        try {
            const forAnonymous = await walk();
            expect(
                forAnonymous.filter((id) => albumCaptureIds.has(id)),
            ).not.toHaveLength(0);
        } finally {
            await source.query(
                "UPDATE capture_album SET visibility = ? WHERE id = ?",
                [CaptureVisibility.PUBLIC, mainAlbumId],
            );
        }
    }, 120_000);

    it("lists saved captures with read-time visibility and keyset paging", async () => {
        const firstPage = await capturesService.findSaved(VIEWER, { limit: 2 });

        expect(firstPage.data.map((capture) => capture.id)).toEqual([
            savedLatePublicCaptureId,
            savedFollowersCaptureId,
        ]);
        // Only owners see how many saves a capture has.
        expect(
            firstPage.data.every((capture) => capture.savesCount === null),
        ).toBe(true);
        expect(firstPage.hasNextPage).toBe(true);
        expect(firstPage.nextCursor).toEqual(expect.any(String));

        const secondPage = await capturesService.findSaved(VIEWER, {
            limit: 2,
            cursor: firstPage.nextCursor!,
        });

        expect(secondPage.data.map((capture) => capture.id)).toEqual([
            savedPublicCaptureId,
        ]);
        expect(secondPage.hasNextPage).toBe(false);
        expect(secondPage.nextCursor).toBeNull();

        const visibleIds = [
            ...firstPage.data.map((capture) => capture.id),
            ...secondPage.data.map((capture) => capture.id),
        ];
        expect(visibleIds).not.toContain(savedPrivateCaptureId);
        expect(visibleIds).not.toContain(savedOwnCaptureId);
        expect(visibleIds).not.toContain(savedUnfollowedCaptureId);

        const ownerView = await capturesService.findOneById(
            savedLatePublicCaptureId,
            OWNER,
        );
        expect(ownerView.savesCount).toBe(1);
        const viewerView = await capturesService.findOneById(
            savedLatePublicCaptureId,
            VIEWER,
        );
        expect(viewerView.savesCount).toBeNull();

        await expect(
            capturesService.save(OWNER, targetCaptureId),
        ).rejects.toBeInstanceOf(BadRequestException);
    }, 120_000);

    it("keeps write endpoints (excluding file/S3 upload) under 150 ms at p95", async () => {
        const mainDetail = await albumsService.getAlbumDetail(
            mainAlbumId,
            OWNER,
        );
        const firstAlbumItemId = mainDetail.items[0].id;

        const cases: [string, () => Promise<unknown>][] = [
            [
                "POST /captures/:id/like",
                () => capturesService.like(VIEWER, targetCaptureId),
            ],
            [
                "DELETE /captures/:id/like",
                () => capturesService.unlike(VIEWER, targetCaptureId),
            ],
            [
                "POST /captures/:id/save",
                () => capturesService.save(VIEWER, targetCaptureId),
            ],
            [
                "DELETE /captures/:id/save",
                () => capturesService.unsave(VIEWER, targetCaptureId),
            ],
            [
                "POST /captures/:id/flag-spoiler",
                () => capturesService.flagSpoiler(VIEWER, targetCaptureId),
            ],
            [
                "PATCH /captures/:id",
                () =>
                    capturesService.update(OWNER, targetCaptureId, {
                        caption: "Updated caption",
                    }),
            ],
            [
                "POST /captures/bulk (mark_spoiler x20)",
                () =>
                    capturesService.bulkAction(OWNER, {
                        captureIds: ownerCaptureIds.slice(10, 30),
                        action: CaptureBulkAction.MARK_SPOILER,
                        isSpoiler: false,
                    }),
            ],
            [
                "PUT /captures/showcase (7 slots + crop)",
                () =>
                    showcaseService.updateShowcase(OWNER, {
                        layout: ShowcaseLayout.MOSAIC,
                        slots: ownerCaptureIds.slice(0, 7).map((captureId) => ({
                            captureId,
                            crop: {
                                x: 0,
                                y: 0,
                                width: 1920,
                                height: 1080,
                                zoom: 1,
                                aspect: CaptureCropAspect.STANDARD_16_9,
                            },
                        })),
                        coverCaptureId: ownerCaptureIds[7],
                    }),
            ],
            [
                "POST /captures/showcase/cover/:id",
                () =>
                    showcaseService.setCoverCapture(OWNER, ownerCaptureIds[8]),
            ],
            [
                "PATCH /captures/albums/:id (1 item edit)",
                () =>
                    albumsService.updateAlbum(OWNER, mainAlbumId, {
                        items: [
                            {
                                itemId: firstAlbumItemId,
                                chapterTitle: "Opening",
                            },
                        ],
                    }),
            ],
        ];

        for (const [label, fn] of cases) {
            const { p95 } = await measure(label, fn, 25);
            expect(p95).toBeLessThan(P95_CEILING_MS);
        }

        // Comment add + delete cycle
        const commentSamples: number[] = [];
        for (let i = 0; i < 20; i++) {
            const t0 = process.hrtime.bigint();
            const created = await capturesService.addComment(
                VIEWER,
                targetCaptureId,
                { content: `Bench comment ${i}` },
            );
            const t1 = process.hrtime.bigint();
            await capturesService.deleteComment(
                VIEWER,
                targetCaptureId,
                created.id,
            );
            const t2 = process.hrtime.bigint();
            commentSamples.push(
                Number(t1 - t0) / 1_000_000,
                Number(t2 - t1) / 1_000_000,
            );
        }
        const commentP95 = percentile(commentSamples, 0.95);
        console.log(
            `[captures perf] ${"POST+DELETE /captures/:id/comments".padEnd(46)} p95=${commentP95.toFixed(1)}ms`,
        );
        expect(commentP95).toBeLessThan(P95_CEILING_MS);

        // Album addItem + removeItem cycle on a 100-item album
        const albumItemSamples: number[] = [];
        for (let i = 0; i < 15; i++) {
            const t0 = process.hrtime.bigint();
            const afterAdd = await albumsService.addAlbumItems(
                OWNER,
                mainAlbumId,
                { captureIds: [extraCaptureIdForAlbum] },
            );
            const t1 = process.hrtime.bigint();
            const added = afterAdd.items.find(
                (item) => item.captureId === extraCaptureIdForAlbum,
            )!;
            await albumsService.removeAlbumItem(OWNER, mainAlbumId, added.id);
            const t2 = process.hrtime.bigint();
            albumItemSamples.push(
                Number(t1 - t0) / 1_000_000,
                Number(t2 - t1) / 1_000_000,
            );
        }
        const albumItemP95 = percentile(albumItemSamples, 0.95);
        console.log(
            `[captures perf] ${"POST+DELETE /captures/albums/:id/items (100)".padEnd(46)} p95=${albumItemP95.toFixed(1)}ms`,
        );
        expect(albumItemP95).toBeLessThan(P95_CEILING_MS);
    }, 300_000);
});
