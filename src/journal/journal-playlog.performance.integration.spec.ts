import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { BillingService } from "../billing/billing.service";
import {
    CAPTURE_JOURNAL_MAX_ITEMS,
    CaptureMoment,
    CaptureSource,
    CaptureVisibility,
    ShowcaseLayout,
} from "../captures/captures.constants";
import { CapturesImageService } from "../captures/captures-image.service";
import { CapturesService } from "../captures/captures.service";
import { CaptureAlbumItem } from "../captures/entities/capture-album-item.entity";
import { CaptureAlbum } from "../captures/entities/capture-album.entity";
import { CaptureComment } from "../captures/entities/capture-comment.entity";
import { CaptureLike } from "../captures/entities/capture-like.entity";
import { CaptureReport } from "../captures/entities/capture-report.entity";
import { CaptureSave } from "../captures/entities/capture-save.entity";
import { CaptureShowcase } from "../captures/entities/capture-showcase.entity";
import { CaptureSpoilerVote } from "../captures/entities/capture-spoiler-vote.entity";
import { Capture } from "../captures/entities/capture.entity";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { CollectionEntryToCollection } from "../collections/collections-entries/entities/collection-entry-to-collection.entity";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
import { Collection } from "../collections/entities/collection.entity";
import { CollectionsService } from "../collections/collections.service";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { ExternalGameService } from "../game/external-game/external-game.service";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { UnmappedExternalGame } from "../game/external-game/entity/unmapped-external-game.entity";
import { GameAchievementCatalog } from "../game/game-achievement/entity/game-achievement-catalog.entity";
import { ObtainedGameAchievement } from "../game/game-achievement/entity/obtained-game-achievement.entity";
import { GameAchievementService } from "../game/game-achievement/game-achievement.service";
import { GameObtainedAchievementService } from "../game/game-achievement/game-obtained-achievement.service";
import { EGameExternalGameCategory } from "../game/game-repository/game-repository.constants";
import { Game } from "../game/game-repository/entities/game.entity";
import { LibraryAccessService } from "../libraries/library-access.service";
import { LibraryVisibility } from "../libraries/library-visibility.constants";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Profile } from "../profile/entities/profile.entity";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { JournalPlaylogItemType } from "./journal.constants";
import { JournalPlayLogService } from "./journal-play-log.service";

const P95_CEILING_MS = 150;
const OWNER = "25200000-0000-4000-8000-000000000001";
const FOLLOWER = "25200000-0000-4000-8000-000000000002";
const STRANGER = "25200000-0000-4000-8000-000000000003";
const NOISE_AUTHOR_COUNT = 100;
const NOISE_AUTHORS = Array.from(
    { length: NOISE_AUTHOR_COUNT },
    (_, i) => `25200000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`,
);
const ALL_USER_IDS = [OWNER, FOLLOWER, STRANGER, ...NOISE_AUTHORS];

const GAME_BASE = 9_830_000;
const GAME_COUNT = 5_000;
const MEASURED_GAME = GAME_BASE;
const BASELINE_GAME = GAME_BASE + 1;
const OWNER_LIBRARY_COUNT = 600;
const MEASURED_CAPTURE_COUNT = 400; // 4x the journal limit, so LIMIT + sort are exercised
const OWNER_CAPTURE_COUNT = 5_000;
const NOISE_CAPTURES_PER_AUTHOR = 150; // 15,000 noise captures -> 20,000 total
const COMMENTS_PER_MEASURED_CAPTURE = 3;

const MEASURED_EXTERNAL_GAME = 9_900_001;
const BASELINE_EXTERNAL_GAME = 9_900_002;
const ACHIEVEMENT_COUNT = 60;
const OBTAINED_ACHIEVEMENT_COUNT = 40;
const PLATFORM_ID = 6;

const PALETTE = [
    "#1B1F2A",
    "#3A7BD5",
    "#C5D8F5",
    "#F2B35E",
    "#7A4B2A",
    "#E8E1D5",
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
        `[journal perf] ${label.padEnd(46)} p50=${p50.toFixed(1)}ms  p95=${p95.toFixed(1)}ms  max=${max.toFixed(1)}ms`,
    );
    return { p50, p95, max };
}

type CapturedStatement = { query: string; parameters?: unknown[] };

function findCaptureAccess(plan: unknown): Record<string, unknown> | null {
    const stack: unknown[] = [plan];
    while (stack.length > 0) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        if (Array.isArray(node)) {
            stack.push(...node);
            continue;
        }
        const record = node as Record<string, unknown>;
        if (record.table_name === "capture" && record.access_type) {
            return record;
        }
        stack.push(...Object.values(record));
    }
    return null;
}

function planFlags(plan: unknown): { filesort: boolean; temporary: boolean } {
    const json = JSON.stringify(plan);
    return {
        filesort: /"using_filesort":\s*true/.test(json),
        temporary: /"using_temporary_table":\s*true/.test(json),
    };
}

describe("journal playlog performance (MySQL 8.4)", () => {
    let source: DataSource;
    let playlog: JournalPlayLogService;
    let capturesService: CapturesService;

    const measuredCaptureIds: string[] = [];
    const measuredVisibilities: CaptureVisibility[] = [];
    let captureStatements: CapturedStatement[] = [];
    let captureEnabled = false;

    // Newest first: the highest seeded index is the most recent effective capture date.
    const expectedIdsFor = (allowed: CaptureVisibility[]) =>
        measuredCaptureIds
            .map((id, index) => ({
                id,
                index,
                visibility: measuredVisibilities[index],
            }))
            .filter((capture) => allowed.includes(capture.visibility))
            .sort((a, b) => b.index - a.index)
            .slice(0, CAPTURE_JOURNAL_MAX_ITEMS)
            .map((capture) => capture.id);

    async function cleanup(ds: DataSource) {
        const externalGameIds = [
            MEASURED_EXTERNAL_GAME,
            BASELINE_EXTERNAL_GAME,
        ];
        await ds.query("DELETE FROM capture WHERE profileUserId IN (?)", [
            ALL_USER_IDS,
        ]);
        await ds.query(
            "DELETE FROM capture_showcase WHERE profileUserId IN (?)",
            [ALL_USER_IDS],
        );
        await ds.query(
            "DELETE FROM obtained_game_achievement WHERE profileUserId IN (?) OR externalGameId IN (?)",
            [ALL_USER_IDS, externalGameIds],
        );
        await ds.query(
            "DELETE FROM game_achievement_catalog WHERE externalGameId IN (?)",
            [externalGameIds],
        );
        await ds.query("DELETE FROM game_external_game WHERE id IN (?)", [
            externalGameIds,
        ]);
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
        await ds.query("DELETE FROM game_cover WHERE gameId BETWEEN ? AND ?", [
            GAME_BASE,
            GAME_BASE + GAME_COUNT - 1,
        ]);
        await ds.query("DELETE FROM game WHERE id BETWEEN ? AND ?", [
            GAME_BASE,
            GAME_BASE + GAME_COUNT - 1,
        ]);
    }

    beforeAll(async () => {
        source = await createNotificationTestDataSource();

        source.setOptions({
            logger: {
                logQuery(query: string, parameters?: unknown[]) {
                    if (
                        captureEnabled &&
                        /^\s*(select|with)/i.test(query) &&
                        /from `capture` `capture`/i.test(query)
                    ) {
                        captureStatements.push({ query, parameters });
                    }
                },
                logQueryError(
                    error: string | Error,
                    query: string,
                    parameters?: unknown[],
                ) {
                    console.error(
                        `[journal perf][query-error] ${String(error)} :: ${query} :: ${JSON.stringify(parameters)}`,
                    );
                },
                logQuerySlow() {},
                logSchemaBuild() {},
                logMigration() {},
                log() {},
            } as never,
        });

        await cleanup(source);

        // 1. Games, covers, platform, profiles, libraries and follows
        await source.query(
            "INSERT IGNORE INTO game_platform (id, name, abbreviation) VALUES (?, 'PC (Microsoft Windows)', 'PC')",
            [PLATFORM_ID],
        );
        const gameRows = Array.from({ length: GAME_COUNT }, (_, i) => [
            GAME_BASE + i,
            `Journal Perf Game ${i}`,
            `journal-perf-game-${i}`,
        ]);
        for (let i = 0; i < gameRows.length; i += 1000) {
            await source.query("INSERT INTO game (id, name, slug) VALUES ?", [
                gameRows.slice(i, i + 1000),
            ]);
        }
        await source.query(
            "INSERT INTO game_cover (id, gameId, url) VALUES ?",
            [
                [
                    [
                        MEASURED_GAME,
                        MEASURED_GAME,
                        "//images.igdb.com/igdb/image/upload/t_thumb/journal-perf.jpg",
                    ],
                ],
            ],
        );

        await source.query(
            "INSERT INTO profile (userId, username, libraryVisibility) VALUES ?",
            [ALL_USER_IDS.map((userId, i) => [userId, `jperf_${i}`, "public"])],
        );
        await source.query("INSERT INTO library (userId) VALUES ?", [
            [[OWNER], [FOLLOWER], [STRANGER]],
        ]);
        await source.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
            [FOLLOWER, OWNER],
        );

        // 2. Owner library: 600 entries, heavy playtime on the measured game
        const baseTs = Date.UTC(2025, 0, 1, 0, 0, 0);
        const entryRows = Array.from(
            { length: OWNER_LIBRARY_COUNT },
            (_, i) => {
                const gameId = GAME_BASE + i;
                const visibility =
                    i === 0 || i === 1
                        ? LibraryVisibility.Public
                        : i % 11 === 0
                          ? LibraryVisibility.Private
                          : i % 7 === 0
                            ? LibraryVisibility.Followers
                            : LibraryVisibility.Public;
                const finished = i === 0;
                return [
                    randomUUID(),
                    gameId,
                    OWNER,
                    visibility,
                    finished ? "finished" : "planned",
                    finished ? new Date(baseTs + 40 * 86_400_000) : null,
                    finished ? new Date(baseTs + 80 * 86_400_000) : null,
                ];
            },
        );
        await source.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, visibility, status, startedAt, finishedAt) VALUES ?",
            [entryRows],
        );

        const playtimeRows = [
            ["steam", OWNER, MEASURED_GAME, 120 * 3600, PLATFORM_ID],
            ["steam", FOLLOWER, MEASURED_GAME, 6 * 3600, PLATFORM_ID],
            ["steam", STRANGER, MEASURED_GAME, 2 * 3600, PLATFORM_ID],
        ];
        await source.query(
            "INSERT INTO user_playtime (source, profileUserId, gameId, totalPlaytimeSeconds, platformId) VALUES ?",
            [playtimeRows],
        );

        // 3. Captures: 400 on the measured game (4x the limit) spread over ~100 days, plus a
        // 5,000-shot owner gallery and 15,000 noise shots from 100 other users.
        const captureCols =
            "(id, profileUserId, gameId, platformId, storageKey, originalFormat, mimeType, sizeBytes, width, height, capturedAt, caption, moments, palette, isSpoiler, spoilerThresholdMinutes, visibility, source, likesCount, commentsCount, savesCount, createdAt, updatedAt)";
        const captureRows: unknown[][] = [];
        const likeRows: unknown[][] = [];
        const saveRows: unknown[][] = [];
        const commentRows: unknown[][] = [];

        for (let i = 0; i < MEASURED_CAPTURE_COUNT; i++) {
            const id = randomUUID();
            measuredCaptureIds.push(id);
            const visibility = VISIBILITIES[i % VISIBILITIES.length];
            measuredVisibilities.push(visibility);
            const effectiveAt = new Date(baseTs + i * 6 * 3600_000); // 6h apart
            const capturedAt = i % 7 === 0 ? null : effectiveAt;
            const likesCount = (i % 2 === 0 ? 1 : 0) + (i % 5 === 0 ? 1 : 0);
            const savesCount = i % 5 === 0 ? 1 : 0;
            const commentsCount =
                i >= MEASURED_CAPTURE_COUNT - CAPTURE_JOURNAL_MAX_ITEMS
                    ? COMMENTS_PER_MEASURED_CAPTURE
                    : 0;
            captureRows.push([
                id,
                OWNER,
                MEASURED_GAME,
                i % 3 === 0 ? PLATFORM_ID : null,
                `journal-measured-${i}.webp`,
                "PNG",
                "image/webp",
                450_000 + (i % 100_000),
                2560,
                1440,
                capturedAt,
                i % 10 === 0 ? `Boss fight #${i}` : `Measured shot #${i}`,
                JSON.stringify([MOMENTS[i % MOMENTS.length]]),
                JSON.stringify(PALETTE),
                i % 10 === 0 ? 1 : 0,
                i % 10 === 0 ? 1200 : null,
                visibility,
                CaptureSource.UPLOAD,
                likesCount,
                commentsCount,
                savesCount,
                effectiveAt,
                effectiveAt,
            ]);
            if (i % 2 === 0) likeRows.push([id, FOLLOWER, effectiveAt]);
            if (i % 5 === 0) likeRows.push([id, STRANGER, effectiveAt]);
            if (i % 5 === 0) saveRows.push([id, FOLLOWER, effectiveAt]);
            if (commentsCount > 0) {
                for (let c = 0; c < commentsCount; c++) {
                    commentRows.push([
                        randomUUID(),
                        id,
                        NOISE_AUTHORS[(i + c) % 20],
                        `Comment ${c} on captured shot ${i}`,
                        effectiveAt,
                        effectiveAt,
                    ]);
                }
            }
        }

        for (let i = MEASURED_CAPTURE_COUNT; i < OWNER_CAPTURE_COUNT; i++) {
            const effectiveAt = new Date(baseTs + i * 15 * 60_000);
            captureRows.push([
                randomUUID(),
                OWNER,
                GAME_BASE + 2 + (i % (OWNER_LIBRARY_COUNT - 2)),
                null,
                `journal-owner-${i}.webp`,
                "JPG",
                "image/webp",
                300_000,
                1920,
                1080,
                effectiveAt,
                `Owner gallery shot ${i}`,
                JSON.stringify([MOMENTS[i % MOMENTS.length]]),
                JSON.stringify(PALETTE),
                0,
                null,
                VISIBILITIES[i % VISIBILITIES.length],
                CaptureSource.UPLOAD,
                0,
                0,
                0,
                effectiveAt,
                effectiveAt,
            ]);
        }

        for (let a = 0; a < NOISE_AUTHOR_COUNT; a++) {
            for (let j = 0; j < NOISE_CAPTURES_PER_AUTHOR; j++) {
                const idx = a * NOISE_CAPTURES_PER_AUTHOR + j;
                const effectiveAt = new Date(baseTs + idx * 30_000);
                const gameId =
                    idx % 1000 === 0
                        ? MEASURED_GAME
                        : GAME_BASE + 2 + (idx % 300);
                captureRows.push([
                    randomUUID(),
                    NOISE_AUTHORS[a],
                    gameId,
                    null,
                    `journal-noise-${idx}.webp`,
                    "JPG",
                    "image/webp",
                    250_000,
                    1920,
                    1080,
                    effectiveAt,
                    `Noise shot ${idx}`,
                    JSON.stringify([MOMENTS[idx % MOMENTS.length]]),
                    JSON.stringify(PALETTE.slice(0, 3)),
                    0,
                    null,
                    VISIBILITIES[idx % VISIBILITIES.length],
                    CaptureSource.UPLOAD,
                    0,
                    0,
                    0,
                    effectiveAt,
                    effectiveAt,
                ]);
            }
        }

        for (let i = 0; i < captureRows.length; i += 1000) {
            await source.query(`INSERT INTO capture ${captureCols} VALUES ?`, [
                captureRows.slice(i, i + 1000),
            ]);
        }
        if (likeRows.length > 0) {
            await source.query(
                "INSERT INTO capture_like (captureId, profileUserId, createdAt) VALUES ?",
                [likeRows],
            );
        }
        if (saveRows.length > 0) {
            await source.query(
                "INSERT INTO capture_save (captureId, profileUserId, createdAt) VALUES ?",
                [saveRows],
            );
        }
        if (commentRows.length > 0) {
            await source.query(
                "INSERT INTO capture_comment (id, captureId, profileUserId, content, createdAt, updatedAt) VALUES ?",
                [commentRows],
            );
        }

        // 4. Showcase pinned to the seven newest measured-game shots
        await source.query(
            "INSERT INTO capture_showcase (profileUserId, layout, slots, coverCaptureId, heroUsesAsCover, dailyRotation) VALUES (?, ?, ?, ?, 0, 1)",
            [
                OWNER,
                ShowcaseLayout.MOSAIC,
                JSON.stringify(
                    measuredCaptureIds.slice(-7).map((captureId) => ({
                        captureId,
                        crop: null,
                    })),
                ),
                measuredCaptureIds.at(-8)!,
            ],
        );

        // 5. Achievements: a Steam catalog per game plus 40 obtained rows for the owner
        await source.query(
            "INSERT INTO game_external_game (id, uid, category, gameId, origin) VALUES ?",
            [
                [
                    [
                        MEASURED_EXTERNAL_GAME,
                        "journal-perf-measured",
                        EGameExternalGameCategory.Steam,
                        MEASURED_GAME,
                        "igdb",
                    ],
                    [
                        BASELINE_EXTERNAL_GAME,
                        "journal-perf-baseline",
                        EGameExternalGameCategory.Steam,
                        BASELINE_GAME,
                        "igdb",
                    ],
                ],
            ],
        );
        const achievementsFor = (
            externalGameId: number,
            gameId: number,
        ): unknown[] =>
            Array.from({ length: ACHIEVEMENT_COUNT }, (_, i) => ({
                name: `Achievement ${i}`,
                description: `Perf achievement ${i}`,
                externalId: `ach-${i}`,
                source: EGameExternalGameCategory.Steam,
                externalGameId,
                gameId,
                iconUrl:
                    "//images.igdb.com/igdb/image/upload/t_thumb/perf-ach.jpg",
                platformIds: [PLATFORM_ID],
            }));
        const fetchedAt = new Date();
        await source.query(
            "INSERT INTO game_achievement_catalog (externalGameId, achievements, fetchedAt) VALUES ?",
            [
                [
                    [
                        MEASURED_EXTERNAL_GAME,
                        JSON.stringify(
                            achievementsFor(
                                MEASURED_EXTERNAL_GAME,
                                MEASURED_GAME,
                            ),
                        ),
                        fetchedAt,
                    ],
                    [
                        BASELINE_EXTERNAL_GAME,
                        JSON.stringify(
                            achievementsFor(
                                BASELINE_EXTERNAL_GAME,
                                BASELINE_GAME,
                            ),
                        ),
                        fetchedAt,
                    ],
                ],
            ],
        );
        const obtainedRows = [
            MEASURED_EXTERNAL_GAME,
            BASELINE_EXTERNAL_GAME,
        ].flatMap((externalGameId) =>
            Array.from({ length: OBTAINED_ACHIEVEMENT_COUNT }, (_, i) => [
                `ach-${i}`,
                OWNER,
                externalGameId,
                new Date(Date.UTC(2025, 1 + (i % 10), 1 + (i % 27), 12, 0, 0)),
            ]),
        );
        await source.query(
            "INSERT INTO obtained_game_achievement (externalAchievementId, profileUserId, externalGameId, obtainedAt) VALUES ?",
            [obtainedRows],
        );

        // Bulk seeds leave InnoDB statistics stale; the capture listing then risks a full scan.
        await source.query(
            "ANALYZE TABLE capture, capture_like, capture_save, capture_comment, capture_showcase, collection_entry, user_follow, user_playtime, game_achievement_catalog, obtained_game_achievement, game_external_game",
        );

        // 6. Services, wired like main.ts but with the queues and stores stubbed
        const libraryAccess = new LibraryAccessService(
            source.getRepository(Profile),
            source.getRepository(UserFollow),
            source.getRepository(CollectionEntry),
        );
        const collections = new CollectionsService(
            source.getRepository(Collection),
            {} as never,
            undefined,
            libraryAccess,
            { enqueue: jest.fn() } as never,
        );
        const entries = new CollectionsEntriesService(
            source.getRepository(CollectionEntry),
            source.getRepository(CollectionEntryToCollection),
            {} as never,
            {} as never,
            {} as never,
            collections,
            {} as never,
            {} as never,
            undefined,
            libraryAccess,
        );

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
        const steamSyncStub = {
            getPublicScreenshots: async () => ({ total: 0, items: [] }),
        } as unknown as SteamSyncService;
        const contentTranslationQueueStub = {
            enqueue: async () => undefined,
        } as unknown as ContentTranslationQueueService;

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
            new CapturesImageService(),
            steamSyncStub,
            billingStub,
            contentTranslationQueueStub,
            { enqueue: async () => undefined } as any,
        );

        // Real achievement services: they read MySQL (external games, catalog, obtained rows)
        // exactly like production; only the store fetches and sync queue are stubbed.
        const externalGameService = new ExternalGameService(
            source.getRepository(GameExternalGame),
            source.getRepository(UnmappedExternalGame),
        );
        const gameAchievementsService = new GameAchievementService(
            externalGameService,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            source.getRepository(GameAchievementCatalog),
        );
        const gameObtainedAchievementsService =
            new GameObtainedAchievementService(
                source.getRepository(ObtainedGameAchievement),
                externalGameService,
                {} as never,
                {} as never,
                {} as never,
                {} as never,
                { addUserSyncJob: async () => undefined } as never,
                { registerSyncHandlers: () => undefined } as never,
                {} as never,
            );

        playlog = new JournalPlayLogService(
            entries,
            gameAchievementsService,
            gameObtainedAchievementsService,
            {} as never,
            capturesService,
        );
    }, 300_000);

    afterAll(async () => {
        if (source?.isInitialized) {
            await cleanup(source);
            await source.destroy();
        }
    }, 60_000);

    async function captureQueries<T>(
        run: () => Promise<T>,
    ): Promise<[T, CapturedStatement[]]> {
        captureStatements = [];
        captureEnabled = true;
        try {
            const result = await run();
            return [result, captureStatements];
        } finally {
            captureEnabled = false;
        }
    }

    const playlogCaptureIds = (
        log: Awaited<ReturnType<JournalPlayLogService["getPlaylog"]>>,
    ) =>
        log
            .filter((group) => group.type === JournalPlaylogItemType.CAPTURE)
            .flatMap((group) => group.entries)
            .map((entry) => entry.capture!.id);

    it("returns the same capture window the gallery rules define for every viewer", async () => {
        const ownerLog = await playlog.getPlaylog(OWNER, MEASURED_GAME, OWNER);
        expect(playlogCaptureIds(ownerLog)).toEqual(
            expectedIdsFor(Object.values(CaptureVisibility)),
        );

        const followerLog = await playlog.getPlaylog(
            OWNER,
            MEASURED_GAME,
            FOLLOWER,
        );
        expect(playlogCaptureIds(followerLog)).toEqual(
            expectedIdsFor([
                CaptureVisibility.PUBLIC,
                CaptureVisibility.FOLLOWERS,
            ]),
        );

        const anonymousLog = await playlog.getPlaylog(
            OWNER,
            MEASURED_GAME,
            undefined,
        );
        const strangerLog = await playlog.getPlaylog(
            OWNER,
            MEASURED_GAME,
            STRANGER,
        );
        expect(playlogCaptureIds(anonymousLog)).toEqual(
            expectedIdsFor([CaptureVisibility.PUBLIC]),
        );
        expect(playlogCaptureIds(strangerLog)).toEqual(
            expectedIdsFor([CaptureVisibility.PUBLIC]),
        );

        const ownerCaptures = ownerLog
            .filter((group) => group.type === JournalPlaylogItemType.CAPTURE)
            .flatMap((group) => group.entries)
            .map((entry) => entry.capture!);
        const effectiveDates = ownerCaptures.map((capture) =>
            new Date(capture.capturedAt ?? capture.createdAt).getTime(),
        );
        expect(effectiveDates).toEqual(
            [...effectiveDates].sort((a, b) => b - a),
        );
        expect(
            ownerCaptures.every((capture) => capture.gameId === MEASURED_GAME),
        ).toBe(true);
        expect(
            ownerCaptures.every((capture) => capture.author?.userId === OWNER),
        ).toBe(true);
        expect(
            ownerCaptures.filter((capture) => capture.isPinnedInShowcase)
                .length,
        ).toBe(7);

        const followerCaptures = followerLog
            .filter((group) => group.type === JournalPlaylogItemType.CAPTURE)
            .flatMap((group) => group.entries)
            .map((entry) => entry.capture!);
        expect(
            followerCaptures.every(
                (capture) =>
                    capture.visibility === CaptureVisibility.PUBLIC ||
                    capture.visibility === CaptureVisibility.FOLLOWERS,
            ),
        ).toBe(true);
        expect(
            followerCaptures.filter((capture) => capture.isLikedByViewer)
                .length,
        ).toBeGreaterThan(0);

        // The baseline game has an entry and achievements but no captures.
        const baselineLog = await playlog.getPlaylog(
            OWNER,
            BASELINE_GAME,
            OWNER,
        );
        expect(playlogCaptureIds(baselineLog)).toEqual([]);
        expect(
            baselineLog.filter(
                (group) =>
                    group.type === JournalPlaylogItemType.OBTAINED_ACHIEVEMENT,
            ).length,
        ).toBeGreaterThan(0);
    }, 120_000);

    it("reads the journal capture window through the profile+game index", async () => {
        const indexes: Array<{
            Key_name: string;
            Seq_in_index: number;
            Column_name: string;
        }> = await source.query("SHOW INDEX FROM capture");
        const indexColumns = new Map<string, string[]>();
        for (const row of indexes) {
            const columns = indexColumns.get(row.Key_name) ?? [];
            columns[Number(row.Seq_in_index) - 1] = row.Column_name;
            indexColumns.set(row.Key_name, columns);
        }
        expect(
            indexColumns.get("IDX_capture_profile_game_created")?.slice(0, 3),
        ).toEqual(["profileUserId", "gameId", "createdAt"]);
        expect(
            indexColumns
                .get("IDX_capture_profile_vis_game_created")
                ?.slice(0, 3),
        ).toEqual(["profileUserId", "visibility", "gameId"]);

        const viewers: Array<[string, string | undefined]> = [
            ["owner", OWNER],
            ["follower", FOLLOWER],
            ["anonymous", undefined],
        ];
        for (const [label, viewer] of viewers) {
            const [, statements] = await captureQueries(() =>
                capturesService.findAllForJournal(OWNER, MEASURED_GAME, viewer),
            );
            expect(statements).toHaveLength(1);
            const [statement] = statements;
            expect(statement.query).toContain("COALESCE");

            const rows: Array<{ EXPLAIN: string }> = await source.query(
                `EXPLAIN FORMAT=JSON ${statement.query}`,
                statement.parameters,
            );
            const plan = JSON.parse(rows[0].EXPLAIN);
            const access = findCaptureAccess(plan);
            expect(access).not.toBeNull();
            const flags = planFlags(plan);
            console.log(
                `[journal perf][explain] ${label} capture access=${String(access!.access_type)} key=${String(access!.key)} ` +
                    `rows_examined_per_scan=${String(access!.rows_examined_per_scan)} ` +
                    `rows_produced_per_join=${String(access!.rows_produced_per_join)} ` +
                    `filtered=${String(access!.filtered)} used_key_parts=${JSON.stringify(access!.used_key_parts)} ` +
                    `filesort=${flags.filesort} temporary_table=${flags.temporary}`,
            );
            console.log(
                `[journal perf][explain] ${label} sql: ${statement.query}`,
            );

            expect(["ALL", "index"]).not.toContain(String(access!.access_type));
            expect(access!.key).toBeTruthy();
            expect(access!.used_key_parts).toEqual(
                expect.arrayContaining(["profileUserId", "gameId"]),
            );
        }
    }, 120_000);

    it("keeps getPlaylog and findAllForJournal under 150 ms at p95", async () => {
        const allLevels = Object.values(CaptureVisibility);
        const publicLevels = [CaptureVisibility.PUBLIC];
        const followerLevels = [
            CaptureVisibility.PUBLIC,
            CaptureVisibility.FOLLOWERS,
        ];

        const cases: [string, () => Promise<unknown>][] = [
            [
                "GET /journal/playlog/:userId/:gameId (owner)",
                () => playlog.getPlaylog(OWNER, MEASURED_GAME, OWNER),
            ],
            [
                "GET /journal/playlog/:userId/:gameId (follower)",
                () => playlog.getPlaylog(OWNER, MEASURED_GAME, FOLLOWER),
            ],
            [
                "GET /journal/playlog/:userId/:gameId (anonymous)",
                () => playlog.getPlaylog(OWNER, MEASURED_GAME, undefined),
            ],
            [
                "GET /journal/playlog/:userId/:gameId (stranger)",
                () => playlog.getPlaylog(OWNER, MEASURED_GAME, STRANGER),
            ],
            [
                "getPlaylog (0 captures, owner baseline)",
                () => playlog.getPlaylog(OWNER, BASELINE_GAME, OWNER),
            ],
            [
                "findAllForJournal (owner)",
                () =>
                    capturesService.findAllForJournal(
                        OWNER,
                        MEASURED_GAME,
                        OWNER,
                    ),
            ],
            [
                "findAllForJournal (follower)",
                () =>
                    capturesService.findAllForJournal(
                        OWNER,
                        MEASURED_GAME,
                        FOLLOWER,
                    ),
            ],
            [
                "findAllForJournal (anonymous)",
                () =>
                    capturesService.findAllForJournal(
                        OWNER,
                        MEASURED_GAME,
                        undefined,
                    ),
            ],
            [
                "findAllForJournal (stranger)",
                () =>
                    capturesService.findAllForJournal(
                        OWNER,
                        MEASURED_GAME,
                        STRANGER,
                    ),
            ],
            [
                "findAllForJournal (0 captures, owner baseline)",
                () =>
                    capturesService.findAllForJournal(
                        OWNER,
                        BASELINE_GAME,
                        OWNER,
                    ),
            ],
        ];

        // Guard that the measured datasets are the ones this suite claims to measure.
        expect(measuredCaptureIds).toHaveLength(MEASURED_CAPTURE_COUNT);
        expect(expectedIdsFor(allLevels).length).toBe(
            CAPTURE_JOURNAL_MAX_ITEMS,
        );
        expect(expectedIdsFor(publicLevels).length).toBe(
            CAPTURE_JOURNAL_MAX_ITEMS,
        );
        expect(expectedIdsFor(followerLevels).length).toBe(
            CAPTURE_JOURNAL_MAX_ITEMS,
        );

        for (const [label, fn] of cases) {
            const { p95 } = await measure(label, fn);
            expect(p95).toBeLessThan(P95_CEILING_MS);
        }
    }, 300_000);
});
