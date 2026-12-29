import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { createConnection, Connection } from "mysql2/promise";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { BillingService } from "../billing/billing.service";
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
import { Profile } from "../profile/entities/profile.entity";
import { PostsRepository } from "../posts/posts.repository";
import { PostsService } from "../posts/posts.service";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import { FeedService } from "./feed.service";
import {
    findFollowingCaptures,
    findFollowingPosts,
} from "./following-feed-query.util";

const DATABASE = "feed_property_test";
const GAME_BASE = 9_881_000;
const BASE_MICROS = Date.UTC(2026, 0, 1, 12, 0, 0) * 1000;
const SEEDS = 15;

function mulberry32(seed: number) {
    return function () {
        let t = (seed += 0x6d2b79f5);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function ts(micros: number): string {
    const date = new Date(Math.floor(micros / 1000));
    const iso = date.toISOString();
    const fraction = String(micros % 1_000_000).padStart(6, "0");
    return `${iso.slice(0, 10)} ${iso.slice(11, 19)}.${fraction}`;
}

describe("combined feed randomized pagination property (MySQL 8.4)", () => {
    let source: DataSource;
    let admin: Connection;
    let feedService: FeedService;
    let postsService: PostsService;

    beforeAll(async () => {
        const mysql = testEnvironment(process.env).mysql;
        admin = await createConnection({
            host: mysql.host,
            port: mysql.port,
            user: "root",
            password: "igdb-test-root",
        });
        await admin.query(`DROP DATABASE IF EXISTS \`${DATABASE}\``);
        await admin.query(
            `CREATE DATABASE \`${DATABASE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
        );
        source = await new DataSource({
            type: "mysql",
            host: mysql.host,
            port: mysql.port,
            username: "root",
            password: "igdb-test-root",
            database: DATABASE,
            timezone: "Z",
            dateStrings: ["DATE"],
            entities: [resolve(__dirname, "../**/*.entity.ts")],
        }).initialize();
        source.getMetadata("UserConnectionCredential").synchronize = false;
        source.getMetadata("PsnSystemCredential").synchronize = false;
        await source.synchronize();
        await source.query(
            "INSERT IGNORE INTO game_platform (id, name, abbreviation) VALUES (6, 'PC (Microsoft Windows)', 'PC')",
        );
        await source.query(
            "INSERT INTO game (id, name, slug) VALUES (?, 'Prop A', 'prop-a'), (?, 'Prop B', 'prop-b'), (?, 'Prop C', 'prop-c')",
            [GAME_BASE, GAME_BASE + 1, GAME_BASE + 2],
        );
        const billing = {
            isSupporter: async () => false,
            findSupporterUserIdsIn: async () => new Set<string>(),
        } as unknown as BillingService;
        const capturesService = new CapturesService(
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
            {
                saveBuffer: async () => ({}),
                delete: async () => undefined,
            } as unknown as UploadService,
            new CapturesImageService(),
            {
                getPublicScreenshots: async () => ({ total: 0, items: [] }),
            } as unknown as SteamSyncService,
            billing,
            {
                enqueue: async () => undefined,
            } as unknown as ContentTranslationQueueService,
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
            { enqueue: async () => undefined } as any,
            capturesService,
            undefined,
            queue as any,
        );
        feedService = new FeedService(source, postsService, capturesService);
    }, 120_000);

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
        if (admin) {
            await admin.query(`DROP DATABASE IF EXISTS \`${DATABASE}\``);
            await admin.end();
        }
    });

    async function clearData() {
        await source.query("DELETE FROM post_capture");
        await source.query("DELETE FROM post");
        await source.query("DELETE FROM capture");
        await source.query("DELETE FROM user_follow");
        await source.query("DELETE FROM profile");
    }

    async function runSeed(seed: number) {
        const rnd = mulberry32(seed);
        const failures: string[] = [];
        const fail = (message: string, detail?: unknown) =>
            failures.push(
                `${message}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`,
            );
        await clearData();
        const authors = Array.from(
            { length: 3 + Math.floor(rnd() * 3) },
            () => randomUUID(),
        );
        for (const [index, author] of authors.entries()) {
            await source.query(
                "INSERT INTO profile (userId, username) VALUES (?, ?)",
                [author, `u${seed}_${index}`],
            );
        }
        const viewer = authors[0];
        const followed = authors
            .slice(1)
            .filter(() => rnd() < 0.5);
        for (const followedId of followed) {
            await source.query(
                "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
                [viewer, followedId],
            );
        }
        const followingAuthors = new Set<string>([viewer, ...followed]);
        const gameIds = [GAME_BASE, GAME_BASE + 1, GAME_BASE + 2];
        const buckets = Array.from(
            { length: 12 },
            (_, index) =>
                BASE_MICROS -
                index * 37_000_000 +
                Math.floor(rnd() * 1_000_000),
        );
        const pickTime = () => buckets[Math.floor(rnd() * buckets.length)];

        const postCount = 4 + Math.floor(rnd() * 12);
        const posts: Array<{
            id: string;
            author: string;
            gameId: number;
            content: string;
            created: string;
            deletedAt: string | null;
        }> = [];
        for (let index = 0; index < postCount; index++) {
            const id = randomUUID();
            const author = authors[Math.floor(rnd() * authors.length)];
            const gameId = gameIds[Math.floor(rnd() * gameIds.length)];
            const kind = rnd();
            const content =
                kind < 0.2
                    ? ""
                    : kind < 0.3
                      ? "<p>&nbsp;</p>"
                      : `<p>post ${seed}-${index}</p>`;
            const created = ts(pickTime());
            const deletedAt = rnd() < 0.1 ? created : null;
            await source.query(
                "INSERT INTO post (id, content, profileUserId, gameId, deletedAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)",
                [id, content, author, gameId, deletedAt, created, created],
            );
            posts.push({ id, author, gameId, content, created, deletedAt });
        }

        const captureCount = 8 + Math.floor(rnd() * 24);
        const captures: Array<{
            id: string;
            author: string;
            gameId: number;
            created: string;
            capturedAt: string;
            visibility: string;
            processing: string;
        }> = [];
        for (let index = 0; index < captureCount; index++) {
            const id = randomUUID();
            const author = authors[Math.floor(rnd() * authors.length)];
            const gameId = gameIds[Math.floor(rnd() * gameIds.length)];
            const created = ts(pickTime());
            const capturedAt = rnd() < 0.7 ? created : ts(pickTime());
            const visRoll = rnd();
            const visibility =
                visRoll < 0.75
                    ? "public"
                    : visRoll < 0.9
                      ? "followers"
                      : "private";
            const processing = rnd() < 0.95 ? "ready" : "processing";
            await source.query(
                "INSERT INTO capture (id, profileUserId, gameId, originalFormat, mimeType, sizeBytes, width, height, moments, palette, visibility, processingStatus, capturedAt, createdAt, updatedAt) VALUES (?, ?, ?, 'PNG', 'image/webp', 1000, 1920, 1080, '[]', '[\"#112233\"]', ?, ?, ?, ?, ?)",
                [
                    id,
                    author,
                    gameId,
                    visibility,
                    processing,
                    capturedAt,
                    created,
                    created,
                ],
            );
            captures.push({
                id,
                author,
                gameId,
                created,
                capturedAt,
                visibility,
                processing,
            });
        }

        for (const capture of captures) {
            if (rnd() < 0.25) {
                const livePosts = posts.filter((post) => !post.deletedAt);
                if (livePosts.length) {
                    const post =
                        livePosts[Math.floor(rnd() * livePosts.length)];
                    const [existing] = await source.query(
                        "SELECT COALESCE(MAX(position), -1) AS position FROM post_capture WHERE postId = ?",
                        [post.id],
                    );
                    const [has] = await source.query(
                        "SELECT 1 FROM post_capture WHERE postId = ? AND captureId = ?",
                        [post.id, capture.id],
                    );
                    if (!has) {
                        await source.query(
                            "INSERT INTO post_capture (id, postId, captureId, position) VALUES (?, ?, ?, ?)",
                            [
                                randomUUID(),
                                post.id,
                                capture.id,
                                Number(existing.position) + 1,
                            ],
                        );
                    }
                }
            }
        }
        await source.query(
            "UPDATE capture c SET c.inLivePost = EXISTS (SELECT 1 FROM post_capture pc JOIN post p ON p.id = pc.postId AND p.deletedAt IS NULL WHERE pc.captureId = c.id)",
        );

        const livePosts = posts.filter((post) => !post.deletedAt);
        const livePostIds = livePosts.map((post) => post.id);
        const attachedCaptureIds = new Set<string>();
        if (livePostIds.length) {
            const rows = await source.query(
                "SELECT captureId FROM post_capture WHERE postId IN (?)",
                [livePostIds],
            );
            for (const row of rows) {
                attachedCaptureIds.add(String(row.captureId).toLowerCase());
            }
        }
        const postPublicCaptureCount = new Map<string, number>();
        if (livePostIds.length) {
            const rows = await source.query(
                "SELECT pc.postId, COUNT(*) AS count FROM post_capture pc JOIN capture c ON c.id = pc.captureId WHERE pc.postId IN (?) AND c.visibility = 'public' AND c.processingStatus = 'ready' GROUP BY pc.postId",
                [livePostIds],
            );
            for (const row of rows) {
                postPublicCaptureCount.set(
                    String(row.postId),
                    Number(row.count),
                );
            }
        }
        const visiblePosts = livePosts.filter((post) => {
            const content = post.content;
            const hasText =
                content
                    .replace(
                        /<\/?[A-Za-z](?:[^>"']|"[^"]*"|'[^']*')*>/g,
                        "",
                    )
                    .replace(
                        /&(?:nbsp|ensp|emsp|thinsp|#160|#8194|#8195|#8201|#x0*a0);/gi,
                        "",
                    )
                    .trim().length > 0 ||
                /<img(?:\s|\/|>)/i.test(content);
            return hasText || (postPublicCaptureCount.get(post.id) ?? 0) > 0;
        });
        const sortedPosts = [...visiblePosts].sort((left, right) =>
            left.created === right.created
                ? left.id < right.id
                    ? 1
                    : -1
                : left.created < right.created
                  ? 1
                  : -1,
        );
        const visibleCaptures = captures
            .filter(
                (capture) =>
                    capture.visibility === "public" &&
                    capture.processing === "ready" &&
                    !attachedCaptureIds.has(capture.id.toLowerCase()),
            )
            .sort((left, right) =>
                left.created === right.created
                    ? left.id < right.id
                        ? 1
                        : -1
                    : left.created < right.created
                      ? 1
                      : -1,
            );
        const groups: Array<{
            head: (typeof captures)[number];
            tail: (typeof captures)[number];
            rows: Array<(typeof captures)[number]>;
        }> = [];
        for (const capture of visibleCaptures) {
            const current = groups[groups.length - 1];
            if (
                current &&
                current.tail.author === capture.author &&
                current.tail.gameId === capture.gameId
            ) {
                const previousTime = Date.parse(
                    `${(current.tail.capturedAt ?? current.tail.created).replace(" ", "T")}Z`,
                );
                const currentTime = Date.parse(
                    `${(capture.capturedAt ?? capture.created).replace(" ", "T")}Z`,
                );
                if (
                    Math.abs(currentTime - previousTime) <=
                    2 * 60 * 60 * 1000
                ) {
                    current.rows.push(capture);
                    current.tail = capture;
                    continue;
                }
            }
            groups.push({
                head: capture,
                tail: capture,
                rows: [capture],
            });
        }
        const modelItems = [
            ...sortedPosts.map((post) => ({
                type: "post" as const,
                key: { created: post.created, id: post.id },
                id: post.id,
            })),
            ...groups.map((group) => ({
                type: "captures" as const,
                key: { created: group.head.created, id: group.head.id },
                id: group.head.id,
            })),
        ].sort((left, right) =>
            left.key.created === right.key.created
                ? left.key.id < right.key.id
                    ? 1
                    : left.key.id > right.key.id
                      ? -1
                      : 0
                : left.key.created < right.key.created
                  ? 1
                  : -1,
        );

        const limit = 1 + Math.floor(rnd() * 5);
        const seen: Array<{
            type: "post" | "captures";
            id: string;
            ids?: string[];
        }> = [];
        let cursor: string | undefined;
        let pages = 0;
        let hasNext = true;
        while (hasNext) {
            const response = await feedService.getFeed({
                criteria: "all",
                limit,
                cursor,
            } as any);
            for (const item of response.data) {
                if (item.type === "post") {
                    seen.push({ type: "post", id: item.post!.id });
                } else {
                    seen.push({
                        type: "captures",
                        id: item.captureGroup!.captures.at(-1)!.id,
                        ids: item.captureGroup!.captures.map(
                            (capture) => capture.id,
                        ),
                    });
                }
            }
            for (let index = 1; index < response.data.length; index++) {
                const previous = new Date(
                    response.data[index - 1].createdAt,
                ).getTime();
                const current = new Date(
                    response.data[index].createdAt,
                ).getTime();
                if (previous < current) {
                    fail(`seed ${seed} order decreased`, {
                        page: pages,
                        previous,
                        current,
                    });
                }
            }
            if (response.hasNextPage) {
                if (!response.nextCursor) fail(`seed ${seed} missing nextCursor`);
                cursor = response.nextCursor ?? undefined;
            } else if (response.nextCursor !== null) {
                fail(`seed ${seed} nextCursor not null at end`);
            }
            hasNext = response.hasNextPage;
            if (++pages > 500) {
                fail(`seed ${seed} did not terminate`);
                break;
            }
        }
        const seenPostIds = seen
            .filter((item) => item.type === "post")
            .map((item) => item.id)
            .sort();
        const expectedPostIds = visiblePosts.map((post) => post.id).sort();
        if (
            JSON.stringify(seenPostIds) !== JSON.stringify(expectedPostIds)
        ) {
            fail(`seed ${seed} post set mismatch`, {
                seenPostIds,
                expectedPostIds,
            });
        }
        const seenCaptureIds = seen
            .filter((item) => item.type === "captures")
            .flatMap((item) => item.ids ?? [])
            .sort();
        const expectedCaptureIds = visibleCaptures
            .map((capture) => capture.id)
            .sort();
        if (
            JSON.stringify(seenCaptureIds) !==
            JSON.stringify(expectedCaptureIds)
        ) {
            fail(`seed ${seed} capture set mismatch`, {
                seenCaptureIds,
                expectedCaptureIds,
            });
        }
        if (new Set(seenPostIds).size !== seenPostIds.length) {
            fail(`seed ${seed} duplicate post`);
        }
        if (new Set(seenCaptureIds).size !== seenCaptureIds.length) {
            fail(`seed ${seed} duplicate capture`);
        }
        const seenHeads = seen.map((item) =>
            item.type === "post" ? `post:${item.id}` : `capture:${item.id}`,
        );
        const expectedHeads = modelItems.map((item) =>
            item.type === "post"
                ? `post:${item.id}`
                : `capture:${item.id}`,
        );
        if (JSON.stringify(seenHeads) !== JSON.stringify(expectedHeads)) {
            fail(`seed ${seed} item order mismatch`, {
                limit,
                seenHeads,
                expectedHeads,
            });
        }
        const seenGroups = seen
            .filter((item) => item.type === "captures")
            .map((item) => item.ids);
        const expectedGroups = groups.map((group) =>
            group.rows.map((capture) => capture.id).reverse(),
        );
        if (JSON.stringify(seenGroups) !== JSON.stringify(expectedGroups)) {
            fail(`seed ${seed} group composition mismatch`, {
                seenGroups,
                expectedGroups,
            });
        }

        if (visiblePosts.length > 0) {
            const pin =
                visiblePosts[Math.floor(rnd() * visiblePosts.length)];
            const page1 = await feedService.getFeed({
                criteria: "all",
                limit,
                postId: pin.id,
            } as any);
            if (
                page1.data.length === 0 ||
                page1.data[0].type !== "post" ||
                page1.data[0].post!.id !== pin.id
            ) {
                fail(`seed ${seed} pinned not first`, {
                    pin: pin.id,
                    first: page1.data[0],
                });
            }
            const pinnedPostIds: string[] = [];
            let pinnedCursor: string | undefined;
            let pinnedHasNext = true;
            let pinnedPages = 0;
            while (pinnedHasNext) {
                const response = await feedService.getFeed({
                    criteria: "all",
                    limit,
                    cursor: pinnedCursor,
                    postId: pin.id,
                } as any);
                for (const item of response.data) {
                    if (item.type === "post") {
                        pinnedPostIds.push(item.post!.id);
                    }
                }
                if (response.hasNextPage) {
                    pinnedCursor = response.nextCursor ?? undefined;
                } else if (response.nextCursor !== null) {
                    fail(`seed ${seed} pin cursor not null`);
                }
                pinnedHasNext = response.hasNextPage;
                if (++pinnedPages > 500) {
                    fail(`seed ${seed} pinned walk did not terminate`);
                    break;
                }
            }
            if (
                pinnedPostIds.filter((id) => id === pin.id).length !== 1
            ) {
                fail(`seed ${seed} pinned post count != 1`, {
                    pin: pin.id,
                    pinnedPostIds,
                });
            }
            const expectedPinnedPostIds = visiblePosts
                .map((post) => post.id)
                .sort();
            if (
                JSON.stringify(pinnedPostIds.sort()) !==
                JSON.stringify(expectedPinnedPostIds)
            ) {
                fail(`seed ${seed} pinned walk post set mismatch`, {
                    pinnedPostIds,
                    expectedPinnedPostIds,
                });
            }
        }

        const followingPosts = visiblePosts.filter((post) =>
            followingAuthors.has(post.author),
        );
        const followingCaptures = captures.filter(
            (capture) =>
                capture.processing === "ready" &&
                (capture.visibility === "public" ||
                    capture.visibility === "followers") &&
                followingAuthors.has(capture.author) &&
                !attachedCaptureIds.has(capture.id.toLowerCase()),
        );
        const sortedFollowingPosts = [...followingPosts].sort((left, right) =>
            left.created === right.created
                ? left.id < right.id
                    ? 1
                    : -1
                : left.created < right.created
                  ? 1
                  : -1,
        );
        const sortedFollowingCaptures = [...followingCaptures].sort(
            (left, right) =>
                left.created === right.created
                    ? left.id < right.id
                        ? 1
                        : -1
                    : left.created < right.created
                      ? 1
                      : -1,
        );
        const followingGroups: Array<{
            head: (typeof captures)[number];
            tail: (typeof captures)[number];
            rows: Array<(typeof captures)[number]>;
        }> = [];
        for (const capture of sortedFollowingCaptures) {
            const current = followingGroups[followingGroups.length - 1];
            if (
                current &&
                current.rows.length < 50 &&
                current.tail.author === capture.author &&
                current.tail.gameId === capture.gameId
            ) {
                const previousTime = Date.parse(
                    `${(current.tail.capturedAt ?? current.tail.created).replace(" ", "T")}Z`,
                );
                const currentTime = Date.parse(
                    `${(capture.capturedAt ?? capture.created).replace(" ", "T")}Z`,
                );
                if (
                    Math.abs(currentTime - previousTime) <=
                    2 * 60 * 60 * 1000
                ) {
                    current.rows.push(capture);
                    current.tail = capture;
                    continue;
                }
            }
            followingGroups.push({
                head: capture,
                tail: capture,
                rows: [capture],
            });
        }
        const followingModelItems = [
            ...sortedFollowingPosts.map((post) => ({
                type: "post" as const,
                key: { created: post.created, id: post.id },
                id: post.id,
            })),
            ...followingGroups.map((group) => ({
                type: "captures" as const,
                key: { created: group.head.created, id: group.head.id },
                id: group.head.id,
            })),
        ].sort((left, right) =>
            left.key.created === right.key.created
                ? left.key.id < right.key.id
                    ? 1
                    : left.key.id > right.key.id
                      ? -1
                      : 0
                : left.key.created < right.key.created
                  ? 1
                  : -1,
        );
        for (const followingLimit of [1, 2, 5]) {
            const followingSeen: Array<{
                type: "post" | "captures";
                id: string;
                ids?: string[];
            }> = [];
            let followingCursor: string | undefined;
            let followingHasNext = true;
            let followingPages = 0;
            while (followingHasNext) {
                const response = await feedService.getFeed({
                    criteria: "following",
                    limit: followingLimit,
                    cursor: followingCursor,
                } as any, viewer);
                for (const item of response.data) {
                    if (item.type === "post") {
                        followingSeen.push({ type: "post", id: item.post!.id });
                    } else {
                        followingSeen.push({
                            type: "captures",
                            id: item.captureGroup!.captures.at(-1)!.id,
                            ids: item.captureGroup!.captures.map(
                                (capture) => capture.id,
                            ),
                        });
                    }
                }
                if (response.hasNextPage) {
                    followingCursor = response.nextCursor ?? undefined;
                    if (!followingCursor) {
                        fail(`seed ${seed} following missing cursor`);
                    }
                } else if (response.nextCursor !== null) {
                    fail(`seed ${seed} following cursor not null`);
                }
                followingHasNext = response.hasNextPage;
                if (++followingPages > 500) {
                    fail(`seed ${seed} following walk did not terminate`);
                    break;
                }
            }
            const followingSeenHeads = followingSeen.map((item) =>
                item.type === "post" ? `post:${item.id}` : `capture:${item.id}`,
            );
            const followingExpectedHeads = followingModelItems.map((item) =>
                item.type === "post" ? `post:${item.id}` : `capture:${item.id}`,
            );
            if (
                JSON.stringify(followingSeenHeads) !==
                JSON.stringify(followingExpectedHeads)
            ) {
                fail(`seed ${seed} following order mismatch`, {
                    limit: followingLimit,
                    followingSeenHeads,
                    followingExpectedHeads,
                });
            }
            const followingEmittedCaptureIds = followingSeen
                .filter((item) => item.type === "captures")
                .flatMap((item) => item.ids ?? [])
                .sort();
            const followingExpectedCaptureIds = sortedFollowingCaptures
                .map((capture) => capture.id)
                .sort();
            if (
                JSON.stringify(followingEmittedCaptureIds) !==
                JSON.stringify(followingExpectedCaptureIds)
            ) {
                fail(`seed ${seed} following capture set mismatch`, {
                    limit: followingLimit,
                    followingEmittedCaptureIds,
                    followingExpectedCaptureIds,
                });
            }
            if (
                new Set(followingEmittedCaptureIds).size !==
                followingEmittedCaptureIds.length
            ) {
                fail(`seed ${seed} following duplicate capture`);
            }
            const followingEmittedGroups = followingSeen
                .filter((item) => item.type === "captures")
                .map((item) => item.ids);
            const followingExpectedGroups = followingGroups.map((group) =>
                group.rows.map((capture) => capture.id).reverse(),
            );
            if (
                JSON.stringify(followingEmittedGroups) !==
                JSON.stringify(followingExpectedGroups)
            ) {
                fail(`seed ${seed} following group composition mismatch`, {
                    limit: followingLimit,
                });
            }
        }
        // Last: it deletes a post, and the walks above compare with the seeded data.
        if (visiblePosts.length >= 2) {
            const page1 = await feedService.getFeed({
                criteria: "all",
                limit: 2,
            } as any);
            const emittedPostIds = new Set(
                page1.data
                    .filter((item) => item.type === "post")
                    .map((item) => item.post!.id),
            );
            const victim =
                visiblePosts.find((post) => !emittedPostIds.has(post.id)) ??
                visiblePosts[visiblePosts.length - 1];
            await postsService.delete(victim.author, victim.id);
            const rest = page1.data.map((item) =>
                item.type === "post"
                    ? `post:${item.post!.id}`
                    : `capgroup:${item.captureGroup!.captures.at(-1)!.id}`,
            );
            let deleteCursor = page1.nextCursor ?? undefined;
            let deleteHasNext = page1.hasNextPage;
            let guard = 0;
            while (deleteHasNext) {
                const response = await feedService.getFeed({
                    criteria: "all",
                    limit: 2,
                    cursor: deleteCursor,
                } as any);
                for (const item of response.data) {
                    rest.push(
                        item.type === "post"
                            ? `post:${item.post!.id}`
                            : `capgroup:${item.captureGroup!.captures.at(-1)!.id}`,
                    );
                }
                deleteHasNext = response.hasNextPage;
                deleteCursor = response.nextCursor ?? undefined;
                if (++guard > 500) {
                    fail(`seed ${seed} delete walk did not terminate`);
                    break;
                }
            }
            if (new Set(rest).size !== rest.length) {
                fail(`seed ${seed} delete walk repeated`, { rest });
            }
        }

        return failures;
    }

    it(
        "matches the brute-force feed model across seeded random datasets",
        async () => {
            const failures: string[] = [];
            for (let seed = 1; seed <= SEEDS; seed++) {
                failures.push(...(await runSeed(seed)));
            }
            expect(failures).toEqual([]);
        },
        120_000,
    );

    it(
        "returns the same following rows and order as a plain ORDER BY ... LIMIT query",
        async () => {
            const failures: string[] = [];
            const fail = (message: string, detail?: unknown) =>
                failures.push(
                    `${message}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`,
                );
            let queryCount = 0;
            const query = (sql: string, params: unknown[]) => {
                queryCount++;
                return source.query(sql, params);
            };
            const passes = { one: 0, more: 0 };
            const compare = async (
                label: string,
                options: unknown,
                find: () => Promise<Array<{ id: string; createdAtCursor: string }>>,
                referenceSql: string,
                referenceParams: unknown[],
            ) => {
                queryCount = 0;
                const actual = await find();
                if (queryCount > 1) passes.more++;
                else passes.one++;
                const expected = await source.query(
                    referenceSql,
                    referenceParams,
                );
                const keys = (rows: typeof actual) =>
                    rows.map((row) => `${row.createdAtCursor}|${row.id}`);
                if (keys(actual).join() !== keys(expected).join()) {
                    fail(`${label} mismatch`, {
                        options,
                        actual: keys(actual),
                        expected: keys(expected),
                    });
                }
            };
            const CURSOR_SQL =
                "createdAt <= ? AND (createdAt < ? OR id < ?)";
            const cursorParams = (cursor: { createdAt: string; id: string }) => [
                cursor.createdAt,
                cursor.createdAt,
                cursor.id,
            ];
            const COLUMNS =
                "id, DATE_FORMAT(createdAt, '%Y-%m-%d %H:%i:%s.%f') AS createdAtCursor";
            for (let seed = 1; seed <= 12; seed++) {
                const rnd = mulberry32(1000 + seed);
                await clearData();
                const authorCount = 4 + Math.floor(rnd() * 5);
                const authors = Array.from(
                    { length: authorCount },
                    () => randomUUID(),
                );
                for (const [index, author] of authors.entries()) {
                    await source.query(
                        "INSERT INTO profile (userId, username) VALUES (?, ?)",
                        [author, `diff${seed}_${index}`],
                    );
                }
                const gameIds = [GAME_BASE, GAME_BASE + 1, GAME_BASE + 2];
                const buckets = Array.from(
                    { length: 6 },
                    (_, index) => BASE_MICROS - index * 60_000_000,
                );
                // Squared: a few authors own most rows, so one author can fill a page.
                const pickAuthor = () =>
                    authors[Math.floor(rnd() ** 2 * authors.length)];
                const pickTime = () =>
                    buckets[Math.floor(rnd() * buckets.length)];
                const postIds: string[] = [];
                const postCount = 60 + Math.floor(rnd() * 60);
                for (let index = 0; index < postCount; index++) {
                    const id = randomUUID();
                    postIds.push(id);
                    const author = pickAuthor();
                    const gameId =
                        gameIds[Math.floor(rnd() * gameIds.length)];
                    const created = ts(pickTime());
                    const deletedAt = rnd() < 0.25 ? created : null;
                    await source.query(
                        "INSERT INTO post (id, content, profileUserId, gameId, deletedAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        [id, `<p>p${index}</p>`, author, gameId, deletedAt, created, created],
                    );
                }
                const captureCount = 80 + Math.floor(rnd() * 80);
                for (let index = 0; index < captureCount; index++) {
                    const id = randomUUID();
                    const author = pickAuthor();
                    const gameId =
                        gameIds[Math.floor(rnd() * gameIds.length)];
                    const created = ts(pickTime());
                    const capturedAt = rnd() < 0.8 ? created : ts(pickTime());
                    const visRoll = rnd();
                    const visibility =
                        visRoll < 0.6
                            ? "public"
                            : visRoll < 0.85
                              ? "followers"
                              : "private";
                    const processing = rnd() < 0.85 ? "ready" : "processing";
                    const inLivePost = rnd() < 0.2 ? 1 : 0;
                    await source.query(
                        "INSERT INTO capture (id, profileUserId, gameId, originalFormat, mimeType, sizeBytes, width, height, moments, palette, visibility, processingStatus, inLivePost, capturedAt, createdAt, updatedAt) VALUES (?, ?, ?, 'PNG', 'image/webp', 1000, 1920, 1080, '[]', '[\"#112233\"]', ?, ?, ?, ?, ?, ?)",
                        [
                            id,
                            author,
                            gameId,
                            visibility,
                            processing,
                            inLivePost,
                            capturedAt,
                            created,
                            created,
                        ],
                    );
                }
                const viewer = authors[0];
                for (let combo = 0; combo < 10; combo++) {
                    const followCount = 1 + Math.floor(rnd() * authors.length);
                    const shuffled = [...authors].sort(() => rnd() - 0.5);
                    const authorIds = [
                        viewer,
                        ...new Set(
                            shuffled.slice(0, followCount).concat([viewer]),
                        ),
                    ];
                    const cursorChoice = rnd();
                    const captureCursor =
                        cursorChoice < 0.3
                            ? null
                            : {
                                  createdAt: ts(pickTime()),
                                  id: randomUUID(),
                              };
                    const postCursor =
                        cursorChoice < 0.3
                            ? null
                            : {
                                  createdAt: ts(pickTime()),
                                  id: randomUUID(),
                              };
                    const limit = [1, 5, 17, 40][Math.floor(rnd() * 4)];
                    const captureOptions = {
                        authorIds,
                        viewerUserId: viewer,
                        ownPrivateAllowed: rnd() < 0.5,
                        excludeCapturesInPosts: rnd() < 0.5,
                        cursor: captureCursor,
                        limit,
                    };
                    await compare(
                        "captures",
                        captureOptions,
                        () => findFollowingCaptures(query, captureOptions),
                        `SELECT ${COLUMNS} FROM capture
                         WHERE profileUserId IN (?) AND processingStatus = 'ready'
                             AND (visibility IN ('public', 'followers')${captureOptions.ownPrivateAllowed ? " OR profileUserId = ?" : ""})
                             ${captureOptions.excludeCapturesInPosts ? "AND inLivePost = 0" : ""}
                             ${captureCursor ? `AND ${CURSOR_SQL}` : ""}
                         ORDER BY createdAt DESC, id DESC LIMIT ?`,
                        [
                            authorIds,
                            ...(captureOptions.ownPrivateAllowed
                                ? [viewer]
                                : []),
                            ...(captureCursor
                                ? cursorParams(captureCursor)
                                : []),
                            limit,
                        ],
                    );

                    const postOptions = {
                        authorIds,
                        cursor: postCursor,
                        excludePostId:
                            rnd() < 0.5
                                ? postIds[Math.floor(rnd() * postIds.length)]
                                : null,
                        gameId:
                            rnd() < 0.3
                                ? gameIds[Math.floor(rnd() * gameIds.length)]
                                : undefined,
                        limit,
                    };
                    await compare(
                        "posts",
                        postOptions,
                        () => findFollowingPosts(query, postOptions),
                        `SELECT ${COLUMNS} FROM post
                         WHERE profileUserId IN (?) AND deletedAt IS NULL
                             ${postOptions.excludePostId ? "AND id <> ?" : ""}
                             ${postOptions.gameId ? "AND gameId = ?" : ""}
                             ${postCursor ? `AND ${CURSOR_SQL}` : ""}
                         ORDER BY createdAt DESC, id DESC LIMIT ?`,
                        [
                            authorIds,
                            ...(postOptions.excludePostId
                                ? [postOptions.excludePostId]
                                : []),
                            ...(postOptions.gameId ? [postOptions.gameId] : []),
                            ...(postCursor ? cursorParams(postCursor) : []),
                            limit,
                        ],
                    );
                }
            }
            expect(failures.slice(0, 5)).toEqual([]);
            // Reads of one pass and of several passes must be covered.
            expect(passes.one).toBeGreaterThan(10);
            expect(passes.more).toBeGreaterThan(10);
        },
        120_000,
    );
});
