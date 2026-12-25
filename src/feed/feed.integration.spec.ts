import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { HttpException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { createConnection, Connection } from "mysql2/promise";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { BillingService } from "../billing/billing.service";
import { CaptureVisibility } from "../captures/captures.constants";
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
import { ReviewsService } from "../reviews/reviews.service";
import { Profile } from "../profile/entities/profile.entity";
import { Post } from "../posts/entity/post.entity";
import { PostsFeedService } from "../posts/posts-feed/posts-feed.service";
import { PostsFeedCriteria } from "../posts/posts-feed/dto/get-posts-feed.dto";
import { PostsRepository } from "../posts/posts.repository";
import { PostsService } from "../posts/posts.service";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import { FeedService } from "./feed.service";
import type { FeedItemDto } from "./dto/feed-response.dto";

const GAME_A = 99410001;
const GAME_B = 99410002;
const GAME_C = 99410003;
const FEED_DATABASE = "feed_integration_test";

describe("combined feed (MySQL 8.4)", () => {
    let source: DataSource;
    let admin: Connection;
    let capturesService: CapturesService;
    let postsService: PostsService;
    let postsFeedService: PostsFeedService;
    let feedService: FeedService;
    let queryLog: string[] = [];
    const userIds: string[] = [];

    beforeAll(async () => {
        const mysql = testEnvironment(process.env).mysql;
        admin = await createConnection({
            host: mysql.host,
            port: mysql.port,
            user: "root",
            password: "igdb-test-root",
        });
        await admin.query(`DROP DATABASE IF EXISTS \`${FEED_DATABASE}\``);
        await admin.query(
            `CREATE DATABASE \`${FEED_DATABASE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
        );
        source = await new DataSource({
            type: "mysql",
            host: mysql.host,
            port: mysql.port,
            username: "root",
            password: "igdb-test-root",
            database: FEED_DATABASE,
            timezone: "Z",
            dateStrings: ["DATE"],
            entities: [resolve(__dirname, "../**/*.entity.ts")],
        }).initialize();
        source.getMetadata("UserConnectionCredential").synchronize = false;
        source.getMetadata("PsnSystemCredential").synchronize = false;
        await source.synchronize();
        source.logger = {
            logQuery: (query: string) => queryLog.push(query),
            logQueryError: () => undefined,
            logQuerySlow: () => undefined,
            logSchemaBuild: () => undefined,
            logMigration: () => undefined,
            log: () => undefined,
        };
        await source.query(
            "INSERT IGNORE INTO game_platform (id, name, abbreviation) VALUES (6, 'PC (Microsoft Windows)', 'PC')",
        );
        await source.query(
            "INSERT IGNORE INTO game (id, name, slug) VALUES (?, 'Feed A', 'feed-a'), (?, 'Feed B', 'feed-b'), (?, 'Feed C', 'feed-c')",
            [GAME_A, GAME_B, GAME_C],
        );
        const billing = {
            isSupporter: async () => false,
            findSupporterUserIdsIn: async () => new Set<string>(),
        } as unknown as BillingService;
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
            register: jest.fn(),
            addTrackingJob: jest.fn(),
            enqueueEvaluation: jest.fn(),
        };
        const postsRepository = new PostsRepository(source.manager);
        postsService = new PostsService(
            postsRepository,
            queue as any,
            { enqueue: async () => undefined } as any,
            capturesService,
            undefined,
            queue as any,
        );
        postsFeedService = new PostsFeedService(postsService);
        feedService = new FeedService(source, postsService, capturesService);
    }, 120_000);

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
        if (admin) {
            await admin.query(`DROP DATABASE IF EXISTS \`${FEED_DATABASE}\``);
            await admin.end();
        }
    });

    beforeEach(async () => {
        queryLog = [];
        await source.query("DELETE FROM post_capture");
        await source.query("DELETE FROM post");
        await source.query("DELETE FROM capture");
    });

    async function createUser(prefix = "feed_user"): Promise<string> {
        const userId = randomUUID();
        userIds.push(userId);
        await source.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [userId, `${prefix}_${userId.slice(0, 8)}`],
        );
        return userId;
    }

    async function seedCapture(
        ownerId: string,
        overrides: Partial<Capture> = {},
    ): Promise<Capture> {
        return source.getRepository(Capture).save(
            source.getRepository(Capture).create({
                id: randomUUID(),
                profileUserId: ownerId,
                gameId: GAME_A,
                storageKey: "feed-capture.webp",
                originalFormat: "PNG",
                mimeType: "image/webp",
                sizeBytes: 1024,
                width: 1920,
                height: 1080,
                moments: [],
                palette: ["#112233"],
                visibility: CaptureVisibility.PUBLIC,
                ...overrides,
            }),
        );
    }

    async function setCreatedAt(table: "post" | "capture", id: string, value: string) {
        await source.query(
            `UPDATE ${table} SET createdAt = ? WHERE id = ?`,
            [value, id],
        );
    }

    it("shows time that two sources measured once in posts, captures and reviews", async () => {
        const userId = await createUser();
        await source.query(
            "INSERT INTO user_playtime (source, profileUserId, gameId, totalPlaytimeSeconds, platformId) VALUES ('desktop', ?, ?, 5400, 6), ('retroachievements', ?, ?, 5000, 6)",
            [userId, GAME_A, userId, GAME_A],
        );
        const entryId = randomUUID();
        await source.query("INSERT INTO library (userId) VALUES (?)", [userId]);
        await source.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status, visibility) VALUES (?, ?, ?, 'playing', 'public')",
            [entryId, GAME_A, userId],
        );

        const captures = capturesService as any;
        expect(await captures.resolvePlaytime(userId, GAME_A)).toEqual({
            minutes: 90,
            source: "desktop",
        });
        expect(
            await captures.loadViewerPlaytimeMinutes(userId, [GAME_A]),
        ).toEqual(new Map([[GAME_A, 90]]));
        expect(
            await (postsService as any).resolvePostPlaytimeMinutes(
                source.manager,
                userId,
                GAME_A,
            ),
        ).toBe(90);
        const contexts = await (
            ReviewsService.prototype as any
        ).resolveFeedAuthorContexts.call(
            {
                libraryAccessService: {
                    resolve: async () => ({
                        audience: "owner",
                        libraryVisibility: "public",
                    }),
                },
                reviewsRepository: { manager: source.manager },
            },
            [{ profileUserId: userId, gameId: GAME_A, profile: { userId } }],
            userId,
        );
        expect(contexts.get(`${userId}:${GAME_A}`)).toMatchObject({
            playtimeSeconds: 5400,
            platform: "PC",
        });
    });

    async function walkFeed(
        options: {
            criteria?: "all" | "following";
            limit: number;
            postId?: string;
            viewer?: string;
        },
        maxPages = 200,
    ): Promise<{ items: FeedItemDto[]; pages: FeedItemDto[][]; pageSizes: number[] }> {
        const items: FeedItemDto[] = [];
        const pages: FeedItemDto[][] = [];
        const pageSizes: number[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < maxPages; page++) {
            const response = await feedService.getFeed(
                {
                    criteria: options.criteria ?? "all",
                    limit: options.limit,
                    cursor,
                    postId: options.postId,
                } as any,
                options.viewer,
            );
            pages.push(response.data);
            pageSizes.push(response.data.length);
            expect(response.data.length).toBeLessThanOrEqual(options.limit);
            const ids = response.data.map((item) => item.id);
            expect(new Set(ids).size).toBe(ids.length);
            // The pinned post leads page 1 whatever its date.
            const firstOrdered = options.postId && page === 0 ? 2 : 1;
            for (let i = firstOrdered; i < response.data.length; i++) {
                const previous = response.data[i - 1];
                const current = response.data[i];
                expect(Date.parse(String(previous.createdAt))).toBeGreaterThanOrEqual(
                    Date.parse(String(current.createdAt)),
                );
            }
            items.push(...response.data);
            if (!response.hasNextPage) {
                expect(response.nextCursor).toBeNull();
                break;
            }
            expect(response.nextCursor).toEqual(expect.any(String));
            cursor = response.nextCursor!;
            if (page === maxPages - 1) {
                throw new Error("feed pagination did not terminate");
            }
        }
        return { items, pages, pageSizes };
    }

    function expectedCaptureIdsFromItems(items: FeedItemDto[]): string[] {
        return items.flatMap((item) =>
            item.type === "captures"
                ? (item.captureGroup?.captures ?? []).map((capture) => capture.id)
                : [],
        );
    }

    function postIdsFromItems(items: FeedItemDto[]): string[] {
        return items
            .filter((item) => item.type === "post")
            .map((item) => item.post!.id);
    }

    it("paginates the whole feed with limits 1, 2, 3 and 10 over mixed identical createdAt values", async () => {
        const authorA = await createUser("a");
        const authorB = await createUser("b");
        const authorC = await createUser("c");
        const sameTime = "2026-03-01 12:00:00.123456";

        const posts: Post[] = [];
        for (let i = 0; i < 4; i++) {
            posts.push(
                await postsService.create(
                    i % 2 === 0 ? authorA : authorB,
                    { content: `<p>post ${i}</p>`, gameId: GAME_A },
                ),
            );
        }
        const postCapture = await seedCapture(authorA);
        const mixedPost = await postsService.create(authorA, {
            content: "<p>with capture</p>",
            gameId: GAME_A,
            captureIds: [postCapture.id],
        });
        posts.push(mixedPost);

        const captures: Capture[] = [];
        for (let i = 0; i < 6; i++) {
            captures.push(
                await seedCapture(i % 2 === 0 ? authorB : authorC, {
                    gameId: GAME_B,
                    createdAt: new Date("2026-03-01T12:00:00.123456Z"),
                }),
            );
        }
        // Burst group of three captures from one author/game within two hours.
        const burst = [
            await seedCapture(authorC, {
                gameId: GAME_C,
                capturedAt: new Date("2026-02-20T12:00:00.000Z"),
            }),
            await seedCapture(authorC, {
                gameId: GAME_C,
                capturedAt: new Date("2026-02-20T11:30:00.000Z"),
            }),
            await seedCapture(authorC, {
                gameId: GAME_C,
                capturedAt: new Date("2026-02-20T11:00:00.000Z"),
            }),
        ];

        for (const post of posts) {
            await setCreatedAt("post", post.id, sameTime);
        }
        for (const capture of captures) {
            await setCreatedAt("capture", capture.id, sameTime);
        }
        for (let i = 0; i < burst.length; i++) {
            await setCreatedAt(
                "capture",
                burst[i].id,
                `2026-02-20 1${2 - i}:00:00.000000`,
            );
        }

        const expectedPostIds = new Set(posts.map((post) => post.id));
        const expectedCaptureIds = new Set([
            ...captures.map((capture) => capture.id),
            ...burst.map((capture) => capture.id),
        ]);
        // The capture attached to a live post is not also a capture feed item.
        expect(expectedCaptureIds.has(postCapture.id)).toBe(false);

        const baseline = await walkFeed({ limit: 10 });
        const baselineTypes = baseline.items.map((item) => item.id);

        expect(new Set(postIdsFromItems(baseline.items))).toEqual(expectedPostIds);
        expect(new Set(expectedCaptureIdsFromItems(baseline.items))).toEqual(
            expectedCaptureIds,
        );
        for (const post of posts) {
            const item = baseline.items.find(
                (entry) => entry.type === "post" && entry.post!.id === post.id,
            )!;
            expect(item.post!.content).toBe(post.content);
            expect(item.post!.author?.userId).toBe(post.profileUserId);
            expect(item.post!.game?.id).toBe(post.gameId);
            expect(item.post!.playtimeMinutesAtPost).toBe(
                post.playtimeMinutesAtPost,
            );
            expect(item.post!.likesCount).toBe(0);
            expect(item.post!.commentsCount).toBe(0);
            expect(item.post!.isLiked).toBe(false);
        }
        const mixedItem = baseline.items.find(
            (entry) => entry.type === "post" && entry.post!.id === mixedPost.id,
        )!;
        expect(mixedItem.post!.captures.map((capture) => capture.id)).toEqual([
            postCapture.id,
        ]);
        const burstGroup = baseline.items.find(
            (entry) =>
                entry.type === "captures" &&
                entry.captureGroup!.captures.some(
                    (capture) => capture.id === burst[0].id,
                ),
        )!;
        expect(burstGroup.captureGroup!.captures.map((capture) => capture.id)).toEqual(
            burst.map((capture) => capture.id),
        );
        expect(burstGroup.captureGroup!.author.userId).toBe(authorC);

        for (const limit of [1, 2, 3, 10]) {
            const result = await walkFeed({ limit });
            expect(result.items.map((item) => item.id)).toEqual(baselineTypes);
            expect(new Set(postIdsFromItems(result.items))).toEqual(
                expectedPostIds,
            );
            expect(
                new Set(expectedCaptureIdsFromItems(result.items)),
            ).toEqual(expectedCaptureIds);
            expect(result.items).toHaveLength(baselineTypes.length);
        }
    }, 120_000);

    it("does not duplicate or skip when new rows are inserted between pages", async () => {
        const author = await createUser("insert");
        const posts = [];
        for (let i = 0; i < 4; i++) {
            posts.push(
                await postsService.create(author, {
                    content: `<p>insert ${i}</p>`,
                    gameId: GAME_A,
                }),
            );
        }
        const captures = [];
        for (let i = 0; i < 4; i++) {
            const capture = await seedCapture(author, { gameId: GAME_B });
            await setCreatedAt(
                "capture",
                capture.id,
                `2026-02-01 00:0${i}:00.000000`,
            );
            captures.push(capture);
        }
        for (let i = 0; i < posts.length; i++) {
            await setCreatedAt(
                "post",
                posts[i].id,
                `2026-02-01 00:0${i + 5}:00.000000`,
            );
        }
        const expectedPostIds = new Set(posts.map((post) => post.id));
        const expectedCaptureIds = new Set(
            captures.map((capture) => capture.id),
        );

        const page1 = await feedService.getFeed(
            { criteria: "all", limit: 2 } as any,
        );
        expect(page1.hasNextPage).toBe(true);

        const newerPost = await postsService.create(author, {
            content: "<p>newer</p>",
            gameId: GAME_A,
        });
        await setCreatedAt("post", newerPost.id, "2026-02-02 00:00:00.000000");
        const newerCapture = await seedCapture(author, { gameId: GAME_C });
        await setCreatedAt(
            "capture",
            newerCapture.id,
            "2026-02-02 00:00:00.000000",
        );

        const seen = [...page1.data];
        let cursor = page1.nextCursor!;
        let hasNext = page1.hasNextPage;
        let guard = 0;
        while (hasNext) {
            const page = await feedService.getFeed({
                criteria: "all",
                limit: 2,
                cursor,
            } as any);
            seen.push(...page.data);
            cursor = page.nextCursor!;
            hasNext = page.hasNextPage;
            if (++guard > 50) throw new Error("did not terminate");
        }
        expect(guard).toBeLessThan(50);
        const ids = seen.map((item) => item.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).not.toContain(`post:${newerPost.id}`);
        expect(expectedCaptureIdsFromItems(seen)).not.toContain(
            newerCapture.id,
        );
        expect(expectedCaptureIdsFromItems(seen).sort()).toEqual(
            [...expectedCaptureIds].sort(),
        );
        expect(postIdsFromItems(seen).sort()).toEqual([...expectedPostIds].sort());
    }, 120_000);

    it("ends a page of bursts at the last full card when the page cap is reached and still terminates", async () => {
        const author = await createUser("cap");
        const newestPost = await postsService.create(author, {
            content: "<p>newest</p>",
            gameId: GAME_A,
        });
        await setCreatedAt("post", newestPost.id, "2026-01-05 00:00:00.000000");
        const olderPost = await postsService.create(author, {
            content: "<p>older</p>",
            gameId: GAME_A,
        });
        await setCreatedAt("post", olderPost.id, "2025-01-01 00:00:00.000000");

        const captures: Capture[] = [];
        const base = Date.parse("2026-01-04T00:00:00.000Z");
        for (let i = 0; i < 620; i++) {
            const capture = await seedCapture(author, { gameId: GAME_B });
            captures.push(capture);
            await setCreatedAt(
                "capture",
                capture.id,
                new Date(base - i * 60_000).toISOString().replace("T", " ").replace("Z", ""),
            );
        }

        const page1 = await feedService.getFeed({
            criteria: "all",
            limit: 50,
        } as any);
        // 500 captures fill the page before its limit; the older post waits behind the unread burst.
        expect(page1.data[0].id).toBe(`post:${newestPost.id}`);
        expect(
            page1.data.slice(1).map((item) => item.captureGroup?.captures.length),
        ).toEqual(Array(10).fill(50));
        expect(page1.hasNextPage).toBe(true);
        expect(page1.nextCursor).toEqual(expect.any(String));

        const walk = await walkFeed({ limit: 50 });
        const allPostIds = postIdsFromItems(walk.items);
        expect(allPostIds).toContain(newestPost.id);
        expect(allPostIds).toContain(olderPost.id);
        // A burst larger than one group splits every 50 captures from its head; no id repeats.
        const emittedCaptureIds = expectedCaptureIdsFromItems(walk.items);
        expect(emittedCaptureIds).toEqual(captures.map((capture) => capture.id));
        const groupSizes = walk.items
            .filter((item) => item.type === "captures")
            .map((item) => item.captureGroup!.captures.length);
        expect(groupSizes).toEqual([...Array(12).fill(50), 20]);
        const olderPostIndex = walk.items.findIndex(
            (item) => item.type === "post" && item.post!.id === olderPost.id,
        );
        const lastCaptureIndex = walk.items.findLastIndex(
            (item) => item.type === "captures",
        );
        expect(olderPostIndex).toBeGreaterThan(lastCaptureIndex);
        const ids = walk.items.map((item) => item.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(walk.pages).toHaveLength(2);

        // Page size and page cap change where pages end, never where groups split.
        for (const options of [
            { limit: 1 },
            { limit: 3 },
            { limit: 10 },
            { limit: 2, criteria: "following" as const, viewer: author },
        ]) {
            const other = await walkFeed(options);
            expect(other.items.map((item) => item.id)).toEqual(ids);
        }
        const groupIds: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await capturesService.getFeed({
                criteria: "all",
                limit: 3,
                cursor,
            } as any);
            groupIds.push(...page.data.map((group) => `captures:${group.id}`));
            cursor = page.nextCursor ?? undefined;
        } while (cursor);
        expect(groupIds).toEqual(ids.filter((id) => id.startsWith("captures:")));
    }, 120_000);

    it("excludes captures attached to live posts and restores them after soft delete", async () => {
        const author = await createUser("exclude");
        const capture = await seedCapture(author);
        const post = await postsService.create(author, {
            content: "<p>has capture</p>",
            gameId: GAME_A,
            captureIds: [capture.id],
        });

        const live = await walkFeed({ limit: 10 });
        expect(expectedCaptureIdsFromItems(live.items)).not.toContain(
            capture.id,
        );
        const livePost = live.items.find(
            (item) => item.type === "post" && item.post!.id === post.id,
        );
        expect(livePost?.post?.captures.map((item) => item.id)).toEqual([
            capture.id,
        ]);

        await postsService.delete(author, post.id);

        const afterDelete = await walkFeed({ limit: 10 });
        expect(afterDelete.items.some((item) => item.id === `post:${post.id}`)).toBe(
            false,
        );
        expect(expectedCaptureIdsFromItems(afterDelete.items)).toContain(
            capture.id,
        );
    }, 120_000);

    it("excludes a capture that is part of a group when it belongs to a live post", async () => {
        const author = await createUser("partial");
        const first = await seedCapture(author, {
            gameId: GAME_C,
            capturedAt: new Date("2026-01-20T12:00:00.000Z"),
        });
        const second = await seedCapture(author, {
            gameId: GAME_C,
            capturedAt: new Date("2026-01-20T11:30:00.000Z"),
        });
        const third = await seedCapture(author, {
            gameId: GAME_C,
            capturedAt: new Date("2026-01-20T11:00:00.000Z"),
        });
        await setCreatedAt("capture", first.id, "2026-01-20 12:00:00.000000");
        await setCreatedAt("capture", second.id, "2026-01-20 11:30:00.000000");
        await setCreatedAt("capture", third.id, "2026-01-20 11:00:00.000000");
        const post = await postsService.create(author, {
            content: "<p>middle</p>",
            gameId: GAME_A,
            captureIds: [second.id],
        });

        const result = await walkFeed({ limit: 10 });
        const captureIds = expectedCaptureIdsFromItems(result.items);
        expect(captureIds).toContain(first.id);
        expect(captureIds).toContain(third.id);
        expect(captureIds).not.toContain(second.id);
        const groupItem = result.items.find(
            (item) =>
                item.type === "captures" &&
                item.captureGroup!.captures.some(
                    (capture) => capture.id === first.id,
                ),
        )!;
        expect(groupItem.captureGroup!.captures.map((capture) => capture.id)).toEqual([
            first.id,
            third.id,
        ]);
        const postItem = result.items.find(
            (item) => item.type === "post" && item.post!.id === post.id,
        )!;
        expect(postItem.post!.captures.map((capture) => capture.id)).toEqual([
            second.id,
        ]);
    }, 120_000);

    it("rejects following without a session", async () => {
        try {
            await feedService.getFeed({ criteria: "following" } as any, undefined);
            throw new Error("expected rejection");
        } catch (error) {
            expect(error).toBeInstanceOf(HttpException);
            const status = (error as HttpException).getStatus();
            expect([400, 401]).toContain(status);
        }
    });

    it("shows only the viewer's own items in following when following nobody", async () => {
        const viewer = await createUser("lonely");
        const other = await createUser("other");
        const ownPost = await postsService.create(viewer, {
            content: "<p>mine</p>",
            gameId: GAME_A,
        });
        const ownCapture = await seedCapture(viewer, { gameId: GAME_B });
        const otherPost = await postsService.create(other, {
            content: "<p>theirs</p>",
            gameId: GAME_A,
        });
        const otherCapture = await seedCapture(other, { gameId: GAME_B });

        const result = await walkFeed({
            criteria: "following",
            viewer,
            limit: 10,
        });
        const postIds = postIdsFromItems(result.items);
        const captureIds = expectedCaptureIdsFromItems(result.items);
        expect(postIds).toContain(ownPost.id);
        expect(captureIds).toContain(ownCapture.id);
        expect(postIds).not.toContain(otherPost.id);
        expect(captureIds).not.toContain(otherCapture.id);
        expect(postIds.every((id) => id === ownPost.id)).toBe(true);
        expect(captureIds.every((id) => id === ownCapture.id)).toBe(true);
    }, 120_000);

    it("shows followers-only captures to followers in following, never in all, and never private", async () => {
        const author = await createUser("visibility");
        const follower = await createUser("follower");
        await source.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
            [follower, author],
        );
        const followersCapture = await seedCapture(author, {
            gameId: GAME_B,
            visibility: CaptureVisibility.FOLLOWERS,
        });
        const privateCapture = await seedCapture(author, {
            gameId: GAME_C,
            visibility: CaptureVisibility.PRIVATE,
        });
        const ownPrivate = await seedCapture(follower, {
            gameId: GAME_B,
            visibility: CaptureVisibility.PRIVATE,
        });

        const all = await walkFeed({ limit: 10, viewer: follower });
        const allCaptures = expectedCaptureIdsFromItems(all.items);
        expect(allCaptures).not.toContain(followersCapture.id);
        expect(allCaptures).not.toContain(privateCapture.id);
        expect(allCaptures).not.toContain(ownPrivate.id);

        const anonymousAll = await walkFeed({ limit: 10 });
        expect(expectedCaptureIdsFromItems(anonymousAll.items)).not.toContain(
            followersCapture.id,
        );

        const following = await walkFeed({
            criteria: "following",
            viewer: follower,
            limit: 10,
        });
        const followingCaptures = expectedCaptureIdsFromItems(following.items);
        expect(followingCaptures).toContain(followersCapture.id);
        expect(followingCaptures).not.toContain(privateCapture.id);
        expect(followingCaptures).not.toContain(ownPrivate.id);
    }, 120_000);

    it("pins postId first on page 1 and never repeats it on later pages", async () => {
        const author = await createUser("pinned");
        const p1 = await postsService.create(author, {
            content: "<p>one</p>",
            gameId: GAME_A,
        });
        const p2 = await postsService.create(author, {
            content: "<p>two</p>",
            gameId: GAME_A,
        });
        const p3 = await postsService.create(author, {
            content: "<p>three</p>",
            gameId: GAME_A,
        });
        await setCreatedAt("post", p1.id, "2026-02-01 00:00:00.000000");
        await setCreatedAt("post", p2.id, "2026-02-02 00:00:00.000000");
        await setCreatedAt("post", p3.id, "2026-02-03 00:00:00.000000");

        const page1 = await feedService.getFeed({
            criteria: "all",
            limit: 2,
            postId: p1.id,
        } as any);
        expect(page1.data[0].id).toBe(`post:${p1.id}`);
        expect(page1.data).toHaveLength(2);
        expect(page1.hasNextPage).toBe(true);
        expect(page1.data.map((item) => item.post?.id)).toEqual([
            p1.id,
            p3.id,
        ]);

        const page2 = await feedService.getFeed({
            criteria: "all",
            limit: 2,
            cursor: page1.nextCursor!,
            postId: p1.id,
        } as any);
        expect(page2.data.some((item) => item.post?.id === p1.id)).toBe(false);
        expect(page2.data.map((item) => item.post?.id)).toEqual([
            p2.id,
        ]);
        expect(page2.hasNextPage).toBe(false);

        const unknown = await walkFeed({
            limit: 10,
            postId: randomUUID(),
        });
        expect(postIdsFromItems(unknown.items)).toEqual(
            expect.arrayContaining([p1.id, p2.id, p3.id]),
        );
    }, 120_000);

    it("pins postId in following only when the viewer is or follows the author", async () => {
        const viewer = await createUser("fv");
        const followed = await createUser("fd");
        const foreign = await createUser("fr");
        await source.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
            [viewer, followed],
        );
        const foreignPost = await postsService.create(foreign, {
            content: "<p>foreign</p>",
            gameId: GAME_A,
        });
        const followedOlder = await postsService.create(followed, {
            content: "<p>followed older</p>",
            gameId: GAME_A,
        });
        const followedNewer = await postsService.create(followed, {
            content: "<p>followed newer</p>",
            gameId: GAME_A,
        });
        const ownPost = await postsService.create(viewer, {
            content: "<p>own</p>",
            gameId: GAME_A,
        });
        await setCreatedAt("post", foreignPost.id, "2026-02-05 00:00:00.000000");
        await setCreatedAt("post", followedOlder.id, "2026-02-01 00:00:00.000000");
        await setCreatedAt("post", followedNewer.id, "2026-02-02 00:00:00.000000");
        await setCreatedAt("post", ownPost.id, "2026-02-03 00:00:00.000000");

        const ignored = await feedService.getFeed(
            {
                criteria: "following",
                limit: 2,
                postId: foreignPost.id,
            } as any,
            viewer,
        );
        expect(postIdsFromItems(ignored.data)).not.toContain(foreignPost.id);
        expect(postIdsFromItems(ignored.data)).toEqual([ownPost.id, followedNewer.id]);

        const pinnedFollowed = await feedService.getFeed(
            {
                criteria: "following",
                limit: 2,
                postId: followedOlder.id,
            } as any,
            viewer,
        );
        expect(postIdsFromItems(pinnedFollowed.data)).toEqual([
            followedOlder.id,
            ownPost.id,
        ]);

        const pinnedOwn = await feedService.getFeed(
            {
                criteria: "following",
                limit: 2,
                postId: ownPost.id,
            } as any,
            viewer,
        );
        expect(postIdsFromItems(pinnedOwn.data)[0]).toBe(ownPost.id);
        expect(new Set(postIdsFromItems(pinnedOwn.data)).size).toBe(
            pinnedOwn.data.length,
        );
    }, 120_000);

    it("walks following feeds to the end for a small follow list, with filters and a pinned post", async () => {
        const viewer = await createUser("smallv");
        const followed = await createUser("smallf");
        await source.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
            [viewer, followed],
        );
        const stranger = await createUser("smalls");
        const posts: Post[] = [];
        const captureIds: string[] = [];
        for (let i = 0; i < 9; i++) {
            const author = [viewer, followed, stranger][i % 3];
            const gameId = i % 2 === 0 ? GAME_A : GAME_B;
            const post = await postsService.create(author, {
                content: `<p>small post ${i}</p>`,
                gameId,
            });
            // Pairs share a createdAt, so the id tie-break is part of every walk.
            const createdAt = `2026-02-0${1 + Math.floor(i / 2)} 00:00:00.000000`;
            await setCreatedAt("post", post.id, createdAt);
            const capture = await seedCapture(author, { gameId });
            await setCreatedAt("capture", capture.id, createdAt);
            if (author === stranger) continue;
            posts.push(await source.getRepository(Post).findOneByOrFail({ id: post.id }));
            captureIds.push(capture.id);
        }
        const newestFirst = (left: Post, right: Post) =>
            right.createdAt.getTime() - left.createdAt.getTime() ||
            (left.id < right.id ? 1 : -1);
        const expected = [...posts].sort(newestFirst).map((post) => post.id);

        for (const limit of [1, 2, 4]) {
            const walk = await walkFeed({ criteria: "following", viewer, limit });
            expect(postIdsFromItems(walk.items)).toEqual(expected);
            expect(expectedCaptureIdsFromItems(walk.items).sort()).toEqual(
                [...captureIds].sort(),
            );

            const pin = expected[expected.length - 1];
            const pinned = await walkFeed({
                criteria: "following",
                viewer,
                limit,
                postId: pin,
            });
            expect(postIdsFromItems(pinned.items)).toEqual([
                pin,
                ...expected.filter((id) => id !== pin),
            ]);

            const captureWalk: string[] = [];
            let cursor: string | undefined;
            do {
                const page = await capturesService.getFeed(
                    { criteria: "following", limit, cursor } as any,
                    viewer,
                );
                captureWalk.push(
                    ...page.data.flatMap((group) =>
                        group.captures.map((capture) => capture.id),
                    ),
                );
                cursor = page.nextCursor ?? undefined;
            } while (cursor);
            expect(captureWalk).toHaveLength(captureIds.length);
            expect([...captureWalk].sort()).toEqual([...captureIds].sort());

            const walkPosts = async (
                filters: { gameId?: number; profileUserId?: string },
                authorIds?: string[],
            ) => {
                const ids: string[] = [];
                let last: Post | undefined;
                for (;;) {
                    const [page, fetched] = await postsService.findAllPaginated(
                        {
                            ...filters,
                            limit,
                            lastCreatedAt: last?.createdAt.toISOString(),
                            lastId: last?.id,
                        },
                        viewer,
                        authorIds,
                    );
                    ids.push(...page.map((post) => post.id));
                    if (fetched === page.length) return ids;
                    expect(page).toHaveLength(limit);
                    last = page[page.length - 1];
                }
            };
            const authorIds = [viewer, followed];
            const matching = (predicate: (post: Post) => boolean) =>
                [...posts]
                    .filter(predicate)
                    .sort(newestFirst)
                    .map((post) => post.id);
            expect(await walkPosts({}, authorIds)).toEqual(expected);
            expect(await walkPosts({ gameId: GAME_A }, authorIds)).toEqual(
                matching((post) => Number(post.gameId) === GAME_A),
            );
            expect(
                await walkPosts({ profileUserId: followed }, authorIds),
            ).toEqual(matching((post) => post.profileUserId === followed));
            expect(await walkPosts({ profileUserId: followed })).toEqual(
                matching((post) => post.profileUserId === followed),
            );
        }
    }, 120_000);

    it("pins postId first in posts/feed for all and following", async () => {
        const viewer = await createUser("ppv");
        const stranger = await createUser("pps");
        const ids: string[] = [];
        for (let i = 0; i < 3; i++) {
            const post = await postsService.create(viewer, {
                content: `<p>pin ${i}</p>`,
                gameId: GAME_A,
            });
            await setCreatedAt("post", post.id, `2026-02-0${3 - i} 00:00:00.000000`);
            ids.push(post.id);
        }
        const foreign = await postsService.create(stranger, {
            content: "<p>foreign</p>",
            gameId: GAME_A,
        });
        await setCreatedAt("post", foreign.id, "2026-01-01 00:00:00.000000");
        const read = async (criteria: PostsFeedCriteria, postId: string) => {
            const [page, fetched] = await postsFeedService.buildFeed(viewer, {
                criteria,
                limit: 2,
                postId,
            });
            expect(fetched).toBe(3);
            return page.map((post) => post.id);
        };
        const { ALL, FOLLOWING } = PostsFeedCriteria;
        expect(await read(ALL, ids[2])).toEqual([ids[2], ids[0]]);
        expect(await read(FOLLOWING, ids[2])).toEqual([ids[2], ids[0]]);
        expect(await read(ALL, foreign.id)).toEqual([foreign.id, ids[0]]);
        expect(await read(FOLLOWING, foreign.id)).toEqual([ids[0], ids[1]]);
    }, 120_000);

    it("pages only the posts of a game or a profile, with the feed's data", async () => {
        const alice = await createUser("fpa");
        const bob = await createUser("fpb");
        const create = async (author: string, gameId: number, day: number) => {
            const post = await postsService.create(author, {
                content: `<p>${day}</p>`,
                gameId,
            });
            await setCreatedAt("post", post.id, `2026-02-0${day} 00:00:00.000000`);
            return post.id;
        };
        const aliceA = await create(alice, GAME_A, 4);
        const bobA = await create(bob, GAME_A, 3);
        const aliceB = await create(alice, GAME_B, 2);
        const oldAliceA = await create(alice, GAME_A, 1);
        await seedCapture(alice);

        const walk = async (filter: object) => {
            const ids: string[] = [];
            let cursor: string | undefined;
            do {
                const page = await feedService.getPosts(
                    { ...filter, limit: 1, cursor },
                    alice,
                );
                for (const item of page.data) {
                    expect(item.type).toBe("post");
                    expect(item.post?.author?.userId).toBe(
                        item.post?.profileUserId,
                    );
                    ids.push(item.post!.id);
                }
                cursor = page.nextCursor ?? undefined;
            } while (cursor);
            return ids;
        };
        expect(await walk({ gameId: GAME_A })).toEqual([aliceA, bobA, oldAliceA]);
        expect(await walk({ profileUserId: alice })).toEqual([
            aliceA,
            aliceB,
            oldAliceA,
        ]);
        expect(await walk({ gameId: GAME_B, profileUserId: bob })).toEqual([]);
    }, 120_000);

    it("takes hasNextPage of posts/feed from the light scan, not from the hydrated rows", async () => {
        const viewer = await createUser("light");
        const posts: Post[] = [];
        for (let i = 0; i < 3; i++) {
            posts.push(
                await postsService.create(viewer, {
                    content: `<p>light ${i}</p>`,
                    gameId: GAME_A,
                }),
            );
            await setCreatedAt("post", posts[i].id, `2026-02-0${3 - i} 00:00:00.000000`);
        }
        const repository = new PostsRepository(source.manager);
        const find = repository.find.bind(repository);
        // The newest post is deleted between the light scan and the hydration.
        repository.find = async (options) => {
            await postsService.delete(viewer, posts[0].id);
            return find(options);
        };
        for (const authorIds of [[viewer], undefined]) {
            await source.query("UPDATE post SET deletedAt = NULL");
            const [page, fetched] = await repository.findAllPaginated(
                { limit: 2 },
                authorIds,
            );
            expect(page.map((post) => post.id)).toEqual([posts[1].id]);
            expect(fetched).toBe(2);
        }
    }, 120_000);

    it("treats suspended and banned authors the same in all three feeds", async () => {
        await source.query(
            "CREATE TABLE IF NOT EXISTS `user` (`id` varchar(36) NOT NULL PRIMARY KEY, `name` varchar(255) NOT NULL, `email` varchar(255) NOT NULL UNIQUE, `emailVerified` boolean NOT NULL, `image` text, `createdAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), `updatedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), `role` varchar(255) NOT NULL DEFAULT 'user', `banned` boolean, `banReason` text, `banExpires` timestamp(3) NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
        );
        const viewer = await createUser("pv");
        const bannedAuthor = await createUser("ba");
        const suspendedAuthor = await createUser("sa");
        for (const followedId of [bannedAuthor, suspendedAuthor]) {
            await source.query(
                "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
                [viewer, followedId],
            );
        }
        await source.query(
            "INSERT INTO `user` (id, name, email, emailVerified, banned, banExpires) VALUES (?, 'banned', ?, 1, 1, NULL), (?, 'suspended', ?, 1, 1, DATE_ADD(NOW(), INTERVAL 1 DAY))",
            [
                bannedAuthor,
                `${bannedAuthor}@parity.test`,
                suspendedAuthor,
                `${suspendedAuthor}@parity.test`,
            ],
        );
        try {
            const expectedPostIds = [bannedAuthor, suspendedAuthor];
            const expectedCaptureIds: string[] = [];
            for (const author of expectedPostIds) {
                const post = await postsService.create(author, {
                    content: "<p>author content</p>",
                    gameId: GAME_A,
                });
                const capture = await seedCapture(author, { gameId: GAME_B });
                expectedCaptureIds.push(capture.id);
                expect(post.id).toEqual(expect.any(String));
            }

            for (const criteria of ["all", "following"] as const) {
                const combined = await walkFeed({
                    criteria,
                    viewer: criteria === "following" ? viewer : undefined,
                    limit: 10,
                });
                const capturesFeed = await capturesService.getFeed(
                    {
                        criteria,
                        limit: 20,
                    } as any,
                    criteria === "following" ? viewer : undefined,
                );
                const postsFeed = await postsFeedService.buildFeed(
                    criteria === "following" ? viewer : undefined,
                    {
                        criteria:
                            criteria === "following"
                                ? PostsFeedCriteria.FOLLOWING
                                : PostsFeedCriteria.ALL,
                        limit: 20,
                    } as any,
                );
                const captureIds = capturesFeed.data.flatMap((group) =>
                    group.captures.map((capture) => capture.id),
                );
                const postIds = postsFeed[0].map((post: Post) => post.id);
                for (const expectedCapture of expectedCaptureIds) {
                    expect(
                        expectedCaptureIdsFromItems(combined.items),
                    ).toContain(expectedCapture);
                    expect(captureIds).toContain(expectedCapture);
                }
                for (const author of expectedPostIds) {
                    const authorPostIds = combined.items
                        .filter(
                            (item) =>
                                item.type === "post" &&
                                item.post?.profileUserId === author,
                        )
                        .map((item) => item.post!.id);
                    expect(authorPostIds).toHaveLength(1);
                    expect(postIds).toContain(authorPostIds[0]);
                    expect(
                        combined.items.some(
                            (item) =>
                                item.type === "post" &&
                                item.post?.profileUserId === author,
                        ),
                    ).toBe(true);
                }
            }
        } finally {
            await source.query("DELETE FROM `user` WHERE id IN (?)", [
                [bannedAuthor, suspendedAuthor],
            ]);
        }
    }, 120_000);

    it("rejects invalid and tampered cursors with 400", async () => {
        const base = Buffer.from(
            JSON.stringify({
                version: 1,
                posts: { createdAt: "2026-01-01 00:00:00.000000", id: "x" },
                captures: null,
            }),
        ).toString("base64url");
        const badCursors = [
            "not a valid cursor",
            "%%%%",
            Buffer.from("not json", "utf8").toString("base64url"),
            Buffer.from("[]", "utf8").toString("base64url"),
            Buffer.from(
                JSON.stringify({ version: 1, posts: null }),
            ).toString("base64url"),
            base.slice(0, -1) + (base.endsWith("A") ? "B" : "A"),
            Buffer.from(
                JSON.stringify({
                    version: 1,
                    posts: {
                        createdAt: "2026-01-01'; DROP TABLE post; --",
                        id: "x",
                    },
                    captures: null,
                }),
            ).toString("base64url"),
        ];
        for (const cursor of badCursors) {
            await expect(
                feedService.getFeed({ criteria: "all", cursor } as any),
            ).rejects.toMatchObject({ status: 400 });
        }
    });

    it("serves all anonymously", async () => {
        const author = await createUser("anon");
        const post = await postsService.create(author, {
            content: "<p>anon</p>",
            gameId: GAME_A,
        });
        const result = await walkFeed({ limit: 10 });
        expect(postIdsFromItems(result.items)).toContain(post.id);
    }, 60_000);

    it("issues a constant number of queries for 1 vs 20 items", async () => {
        const singleAuthor = await createUser("one");
        const manyAuthor = await createUser("many");
        const oneCapture = await seedCapture(singleAuthor);
        await postsService.create(singleAuthor, {
            content: "<p>one</p>",
            gameId: GAME_A,
            captureIds: [oneCapture.id],
        });
        for (let i = 0; i < 20; i++) {
            const capture = await seedCapture(manyAuthor, {
                gameId: GAME_A,
            });
            await postsService.create(manyAuthor, {
                content: `<p>many ${i}</p>`,
                gameId: GAME_A,
                captureIds: [capture.id],
            });
        }

        const measure = async (viewer: string) => {
            queryLog = [];
            await feedService.getFeed(
                { criteria: "following", limit: 20 } as any,
                viewer,
            );
            return queryLog.filter((sql) => /^\s*(select|with)/i.test(sql))
                .length;
        };
        const oneQueries = await measure(singleAuthor);
        const manyQueries = await measure(manyAuthor);
        expect(oneQueries).toBeGreaterThan(0);
        expect(manyQueries).toBe(oneQueries);
    }, 120_000);

    it("drops a textless post whose captures are private without repeating items", async () => {
        const author = await createUser("textless");
        const capture = await seedCapture(author);
        const textless = await postsService.create(author, {
            content: "",
            gameId: GAME_A,
            captureIds: [capture.id],
        });
        const keptOne = await postsService.create(author, {
            content: "<p>kept one</p>",
            gameId: GAME_A,
        });
        const keptTwo = await postsService.create(author, {
            content: "<p>kept two</p>",
            gameId: GAME_A,
        });
        await setCreatedAt("post", textless.id, "2026-01-10 00:00:00.000000");
        await setCreatedAt("post", keptOne.id, "2026-01-09 00:00:00.000000");
        await setCreatedAt("post", keptTwo.id, "2026-01-08 00:00:00.000000");
        await source.query(
            "UPDATE capture SET visibility = ? WHERE id = ?",
            [CaptureVisibility.PRIVATE, capture.id],
        );

        const page1 = await feedService.getFeed({
            criteria: "all",
            limit: 2,
        } as any);
        expect(page1.data.map((item) => item.post?.id)).toEqual([
            keptOne.id,
        ]);
        expect(page1.hasNextPage).toBe(true);

        const all = await walkFeed({ limit: 2 });
        expect(postIdsFromItems(all.items)).not.toContain(textless.id);
        expect(postIdsFromItems(all.items)).toEqual(
            expect.arrayContaining([keptOne.id, keptTwo.id]),
        );
        const ids = all.items.map((item) => item.id);
        expect(new Set(ids).size).toBe(ids.length);
    }, 120_000);

    it("continues past pages whose posts all dropped out", async () => {
        const author = await createUser("empty_page");
        const captures = [await seedCapture(author), await seedCapture(author)];
        for (const [index, capture] of captures.entries()) {
            const post = await postsService.create(author, {
                content: "",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            await setCreatedAt("post", post.id, `2026-02-0${index + 2} 00:00:00.000000`);
        }
        await source.query("UPDATE capture SET visibility = ?", [
            CaptureVisibility.PRIVATE,
        ]);
        const kept = await postsService.create(author, {
            content: "<p>kept</p>",
            gameId: GAME_A,
        });
        await setCreatedAt("post", kept.id, "2026-02-01 00:00:00.000000");

        const page = await feedService.getFeed({ limit: 1 });
        expect(postIdsFromItems(page.data)).toEqual([kept.id]);
    }, 120_000);

    it("names followed people who liked posts and captures, only to their follower", async () => {
        const [author, viewer, stranger] = [
            await createUser("lk_auth"),
            await createUser("lk_view"),
            await createUser("lk_str"),
        ];
        const friends = [
            await createUser("friend_a"),
            await createUser("friend_b"),
            await createUser("friend_c"),
        ];
        const post = await postsService.create(author, {
            content: "<p>liked</p>",
            gameId: GAME_A,
        });
        const capture = await seedCapture(author);
        for (const [index, userId] of [...friends, stranger].entries()) {
            const at = `2026-01-0${index + 1} 00:00:00.000000`;
            if (userId !== stranger) {
                await source.query(
                    "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
                    [viewer, userId],
                );
            }
            await source.query(
                "INSERT INTO engagement_state (targetId, profileUserId, likedAt) VALUES (?, ?, ?)",
                [post.statisticsTargetId, userId, at],
            );
            await source.query(
                "INSERT INTO capture_like (captureId, profileUserId, createdAt) VALUES (?, ?, ?)",
                // The like endpoint stores the id as the client wrote it.
                [capture.id.toUpperCase(), userId, at],
            );
        }
        const read = async (userId?: string) => {
            const { data } = await feedService.getFeed({ limit: 10 }, userId);
            const names = (people?: { userId: string }[]) =>
                (people ?? []).map((person) => person.userId);
            return [
                names(data.find((i) => i.post)?.post?.likedByFollowing),
                names(
                    data.find((i) => i.captureGroup)?.captureGroup?.captures[0]
                        .likedByFollowing,
                ),
            ];
        };
        const latest = [friends[2], friends[1]];
        expect(await read(viewer)).toEqual([latest, latest]);
        expect(await read(stranger)).toEqual([[], []]);
        expect(await read()).toEqual([[], []]);
    }, 120_000);

    it("ranks highlighted games over posts and captures", async () => {
        const author = await createUser("highlight");
        await seedCapture(author, { gameId: GAME_B });
        for (const gameId of [GAME_A, GAME_B]) {
            await postsService.create(author, { content: "<p>x</p>", gameId });
        }
        const { games, authors } = await feedService.getHighlights();
        expect(games.map(({ game, itemsCount }) => [game.id, itemsCount])).toEqual([
            [GAME_B, 2],
            [GAME_A, 1],
        ]);
        expect(authors.map((entry) => entry.author.userId)).toEqual([author]);
    }, 120_000);
});
