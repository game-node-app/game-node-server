import "reflect-metadata";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { createConnection, Connection } from "mysql2/promise";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { BillingService } from "../billing/billing.service";
import { CAPTURE_FEED_MAX_GROUP_SIZE } from "../captures/captures.constants";
import { CapturesImageService } from "../captures/captures-image.service";
import { CapturesService } from "../captures/captures.service";
import { CaptureAlbumItem } from "../captures/entities/capture-album-item.entity";
import { CaptureAlbum } from "../captures/entities/capture-album.entity";
import { CaptureComment } from "../captures/entities/capture-comment.entity";
import { CaptureLike } from "../captures/entities/capture-like.entity";
import { CaptureSave } from "../captures/entities/capture-save.entity";
import { CaptureShowcase } from "../captures/entities/capture-showcase.entity";
import { CaptureSpoilerVote } from "../captures/entities/capture-spoiler-vote.entity";
import { Capture } from "../captures/entities/capture.entity";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { PostsFeedService } from "../posts/posts-feed/posts-feed.service";
import { PostsRepository } from "../posts/posts.repository";
import { PostsService } from "../posts/posts.service";
import { Profile } from "../profile/entities/profile.entity";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import { encodeFeedCursor } from "./feed-cursor.util";
import { FeedService } from "./feed.service";

const PERF_DATABASE = "feed_performance_test";
const ADMIN = { user: "root", password: "igdb-test-root" };
/** On the median: with 20 runs, p95 is the second slowest one and fails on shared CI runner noise. */
const MEDIAN_CEILING_MS = 100;
/**
 * Index rows and temporary rows the scans may read. `all` reads one page and never
 * the hidden rows in front of it; `following` also pays for up to 4,000 probes.
 */
const ROWS_READ_CEILING = { all: 2_000, following: 40_000 };
/** The first calls after a data change read a cold buffer pool; they are not measured. */
const WARMUP_RUNS = 5;
const RUNS = 20;

const GAME_BASE = 9_880_000;
const GAME_COUNT = 100;
const ROW_COUNT = 100_000;
const BURST_COUNT = 7_000;
const WRITE_RUNS = WARMUP_RUNS + RUNS;
const BASE_TS = "2030-01-01 00:00:00";
/** Inside the seeded timeline: a few pages below the newest row, and 70k rows deep. */
const CURSORS = {
    "near-top cursor": "2030-03-10 10:00:00.000000",
    "deep cursor": "2030-01-20 00:00:00.000000",
};

const userId = (n: number) =>
    `25600000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const userIds = (count: number, base: number) =>
    Array.from({ length: count }, (_, i) => userId(base + i));
/** 100 to 170 captures and posts each for the first 200, 41 for the others. */
const ACTIVE = userIds(1000, 1000);
const NOISE = userIds(100, 2000);
const EMPTY = userIds(1000, 3000);
/** Two captures and two posts each, older than everything else. */
const OLD = userIds(1000, 5000);
const ACTOR = userId(1);

const FOLLOW_COUNTS = [127, 128, 129, 200, 1000];
const VIEWERS: Record<string, { id: string; follows: string[] }> = {
    none: { id: userId(2), follows: [] },
    "1 old": { id: userId(3), follows: OLD.slice(0, 1) },
};
for (const [index, count] of FOLLOW_COUNTS.entries()) {
    const half = Math.floor(count / 2);
    VIEWERS[`${count} active`] = {
        id: userId(100 + index),
        follows: ACTIVE.slice(0, count),
    };
    VIEWERS[`${count} empty`] = {
        id: userId(200 + index),
        follows: EMPTY.slice(0, count),
    };
    VIEWERS[`${count} old`] = {
        id: userId(300 + index),
        follows: OLD.slice(0, count),
    };
    VIEWERS[`${count} mixed`] = {
        id: userId(400 + index),
        follows: [...ACTIVE.slice(0, half), ...OLD.slice(0, count - half)],
    };
}

const CAPTURE_COLS =
    "(id, profileUserId, gameId, originalFormat, mimeType, sizeBytes, width, height, moments, palette, visibility, processingStatus, capturedAt, createdAt, updatedAt)";
const CAPTURE_VALUES = `'PNG', 'image/webp', 1000, 1920, 1080, '[]', '["#112233"]', 'public', 'ready'`;
const POST_COLS = "(id, profileUserId, gameId, content, createdAt, updatedAt)";
const DIGITS =
    "(SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)";
const SEQ = `(SELECT a.n + 10*b.n + 100*c.n + 1000*d.n + 10000*e.n AS i
    FROM ${DIGITS} a CROSS JOIN ${DIGITS} b CROSS JOIN ${DIGITS} c CROSS JOIN ${DIGITS} d CROSS JOIN ${DIGITS} e) seq`;
const userIdSql = (n: string) =>
    `CONCAT('25600000-0000-4000-8000-', LPAD(${n}, 12, '0'))`;
/** One third for the 200 most active authors, one third for the other 800, one third nobody follows. */
const AUTHOR_SQL = `CASE seq.i % 3
    WHEN 0 THEN ${userIdSql("1000 + (seq.i DIV 3) % 200")}
    WHEN 1 THEN ${userIdSql("1200 + (seq.i DIV 3) % 800")}
    ELSE ${userIdSql("2000 + (seq.i DIV 3) % 100")} END`;

function percentile(samples: number[], p: number): number {
    const sorted = [...samples].sort((a, b) => a - b);
    return sorted[Math.ceil(sorted.length * p) - 1];
}

describe("feed performance (MySQL 8.4, 100k captures + 100k posts)", () => {
    let source: DataSource;
    let admin: Connection;
    let perfConnection: Connection;
    let capturesService: CapturesService;
    let postsService: PostsService;
    let postsFeedService: PostsFeedService;
    let feedService: FeedService;
    let queries: Array<{ sql: string; params: unknown[] }> | null = null;

    /** Service-level time, hydration included. */
    async function expectFast(label: string, run: () => Promise<unknown>) {
        for (let i = 0; i < WARMUP_RUNS; i++) await run();
        const samples: number[] = [];
        for (let i = 0; i < RUNS; i++) {
            const start = performance.now();
            await run();
            samples.push(performance.now() - start);
        }
        const median = percentile(samples, 0.5);
        console.log(
            `[feed perf] ${label.padEnd(60)} p50=${median.toFixed(1)}ms p95=${percentile(samples, 0.95).toFixed(1)}ms max=${Math.max(...samples).toFixed(1)}ms`,
        );
        expect({ label, fast: median < MEDIAN_CEILING_MS }).toEqual({
            label,
            fast: true,
        });
    }

    async function handlerReads(): Promise<number> {
        const [rows] = (await perfConnection.query(
            "SHOW SESSION STATUS LIKE 'Handler_read%'",
        )) as unknown as [Array<{ Value: string }>];
        return rows.reduce((sum, row) => sum + Number(row.Value), 0);
    }

    /** Explains the light scans that the service really sends, and counts the rows they read. */
    async function expectPlan(
        label: string,
        run: () => Promise<unknown>,
        expectedKeys: string[],
    ) {
        queries = [];
        await run();
        const scans = queries.filter(({ sql }) =>
            sql.includes("createdAtCursor"),
        );
        queries = null;
        const keys = new Set<string>();
        let rowsRead = 0;
        for (const { sql, params } of scans) {
            const [plan] = (await perfConnection.query(
                `EXPLAIN ${sql}`,
                params,
            )) as unknown as [Array<Record<string, unknown>>];
            for (const row of plan) {
                if (!["capture", "post", "p", "t"].includes(String(row.table)))
                    continue;
                expect(row.type).not.toBe("ALL");
                if (row.type !== "const") {
                    keys.add(String(row.key));
                    expect(String(row.Extra)).not.toContain("filesort");
                }
            }
            const before = await handlerReads();
            await perfConnection.query(sql, params);
            rowsRead += (await handlerReads()) - before;
        }
        console.log(
            `[feed perf][plan] ${label}: ${[...keys].join(", ")}, ${scans.length} scans, ${rowsRead} rows read`,
        );
        expect([...keys].sort()).toEqual([...expectedKeys].sort());
        expect(rowsRead).toBeLessThan(
            label.includes("following")
                ? ROWS_READ_CEILING.following
                : ROWS_READ_CEILING.all,
        );
    }

    const position = (createdAt: string) => ({
        createdAt,
        id: "ffffffff-ffff-4fff-bfff-ffffffffffff",
    });
    const feeds = {
        "/v1/feed": (viewer?: string, options: object = {}, at?: string) =>
            feedService.getFeed(
                {
                    criteria: viewer ? "following" : "all",
                    limit: 10,
                    cursor:
                        at &&
                        encodeFeedCursor({
                            version: 1,
                            posts: position(at),
                            captures: position(at),
                        }),
                    ...options,
                } as any,
                viewer,
            ),
        "/v1/captures/feed": (
            viewer?: string,
            options: object = {},
            at?: string,
        ) =>
            capturesService.getFeed(
                {
                    criteria: viewer ? "following" : "all",
                    limit: 10,
                    cursor:
                        at &&
                        Buffer.from(`${at}|${position(at).id}`).toString(
                            "base64url",
                        ),
                    ...options,
                } as any,
                viewer,
            ),
        "/v1/posts/feed": (
            viewer?: string,
            options: object = {},
            at?: string,
        ) =>
            postsFeedService.buildFeed(viewer, {
                criteria: viewer ? "following" : "all",
                limit: 10,
                lastCreatedAt: at && `${at.slice(0, 23).replace(" ", "T")}Z`,
                lastId: at && position(at).id,
                ...options,
            } as any),
    };

    /** Fronts of hidden captures do not touch the posts feed. */
    const feedsFor = (prefix: string) =>
        Object.entries(feeds).filter(
            ([name]) =>
                name !== "/v1/posts/feed" ||
                !/^(followers-only|attached) front/.test(prefix),
        );

    async function measureAll(prefix = "", cursors = false) {
        for (const [name, read] of feedsFor(prefix)) {
            await expectFast(`${prefix}${name} all`, () => read());
            if (!cursors) continue;
            for (const [cursorName, at] of Object.entries(CURSORS)) {
                await expectFast(`${prefix}${name} all, ${cursorName}`, () =>
                    read(undefined, {}, at),
                );
            }
        }
    }

    async function measureFollowing(
        viewers: string[],
        prefix = "",
        cursors = false,
    ) {
        for (const viewer of viewers) {
            const { id } = VIEWERS[viewer];
            for (const [name, read] of feedsFor(prefix)) {
                const label = `${prefix}${name} following ${viewer}`;
                await expectFast(label, () => read(id));
                if (!cursors) continue;
                for (const [cursorName, at] of Object.entries(CURSORS)) {
                    await expectFast(`${label}, ${cursorName}`, () =>
                        read(id, {}, at),
                    );
                }
            }
        }
    }

    const analyze = () =>
        source.query(
            "ANALYZE TABLE capture, post, post_capture, profile, user_follow, game",
        );

    beforeAll(async () => {
        const mysql = testEnvironment(process.env).mysql;
        const connection = { host: mysql.host, port: mysql.port, ...ADMIN };
        const startedAt = Date.now();
        admin = await createConnection(connection);
        await admin.query(`DROP DATABASE IF EXISTS \`${PERF_DATABASE}\``);
        await admin.query(
            `CREATE DATABASE \`${PERF_DATABASE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
        );
        source = await new DataSource({
            type: "mysql",
            host: mysql.host,
            port: mysql.port,
            username: ADMIN.user,
            password: ADMIN.password,
            database: PERF_DATABASE,
            timezone: "Z",
            dateStrings: ["DATE"],
            entities: [resolve(__dirname, "../**/*.entity.ts")],
        }).initialize();
        source.getMetadata("UserConnectionCredential").synchronize = false;
        source.getMetadata("PsnSystemCredential").synchronize = false;
        await source.synchronize();
        source.logger = {
            logQuery: (sql: string, params?: unknown[]) =>
                queries?.push({ sql, params: params ?? [] }),
            logQueryError: () => undefined,
            logQuerySlow: () => undefined,
            logSchemaBuild: () => undefined,
            logMigration: () => undefined,
            log: () => undefined,
        };
        perfConnection = await createConnection({
            ...connection,
            database: PERF_DATABASE,
        });
        await source.query(
            "INSERT IGNORE INTO game_platform (id, name, abbreviation) VALUES (6, 'PC (Microsoft Windows)', 'PC')",
        );
        await source.query("INSERT INTO game (id, name, slug) VALUES ?", [
            Array.from({ length: GAME_COUNT }, (_, i) => [
                GAME_BASE + i,
                `Feed Perf Game ${i}`,
                `feed-perf-game-${i}`,
            ]),
        ]);
        await source.query("INSERT INTO profile (userId, username) VALUES ?", [
            [
                ACTOR,
                ...ACTIVE,
                ...NOISE,
                ...EMPTY,
                ...OLD,
                ...Object.values(VIEWERS).map(({ id }) => id),
            ].map((id, index) => [id, `feedperf_${index}`]),
        ]);
        await source.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES ?",
            [
                Object.values(VIEWERS).flatMap(({ id, follows }) =>
                    follows.map((followed) => [id, followed]),
                ),
            ],
        );

        // Chunks keep each seeding transaction small.
        for (let start = 0; start < ROW_COUNT; start += 10_000) {
            const rows = `FROM ${SEQ} WHERE seq.i >= ${start} AND seq.i < ${start + 10_000}`;
            const captureAt = `TIMESTAMPADD(MINUTE, seq.i, '${BASE_TS}')`;
            const postAt = `TIMESTAMPADD(SECOND, seq.i * 60 + 30, '${BASE_TS}')`;
            await source.query(`INSERT INTO capture ${CAPTURE_COLS}
                SELECT UUID(), ${AUTHOR_SQL}, ${GAME_BASE} + seq.i % ${GAME_COUNT}, ${CAPTURE_VALUES}, ${captureAt}, ${captureAt}, ${captureAt} ${rows}`);
            await source.query(`INSERT INTO post ${POST_COLS}
                SELECT UUID(), ${AUTHOR_SQL}, ${GAME_BASE} + seq.i % ${GAME_COUNT}, '<p>perf post</p>', ${postAt}, ${postAt} ${rows}`);
        }
        const oldAt = "TIMESTAMPADD(MINUTE, seq.i, '2020-01-01')";
        const oldRows = `FROM ${SEQ} WHERE seq.i < 2000`;
        await source.query(`INSERT INTO capture ${CAPTURE_COLS}
            SELECT UUID(), ${userIdSql("5000 + seq.i % 1000")}, ${GAME_BASE} + seq.i % 2, ${CAPTURE_VALUES}, ${oldAt}, ${oldAt}, ${oldAt} ${oldRows}`);
        await source.query(`INSERT INTO post ${POST_COLS}
            SELECT UUID(), ${userIdSql("5000 + seq.i % 1000")}, ${GAME_BASE} + seq.i % 2, '<p>old post</p>', ${oldAt}, ${oldAt} ${oldRows}`);

        // The newest 10,000 captures belong to live posts.
        await source.query(`INSERT INTO post_capture (id, postId, captureId, position)
            SELECT UUID(), p.id, c.id, 0
            FROM capture c
            INNER JOIN post p ON p.createdAt = TIMESTAMPADD(SECOND, 30, c.createdAt)
            WHERE c.createdAt >= TIMESTAMPADD(MINUTE, ${ROW_COUNT - 10_000}, '${BASE_TS}')`);
        await source.query(
            "UPDATE capture c INNER JOIN post_capture pc ON pc.captureId = c.id SET c.inLivePost = 1",
        );
        const writeAt = "TIMESTAMPADD(SECOND, seq.i, '2028-01-01')";
        await source.query(
            `INSERT INTO capture ${CAPTURE_COLS}
            SELECT UUID(), ?, ${GAME_BASE}, ${CAPTURE_VALUES}, ${writeAt}, ${writeAt}, ${writeAt}
            FROM ${SEQ} WHERE seq.i < ${WRITE_RUNS * 10}`,
            [ACTOR],
        );
        await analyze();

        const billingStub = {
            isSupporter: async () => false,
            findSupporterUserIdsIn: async () => new Set<string>(),
        } as unknown as BillingService;
        const uploadStub = {
            saveBuffer: async () => ({}),
            delete: async () => undefined,
        } as unknown as UploadService;
        const translationStub = {
            enqueue: async () => undefined,
        } as unknown as ContentTranslationQueueService;
        capturesService = new CapturesService(
            source.getRepository(Capture),
            source.getRepository(CaptureLike),
            source.getRepository(CaptureSave),
            source.getRepository(CaptureComment),
            source.getRepository(CaptureSpoilerVote),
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
            {
                getPublicScreenshots: async () => ({ total: 0, items: [] }),
            } as unknown as SteamSyncService,
            billingStub,
            translationStub,
            { enqueue: async () => undefined } as any,
        );
        const queue = {
            register: () => undefined,
            addTrackingJob: () => undefined,
            enqueueEvaluation: () => undefined,
        };
        postsService = new PostsService(
            new PostsRepository(source.manager),
            queue as any,
            translationStub as any,
            capturesService,
            undefined,
            queue as any,
        );
        postsFeedService = new PostsFeedService(postsService);
        feedService = new FeedService(source, postsService, capturesService);
        console.log(
            `[feed perf] seeded in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
        );
    }, 180_000);

    afterAll(async () => {
        if (perfConnection) await perfConnection.end();
        if (source?.isInitialized) await source.destroy();
        if (admin) {
            await admin.query(`DROP DATABASE IF EXISTS \`${PERF_DATABASE}\``);
            await admin.end();
        }
    }, 60_000);

    const ALL_KEYS = [
        "IDX_capture_inlive_vis_created",
        "IDX_post_deleted_created_id",
    ];
    const FOLLOWING_KEYS = [
        "IDX_capture_profile_inlive_created",
        "IDX_post_profile_deleted_created_id",
    ];

    async function expectPlans(prefix = "") {
        for (const at of [undefined, ...Object.values(CURSORS)]) {
            const suffix = at ? `, cursor ${at}` : "";
            await expectPlan(
                `${prefix}/v1/feed all${suffix}`,
                () => feeds["/v1/feed"](undefined, {}, at),
                ALL_KEYS,
            );
            await expectPlan(
                `${prefix}/v1/captures/feed all${suffix}`,
                () => feeds["/v1/captures/feed"](undefined, {}, at),
                ["IDX_capture_vis_status_created"],
            );
        }
        for (const viewer of [
            "1 old",
            "200 active",
            "1000 active",
            "1000 old",
        ]) {
            const { id } = VIEWERS[viewer];
            await expectPlan(
                `${prefix}/v1/feed following ${viewer}`,
                () => feeds["/v1/feed"](id),
                FOLLOWING_KEYS,
            );
            await expectPlan(
                `${prefix}/v1/captures/feed following ${viewer}`,
                () => feeds["/v1/captures/feed"](id),
                FOLLOWING_KEYS.slice(0, 1),
            );
        }
    }

    it("reads ordered indexes and few rows in every scan", async () => {
        await expectPlans();
    }, 60_000);

    it("keeps criteria all under 100 ms at the median", async () => {
        await measureAll("", true);
    }, 60_000);

    it("keeps following under 100 ms at the median for every follow count and activity", async () => {
        const mostCounts = Object.keys(VIEWERS).filter(
            (name) => name !== "1000 active",
        );
        await measureFollowing(mostCounts);
        await measureFollowing(["1000 active"], "", true);
    }, 90_000);

    it("keeps the posts of a game or a profile under 100 ms at the median", async () => {
        const filters = {
            "one game": { gameId: GAME_BASE },
            "active profile": { profileUserId: ACTOR },
            "old profile": { profileUserId: OLD[0] },
        };
        for (const [name, filter] of Object.entries(filters)) {
            for (const [page, at] of [
                ["first page", undefined],
                ...Object.entries(CURSORS),
            ]) {
                await expectFast(`/v1/feed/posts ${name}, ${page}`, () =>
                    feedService.getPosts(
                        {
                            ...filter,
                            limit: 10,
                            cursor:
                                at &&
                                encodeFeedCursor({
                                    version: 1,
                                    posts: position(at),
                                    captures: null,
                                }),
                        },
                        ACTOR,
                    ),
                );
            }
        }
    }, 60_000);

    it("keeps a pinned postId under 100 ms at the median", async () => {
        const [oldPost] = await source.query(
            "SELECT id FROM post WHERE profileUserId = ? LIMIT 1",
            [OLD[0]],
        );
        for (const name of ["/v1/feed", "/v1/posts/feed"] as const) {
            for (const viewer of [undefined, "200 active", "200 old"]) {
                await expectFast(
                    `${name} ${viewer ? `following ${viewer}` : "all"}, old postId`,
                    () =>
                        feeds[name](viewer && VIEWERS[viewer].id, {
                            postId: oldPost.id,
                        }),
                );
            }
        }
    }, 60_000);

    it("keeps creating and deleting a post with 10 captures under 100 ms at the median", async () => {
        const captures: Array<{ id: string }> = await source.query(
            "SELECT id FROM capture WHERE profileUserId = ?",
            [ACTOR],
        );
        const postIds: string[] = [];
        await expectFast("create post with 10 captures", async () => {
            const post = await postsService.create(ACTOR, {
                content: "<p>create benchmark</p>",
                gameId: GAME_BASE,
                captureIds: captures.splice(0, 10).map(({ id }) => id),
            });
            expect(post.captures).toHaveLength(10);
            postIds.push(post.id);
        });
        await expectFast("delete post with 10 captures", () =>
            postsService.delete(ACTOR, postIds.pop()!),
        );
    }, 60_000);

    it("bounds a 7000-capture burst and keeps it under 100 ms at the median", async () => {
        const at = "TIMESTAMPADD(SECOND, seq.i, '2031-01-01')";
        // Followed by nobody, then by the viewers with active authors.
        for (const author of [NOISE[0], ACTIVE[0]]) {
            await source.query(
                `INSERT INTO capture ${CAPTURE_COLS}
                SELECT UUID(), ?, ${GAME_BASE}, ${CAPTURE_VALUES}, ${at}, ${at}, ${at}
                FROM ${SEQ} WHERE seq.i < ${BURST_COUNT}`,
                [author],
            );
            await analyze();
            const prefix =
                author === NOISE[0] ? "unfollowed burst: " : "followed burst: ";
            const page = await feeds["/v1/feed"]();
            expect(
                page.data.map((item) => item.captureGroup?.captures.length),
            ).toEqual(Array(10).fill(CAPTURE_FEED_MAX_GROUP_SIZE));
            await expectFast(`${prefix}/v1/feed all`, () =>
                feeds["/v1/feed"](),
            );
            await expectFast(`${prefix}/v1/feed all, limit 50`, () =>
                feeds["/v1/feed"](undefined, { limit: 50 }),
            );
            await expectFast(`${prefix}/v1/captures/feed all`, () =>
                feeds["/v1/captures/feed"](),
            );
            await expectFast(`${prefix}/v1/captures/feed all, limit 50`, () =>
                feeds["/v1/captures/feed"](undefined, { limit: 50 }),
            );
            await measureFollowing(["1000 active"], prefix);
            const viewer = VIEWERS["1000 active"].id;
            for (const name of ["/v1/feed", "/v1/captures/feed"] as const) {
                const first = await feeds[name](viewer);
                expect(first.nextCursor).toBeTruthy();
                await expectFast(
                    `${prefix}${name} following 1000 active, next page`,
                    () => feeds[name](viewer, { cursor: first.nextCursor }),
                );
            }
            await source.query(
                "DELETE FROM capture WHERE createdAt >= '2031-01-01'",
            );
        }
    }, 90_000);

    it("keeps the largest page and a busy comment thread under 100 ms at the median", async () => {
        const viewer = VIEWERS["1000 active"].id;
        // The newest 50 posts carry ten captures each; the newest one has 5,000 comments.
        await source.query(`INSERT INTO post_capture (id, postId, captureId, position)
            SELECT UUID(), p.id, c.id, c.rn - (p.rn - 1) * 9
            FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY createdAt DESC, id DESC) rn FROM post LIMIT 50) p
            INNER JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY createdAt, id) rn FROM capture WHERE profileUserId = '${ACTIVE[0]}' OR profileUserId = '${ACTIVE[1]}' OR profileUserId = '${ACTIVE[2]}' LIMIT 450) c
                ON c.rn > (p.rn - 1) * 9 AND c.rn <= p.rn * 9`);
        await source.query(
            `INSERT INTO post_comment (id, content, profileUserId, postId)
            SELECT UUID(), 'comment', ?, (SELECT id FROM post ORDER BY createdAt DESC, id DESC LIMIT 1)
            FROM ${SEQ} WHERE seq.i < 5000`,
            [ACTOR],
        );
        await analyze();
        const page = await feeds["/v1/feed"](undefined, { limit: 50 });
        expect(page.data[0].post?.commentsCount).toBe(5000);
        expect(page.data.map((item) => item.post?.captures.length)).toEqual(
            Array(50).fill(10),
        );
        await expectFast("full posts: /v1/feed all, limit 50", () =>
            feeds["/v1/feed"](undefined, { limit: 50 }),
        );
        for (const name of ["/v1/feed", "/v1/posts/feed"] as const) {
            await expectFast(
                `full posts: ${name} following 1000 active, limit 50`,
                () => feeds[name](viewer, { limit: 50 }),
            );
        }
        await source.query("DELETE FROM post_comment");
    }, 60_000);

    it("skips 90k hidden rows in front of the feed", async () => {
        const front = `WHERE createdAt >= TIMESTAMPADD(MINUTE, ${ROW_COUNT / 10}, '${BASE_TS}')`;
        const viewers = ["1000 active", "200 old"];
        await source.query(`UPDATE post SET deletedAt = createdAt ${front}`);
        // Alternating private and processing captures.
        await source.query(
            `UPDATE capture SET visibility = IF(MINUTE(createdAt) % 2, 'private', 'public'),
                processingStatus = IF(MINUTE(createdAt) % 2, 'ready', 'processing') ${front}`,
        );
        await analyze();
        await expectPlans("hidden front: ");
        await measureAll("hidden front: ");
        await measureFollowing(viewers, "hidden front: ");

        await source.query(
            `UPDATE capture SET visibility = 'followers', processingStatus = 'ready' ${front}`,
        );
        await analyze();
        await measureAll("followers-only front: ");
        await measureFollowing(viewers, "followers-only front: ");

        await source.query(
            `UPDATE capture SET visibility = 'public', inLivePost = 1 ${front}`,
        );
        await analyze();
        await expectPlan(
            "attached front: /v1/feed all",
            () => feeds["/v1/feed"](),
            ALL_KEYS,
        );
        await measureAll("attached front: ");
        await measureFollowing(viewers, "attached front: ");
    }, 120_000);
});
