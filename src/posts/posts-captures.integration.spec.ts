import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { BadRequestException, HttpException } from "@nestjs/common";
import { buildReportTargetHandlers } from "../report/report-target.handlers";
import { ReportSourceType } from "../report/report.constants";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import { CoreTools } from "../mcp/tools/core.tools";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { BillingService } from "../billing/billing.service";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Profile } from "../profile/entities/profile.entity";
import { SteamSyncService } from "../sync/steam/steam-sync.service";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { UploadService } from "../upload/upload.service";
import {
    CaptureBulkAction,
    CaptureMoment,
    CaptureProcessingStatus,
    CaptureVisibility,
} from "../captures/captures.constants";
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
import { Post } from "./entity/post.entity";
import { PostCapture } from "./entity/post-capture.entity";
import { PostsFeedService } from "./posts-feed/posts-feed.service";
import { PostsRepository } from "./posts.repository";
import { PostsService } from "./posts.service";

const GAME_A = 99400001;
const GAME_B = 99400002;

describe("posts with captures (MySQL 8.4)", () => {
    let source: DataSource;
    let capturesService: CapturesService;
    let postsService: PostsService;
    let feedService: PostsFeedService;
    let queryLog: string[] = [];
    const userIds: string[] = [];

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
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
            "INSERT IGNORE INTO game (id, name, slug) VALUES (?, 'Post Capture A', 'post-capture-a'), (?, 'Post Capture B', 'post-capture-b')",
            [GAME_A, GAME_B],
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
        feedService = new PostsFeedService(postsService);
    }, 120_000);

    afterAll(async () => {
        if (source?.isInitialized) {
            if (userIds.length > 0) {
                await source.query(
                    "DELETE FROM post_capture WHERE postId IN (SELECT id FROM post WHERE profileUserId IN (?))",
                    [userIds],
                );
                await source.query(
                    "DELETE FROM post WHERE profileUserId IN (?)",
                    [userIds],
                );
                await source.query(
                    "DELETE FROM user_playtime WHERE profileUserId IN (?)",
                    [userIds],
                );
                await source.query(
                    "DELETE FROM user_follow WHERE followerUserId IN (?) OR followedUserId IN (?)",
                    [userIds, userIds],
                );
                await source.query(
                    "DELETE FROM capture WHERE profileUserId IN (?)",
                    [userIds],
                );
                await source.query("DELETE FROM profile WHERE userId IN (?)", [
                    userIds,
                ]);
            }
            await source.destroy();
        }
    });

    beforeEach(() => {
        queryLog = [];
    });

    async function createUser(prefix = "post_user"): Promise<string> {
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
                storageKey: "post-capture.webp",
                originalFormat: "PNG",
                mimeType: "image/webp",
                sizeBytes: 1024,
                width: 1920,
                height: 1080,
                moments: [],
                palette: ["#112233"],
                visibility: CaptureVisibility.PUBLIC,
                processingStatus: CaptureProcessingStatus.READY,
                ...overrides,
            }),
        );
    }

    async function expectBadRequest(
        promise: Promise<unknown>,
    ): Promise<BadRequestException> {
        try {
            await promise;
        } catch (error) {
            expect(error).toBeInstanceOf(BadRequestException);
            return error as BadRequestException;
        }
        throw new Error("Expected a BadRequestException");
    }

    async function countRows(table: string, where: string, params: unknown[]) {
        const [row] = await source.query(
            `SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`,
            params,
        );
        return Number(row.count);
    }

    describe("create post", () => {
        it("keeps existing content + gameId callers working and records playtime", async () => {
            const author = await createUser();
            await source.query(
                "INSERT INTO user_playtime (source, profileUserId, gameId, totalPlaytimeSeconds, platformId) VALUES ('steam', ?, ?, 5400, 6), ('steam', ?, ?, 999999, 6)",
                [author, GAME_A, author, GAME_B],
            );

            const created = await postsService.create(author, {
                content: "<p>Hello</p>",
                gameId: GAME_A,
            });

            expect(created.content).toBe("<p>Hello</p>");
            expect(created.playtimeMinutesAtPost).toBe(90);
            const read = await postsService.findOneByIdOrFail(created.id);
            expect(read.captures).toEqual([]);
        });

        it.each([
            ["<p></p>"],
            ["<p>&nbsp;</p>"],
            ["<p>&#160;</p>"],
            [""],
            ["   "],
        ])("rejects blank content %j without captures", async (content) => {
            const author = await createUser();
            await expectBadRequest(
                postsService.create(author, { content, gameId: GAME_A }),
            );
            await expectBadRequest(
                postsService.create(author, { gameId: GAME_A }),
            );
            expect(await countRows("post", "profileUserId = ?", [author])).toBe(
                0,
            );
        });

        it("accepts blank content or omitted content with captures and images alone", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);

            const withBlank = await postsService.create(author, {
                content: "<p>&nbsp;</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            const withoutContent = await postsService.create(author, {
                gameId: GAME_A,
                captureIds: [capture.id],
            });

            expect(withoutContent.content).toBe("");
            for (const post of [withBlank, withoutContent]) {
                expect(post.id).toEqual(expect.any(String));
            }
        });

        it("rejects embedded images, even next to text or captures", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            for (const captureIds of [undefined, [capture.id]]) {
                await expectBadRequest(
                    postsService.create(author, {
                        content:
                            '<p>Look</p><IMG src="https://example.com/a.png">',
                        gameId: GAME_A,
                        captureIds,
                    }),
                );
            }
            expect(
                await countRows("post", "profileUserId = ?", [author]),
            ).toBe(0);
        });

        it("keeps only rich text markup in the content", async () => {
            const author = await createUser();
            const post = await postsService.create(author, {
                content:
                    '<p onclick="x()">Hi <strong>there</strong></p><script>alert(1)</script><a href="javascript:alert(1)">x</a>',
                gameId: GAME_A,
            });
            expect(post.content).toBe(
                "<p>Hi <strong>there</strong></p><a>x</a>",
            );
        });

        it("rejects foreign, missing and not-ready captures with 400 and writes nothing", async () => {
            const author = await createUser();
            const other = await createUser();
            const foreign = await seedCapture(other);
            const processing = await seedCapture(author, {
                processingStatus: CaptureProcessingStatus.PROCESSING,
            });
            const failed = await seedCapture(author, {
                processingStatus: CaptureProcessingStatus.FAILED,
            });
            const missingId = randomUUID();

            const missing = await expectBadRequest(
                postsService.create(author, {
                    content: "<p>Hi</p>",
                    gameId: GAME_A,
                    captureIds: [missingId],
                }),
            );
            const foreignError = await expectBadRequest(
                postsService.create(author, {
                    content: "<p>Hi</p>",
                    gameId: GAME_A,
                    captureIds: [foreign.id],
                }),
            );
            expect(foreignError.message).toBe(missing.message);

            await expectBadRequest(
                postsService.create(author, {
                    content: "<p>Hi</p>",
                    gameId: GAME_A,
                    captureIds: [processing.id],
                }),
            );
            await expectBadRequest(
                postsService.create(author, {
                    content: "<p>Hi</p>",
                    gameId: GAME_A,
                    captureIds: [failed.id],
                }),
            );

            expect(await countRows("post", "profileUserId = ?", [author])).toBe(
                0,
            );
            expect(
                await countRows("post_capture", "captureId IN (?)", [
                    [foreign.id, processing.id, failed.id],
                ]),
            ).toBe(0);
        });

        it("never publishes a foreign private capture through makeCapturesPublic", async () => {
            const author = await createUser();
            const other = await createUser();
            const own = await seedCapture(author, {
                visibility: CaptureVisibility.PRIVATE,
            });
            const foreign = await seedCapture(other, {
                visibility: CaptureVisibility.PRIVATE,
            });

            await expectBadRequest(
                postsService.create(author, {
                    content: "<p>Hi</p>",
                    gameId: GAME_A,
                    captureIds: [own.id, foreign.id],
                    makeCapturesPublic: true,
                }),
            );

            expect(
                await source.query(
                    "SELECT visibility, inLivePost FROM capture WHERE id IN (?)",
                    [[own.id, foreign.id]],
                ),
            ).toEqual([
                { visibility: "private", inLivePost: 0 },
                { visibility: "private", inLivePost: 0 },
            ]);
            expect(await countRows("post", "profileUserId = ?", [author])).toBe(
                0,
            );
        });

        it("rejects duplicate ids differing only in case and more than ten ids", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);

            await expectBadRequest(
                postsService.create(author, {
                    content: "<p>Hi</p>",
                    gameId: GAME_A,
                    captureIds: [capture.id, capture.id.toUpperCase()],
                }),
            );
            await expectBadRequest(
                postsService.create(author, {
                    content: "<p>Hi</p>",
                    gameId: GAME_A,
                    captureIds: Array.from({ length: 11 }, () => randomUUID()),
                }),
            );
            expect(await countRows("post", "profileUserId = ?", [author])).toBe(
                0,
            );
        });

        it("rejects non-public captures without makeCapturesPublic and writes nothing", async () => {
            const author = await createUser();
            const privateCapture = await seedCapture(author, {
                visibility: CaptureVisibility.PRIVATE,
            });
            const followersCapture = await seedCapture(author, {
                visibility: CaptureVisibility.FOLLOWERS,
            });

            const error = await expectBadRequest(
                postsService.create(author, {
                    content: "<p>Hi</p>",
                    gameId: GAME_A,
                    captureIds: [privateCapture.id],
                }),
            );
            expect(error.message).toMatch(/captures_not_public|public/i);
            await expectBadRequest(
                postsService.create(author, {
                    content: "<p>Hi</p>",
                    gameId: GAME_A,
                    captureIds: [followersCapture.id],
                }),
            );

            expect(await countRows("post", "profileUserId = ?", [author])).toBe(
                0,
            );
            expect(
                await countRows("post_capture", "captureId IN (?)", [
                    [privateCapture.id, followersCapture.id],
                ]),
            ).toBe(0);
            const [privateRow] = await source.query(
                "SELECT visibility FROM capture WHERE id = ?",
                [privateCapture.id],
            );
            expect(privateRow.visibility).toBe(CaptureVisibility.PRIVATE);
            const [followersRow] = await source.query(
                "SELECT visibility FROM capture WHERE id = ?",
                [followersCapture.id],
            );
            expect(followersRow.visibility).toBe(CaptureVisibility.FOLLOWERS);
        });

        it("publishes non-public captures and saves ordered links in one transaction", async () => {
            const author = await createUser();
            const first = await seedCapture(author, {
                visibility: CaptureVisibility.FOLLOWERS,
            });
            const second = await seedCapture(author, {
                visibility: CaptureVisibility.PRIVATE,
            });

            const created = await postsService.create(author, {
                content: "",
                gameId: GAME_A,
                captureIds: [second.id, first.id],
                makeCapturesPublic: true,
            });

            const links = await source
                .getRepository(PostCapture)
                .find({
                    where: { postId: created.id },
                    order: { position: "ASC" },
                });
            expect(
                links.map((link) => [link.captureId, link.position]),
            ).toEqual([
                [second.id, 0],
                [first.id, 1],
            ]);
            const visibilityRows = await source.query(
                "SELECT id, visibility FROM capture WHERE id IN (?) ORDER BY id",
                [[first.id, second.id]],
            );
            expect(visibilityRows).toHaveLength(2);
            expect(
                visibilityRows.every(
                    (row: { visibility: string }) =>
                        row.visibility === CaptureVisibility.PUBLIC,
                ),
            ).toBe(true);

            const read = await postsService.findOneByIdOrFail(
                created.id,
                author,
            );
            expect(read.captures?.map((capture) => capture.id)).toEqual([
                second.id,
                first.id,
            ]);
        });

        it("rolls back the post and promotion when writing links fails", async () => {
            const author = await createUser();
            const capture = await seedCapture(author, {
                visibility: CaptureVisibility.PRIVATE,
            });

            await source.query(
                "CREATE TRIGGER trg_fail_post_capture BEFORE INSERT ON post_capture FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'forced post_capture failure'",
            );
            try {
                await expect(
                    postsService.create(author, {
                        content: "<p>Hi</p>",
                        gameId: GAME_A,
                        captureIds: [capture.id],
                        makeCapturesPublic: true,
                    }),
                ).rejects.toThrow();
            } finally {
                await source.query(
                    "DROP TRIGGER IF EXISTS trg_fail_post_capture",
                );
            }

            expect(await countRows("post", "profileUserId = ?", [author])).toBe(
                0,
            );
            expect(
                await countRows("post_capture", "captureId = ?", [capture.id]),
            ).toBe(0);
            const [row] = await source.query(
                "SELECT visibility FROM capture WHERE id = ?",
                [capture.id],
            );
            expect(row.visibility).toBe(CaptureVisibility.PRIVATE);
        });
    });

    describe("post reads", () => {
        it("shows only public captures in position order to every viewer, including the author", async () => {
            const author = await createUser();
            const publicOne = await seedCapture(author, {
                visibility: CaptureVisibility.PUBLIC,
            });
            const followers = await seedCapture(author, {
                visibility: CaptureVisibility.FOLLOWERS,
            });
            const privateCapture = await seedCapture(author, {
                visibility: CaptureVisibility.PRIVATE,
            });
            const publicTwo = await seedCapture(author, {
                visibility: CaptureVisibility.PUBLIC,
                isSpoiler: true,
            });
            const created = await postsService.create(author, {
                content: "<p>Hi</p>",
                gameId: GAME_A,
            });
            const linkRepository = source.getRepository(PostCapture);
            await linkRepository.save(
                [
                    [followers, 0],
                    [publicOne, 1],
                    [privateCapture, 2],
                    [publicTwo, 3],
                ].map(([capture, position]) =>
                    linkRepository.create({
                        postId: created.id,
                        captureId: (capture as Capture).id,
                        position: position as number,
                    }),
                ),
            );

            const asAuthor = await postsService.findOneByIdOrFail(
                created.id,
                author,
            );
            expect(asAuthor.captures?.map((capture) => capture.id)).toEqual([
                publicOne.id,
                publicTwo.id,
            ]);
            expect(asAuthor.captures?.[1]?.viewerShouldBlur).toBe(false);

            const anonymous = await postsService.findOneByIdOrFail(created.id);
            expect(anonymous.captures?.map((capture) => capture.id)).toEqual([
                publicOne.id,
                publicTwo.id,
            ]);
            expect(anonymous.captures?.[1]?.viewerShouldBlur).toBe(true);

            const list = await postsService.findAllPaginated(
                { limit: 20, profileUserId: author },
                author,
            );
            const listed = list[0].find((post) => post.id === created.id)!;
            expect(listed.captures?.map((capture) => capture.id)).toEqual([
                publicOne.id,
                publicTwo.id,
            ]);
        });

        it("drops a capture from the post when it is made private for everyone", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const created = await postsService.create(author, {
                content: "<p>Hi</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            expect(
                (await postsService.findOneByIdOrFail(created.id, author))
                    .captures,
            ).toHaveLength(1);

            await source.query(
                "UPDATE capture SET visibility = ? WHERE id = ?",
                [CaptureVisibility.PRIVATE, capture.id],
            );

            for (const viewer of [author, undefined]) {
                const read = await postsService.findOneByIdOrFail(
                    created.id,
                    viewer,
                );
                expect(read.captures).toEqual([]);
            }
            const list = await postsService.findAllPaginated(
                { limit: 20, profileUserId: author },
                author,
            );
            expect(list[0][0].captures).toEqual([]);
        });

        it("drops the link when the capture is deleted", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const created = await postsService.create(author, {
                content: "<p>Hi</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });

            await source.query("DELETE FROM capture WHERE id = ?", [
                capture.id,
            ]);

            expect(
                await countRows("post_capture", "postId = ?", [created.id]),
            ).toBe(0);
            const read = await postsService.findOneByIdOrFail(
                created.id,
                author,
            );
            expect(read.captures).toEqual([]);
        });

        it("issues a constant number of queries for 1 vs 20 posts", async () => {
            const oneAuthor = await createUser();
            const manyAuthor = await createUser();
            const oneCapture = await seedCapture(oneAuthor);
            await postsService.create(oneAuthor, {
                content: "<p>one</p>",
                gameId: GAME_A,
                captureIds: [oneCapture.id],
            });
            for (let i = 0; i < 20; i++) {
                const capture = await seedCapture(manyAuthor);
                await postsService.create(manyAuthor, {
                    content: `<p>many ${i}</p>`,
                    gameId: GAME_A,
                    captureIds: [capture.id],
                });
            }

            const measure = async (
                owner: string,
                viewer: string | undefined,
                expected: number,
            ) => {
                queryLog = [];
                const result = await postsService.findAllPaginated(
                    { limit: 20, profileUserId: owner },
                    viewer,
                );
                const count = queryLog.filter((sql) =>
                    /^\s*(select|with)/i.test(sql),
                ).length;
                expect(result[0]).toHaveLength(expected);
                return count;
            };

            expect(await measure(manyAuthor, undefined, 20)).toBe(
                await measure(oneAuthor, undefined, 1),
            );
            expect(await measure(manyAuthor, manyAuthor, 20)).toBe(
                await measure(oneAuthor, oneAuthor, 1),
            );
        }, 60_000);
    });

    describe("capture postUsages", () => {
        it("lists only the owner's live posts and makes no post query for other viewers", async () => {
            const owner = await createUser();
            const viewer = await createUser();
            const capture = await seedCapture(owner);
            const liveOne = await postsService.create(owner, {
                content: "<p>live one</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            const liveTwo = await postsService.create(owner, {
                content: "<p>live two</p>",
                gameId: GAME_B,
                captureIds: [capture.id],
            });
            const deleted = await postsService.create(owner, {
                content: "<p>deleted</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            await postsService.delete(owner, deleted.id);

            const [owned] = await capturesService.hydrateCaptures(
                [
                    await source
                        .getRepository(Capture)
                        .findOneByOrFail({ id: capture.id }),
                ],
                owner,
            );
            const usages = owned.postUsages ?? [];
            expect(usages).toHaveLength(2);
            expect(usages).toEqual(
                expect.arrayContaining([
                    {
                        postId: liveOne.id,
                        gameId: GAME_A,
                        gameName: "Post Capture A",
                    },
                    {
                        postId: liveTwo.id,
                        gameId: GAME_B,
                        gameName: "Post Capture B",
                    },
                ]),
            );
            expect(usages.some((usage) => usage.postId === deleted.id)).toBe(
                false,
            );

            queryLog = [];
            const [foreign] = await capturesService.hydrateCaptures(
                [
                    await source
                        .getRepository(Capture)
                        .findOneByOrFail({ id: capture.id }),
                ],
                viewer,
            );
            expect(foreign.postUsages ?? []).toEqual([]);
            expect(queryLog.some((sql) => /post_capture/.test(sql))).toBe(
                false,
            );
        });
    });

    describe("inLivePost maintenance and legacy callers", () => {
        async function inLivePost(captureId: string): Promise<number> {
            const [row] = await source.query(
                "SELECT inLivePost FROM capture WHERE id = ?",
                [captureId],
            );
            return Number(row.inLivePost);
        }

        it("sets inLivePost on create and never exposes the flag in DTOs", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const created = await postsService.create(author, {
                content: "<p>live</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });

            expect(await inLivePost(capture.id)).toBe(1);
            expect(created.captures).toHaveLength(1);
            expect("inLivePost" in created.captures![0]).toBe(false);
            const read = await postsService.findOneByIdOrFail(
                created.id,
                author,
            );
            expect("inLivePost" in read.captures![0]).toBe(false);
        });

        it("clears inLivePost only when the last live post linking the capture is deleted", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const first = await postsService.create(author, {
                content: "<p>first</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            const second = await postsService.create(author, {
                content: "<p>second</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });

            await postsService.delete(author, first.id);
            expect(await inLivePost(capture.id)).toBe(1);

            await source.transaction((manager) =>
                postsService.delete(author, second.id, manager),
            );
            expect(await inLivePost(capture.id)).toBe(0);
        });

        it("keeps inLivePost correct when two posts sharing a capture are deleted concurrently", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const first = await postsService.create(author, {
                content: "<p>first</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            const second = await postsService.create(author, {
                content: "<p>second</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });

            await Promise.all([
                postsService.delete(author, first.id),
                postsService.delete(author, second.id),
            ]);

            expect(await inLivePost(capture.id)).toBe(0);
            expect(
                await countRows("post", "profileUserId = ? AND deletedAt IS NOT NULL", [author]),
            ).toBe(2);
        });

        it("keeps inLivePost correct when a post is created and another deleted concurrently on one capture", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const input = {
                content: "<p>race</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            };
            let live = await postsService.create(author, input);
            for (let round = 0; round < 10; round++) {
                const [created] = await Promise.all([
                    postsService.create(author, input),
                    postsService.delete(author, live.id),
                ]);
                live = created;
                expect(await inLivePost(capture.id)).toBe(1);
            }
            expect(
                await countRows(
                    "post",
                    "profileUserId = ? AND deletedAt IS NULL",
                    [author],
                ),
            ).toBe(1);

            await postsService.delete(author, live.id);
            expect(await inLivePost(capture.id)).toBe(0);
        });

        /** Runs `write` between the read and the write of the next capture edit. */
        function interleaveEdit(write: () => Promise<unknown>) {
            const service = capturesService as any;
            const original = service.findOwnedCaptureOrFail;
            jest.spyOn(service, "findOwnedCaptureOrFail").mockImplementationOnce(
                async (...args: unknown[]) => {
                    const loaded = await original.apply(service, args);
                    await write();
                    return loaded;
                },
            );
        }

        describe("visibility outside the post", () => {
            const read = async (id: string) => {
                const [row] = await source.query(
                    "SELECT visibility, visibilityOutsidePost AS outside FROM capture WHERE id = ?",
                    [id],
                );
                return [row.visibility, row.outside];
            };
            const publish = (
                author: string,
                captureId: string,
                makeCapturesPublic?: boolean,
            ) =>
                postsService.create(author, {
                    content: "",
                    gameId: GAME_A,
                    captureIds: [captureId],
                    makeCapturesPublic,
                });
            const seedForPost = (author: string) =>
                seedCapture(author, {
                    visibility: CaptureVisibility.PRIVATE,
                    visibilityOutsidePost: CaptureVisibility.PRIVATE,
                });
            // Only the link matters here, so the review row itself is left out.
            const linkReview = (captureId: string) =>
                source.transaction(async (manager) => {
                    await manager.query("SET FOREIGN_KEY_CHECKS = 0");
                    await manager.query(
                        "INSERT INTO review_capture (id, reviewId, captureId, position) VALUES (?, ?, ?, 0)",
                        [randomUUID(), randomUUID(), captureId],
                    );
                    await manager.query("SET FOREIGN_KEY_CHECKS = 1");
                });

            it("publishes a capture uploaded for the post without consent and hides it again on delete", async () => {
                const author = await createUser();
                const capture = await seedForPost(author);
                const [held] = await capturesService.hydrateCaptures(
                    [capture],
                    author,
                );
                expect(held.isAwaitingPost).toBe(true);
                const [forOthers] = await capturesService.hydrateCaptures(
                    [capture],
                    await createUser(),
                );
                expect("isAwaitingPost" in forOthers).toBe(false);

                const post = await publish(author, capture.id);
                expect(await read(capture.id)).toEqual(["public", "private"]);
                expect(post.captures![0].isAwaitingPost).toBe(false);

                await postsService.delete(author, post.id);
                expect(await read(capture.id)).toEqual(["private", null]);
                await expectBadRequest(publish(author, capture.id));
            });

            it.each([
                CaptureVisibility.PRIVATE,
                CaptureVisibility.FOLLOWERS,
                CaptureVisibility.PUBLIC,
            ])("restores a %s capture when its post is deleted", async (visibility) => {
                const author = await createUser();
                const capture = await seedCapture(author, { visibility });
                const post = await publish(author, capture.id, true);
                expect((await read(capture.id))[0]).toBe("public");
                await postsService.delete(author, post.id);
                expect(await read(capture.id)).toEqual([visibility, null]);
            });

            it("restores only when the last live post is deleted", async () => {
                const author = await createUser();
                const capture = await seedForPost(author);
                const first = await publish(author, capture.id);
                const second = await publish(author, capture.id);
                await postsService.delete(author, first.id);
                expect(await read(capture.id)).toEqual(["public", "private"]);
                await postsService.delete(author, second.id);
                expect(await read(capture.id)).toEqual(["private", null]);
            });

            it("restores when the last two posts are deleted at the same time", async () => {
                const author = await createUser();
                const capture = await seedForPost(author);
                const posts = [
                    await publish(author, capture.id),
                    await publish(author, capture.id),
                ];
                await Promise.all(
                    posts.map((post) => postsService.delete(author, post.id)),
                );
                expect(await read(capture.id)).toEqual(["private", null]);
            });

            it("stays public while a review uses it", async () => {
                const author = await createUser();
                const capture = await seedForPost(author);
                await linkReview(capture.id);
                const post = await publish(author, capture.id);
                await postsService.delete(author, post.id);
                expect((await read(capture.id))[0]).toBe("public");
            });

            it("keeps the owner's own choice and ignores an edit that resends the value", async () => {
                const author = await createUser();
                const capture = await seedForPost(author);
                const post = await publish(author, capture.id);

                await capturesService.update(author, capture.id, {
                    caption: "same visibility",
                    visibility: CaptureVisibility.PUBLIC,
                });
                expect(await read(capture.id)).toEqual(["public", "private"]);

                await capturesService.update(author, capture.id, {
                    visibility: CaptureVisibility.FOLLOWERS,
                });
                expect(await read(capture.id)).toEqual(["followers", null]);

                await capturesService.bulkAction(author, {
                    action: CaptureBulkAction.SET_VISIBILITY,
                    captureIds: [capture.id],
                    visibility: CaptureVisibility.PUBLIC,
                });
                await postsService.delete(author, post.id);
                expect(await read(capture.id)).toEqual(["public", null]);
            });
        });

        it("keeps the flag and the visibility when a post is created during a capture edit", async () => {
            const author = await createUser();
            const capture = await seedCapture(author, {
                visibility: CaptureVisibility.PRIVATE,
            });
            interleaveEdit(() =>
                postsService.create(author, {
                    content: "",
                    gameId: GAME_A,
                    captureIds: [capture.id],
                    makeCapturesPublic: true,
                }),
            );

            const edited = await capturesService.update(author, capture.id, {
                caption: "edited",
            });

            expect(await inLivePost(capture.id)).toBe(1);
            expect(edited.caption).toBe("edited");
            expect(edited.visibility).toBe(CaptureVisibility.PUBLIC);
            const [row] = await source.query(
                "SELECT caption, visibility FROM capture WHERE id = ?",
                [capture.id],
            );
            expect(row).toEqual({ caption: "edited", visibility: "public" });
        });

        it("clears the flag when the post is deleted during a capture edit", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const post = await postsService.create(author, {
                content: "",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            interleaveEdit(() => postsService.delete(author, post.id));

            await capturesService.update(author, capture.id, {
                caption: "edited",
            });

            expect(await inLivePost(capture.id)).toBe(0);
        });

        it("stores every field of a capture edit, clears the nullable ones and skips an empty edit", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const read = async () => {
                const row = await source
                    .getRepository(Capture)
                    .findOneByOrFail({ id: capture.id });
                return {
                    gameId: row.gameId == null ? null : Number(row.gameId),
                    caption: row.caption,
                    moments: row.moments,
                    isSpoiler: row.isSpoiler,
                    spoilerThresholdMinutes: row.spoilerThresholdMinutes,
                    visibility: row.visibility,
                    crop: row.crop,
                    platformLabel: row.platformLabel,
                };
            };
            const edit = {
                gameId: GAME_B,
                caption: "new caption",
                moments: [Object.values(CaptureMoment)[0]],
                isSpoiler: true,
                spoilerThresholdMinutes: 90,
                visibility: CaptureVisibility.FOLLOWERS,
                crop: { x: 1, y: 2, width: 30, height: 40, zoom: 1.5 },
                platformLabel: "Steam Deck",
            };
            await capturesService.update(author, capture.id, edit as any);
            expect(await read()).toEqual(edit as any);

            await capturesService.update(author, capture.id, {});
            expect(await read()).toEqual(edit as any);

            const cleared = {
                gameId: null,
                caption: null,
                spoilerThresholdMinutes: null,
                crop: null,
            };
            await capturesService.update(author, capture.id, cleared);
            expect(await read()).toEqual({ ...edit, ...cleared } as any);
        });

        it("does not bring back a capture that is deleted during an edit", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            interleaveEdit(() => capturesService.remove(author, capture.id));

            await expect(
                capturesService.update(author, capture.id, {
                    caption: "edited",
                }),
            ).rejects.toThrow("Capture not found.");
            expect(await countRows("capture", "id = ?", [capture.id])).toBe(0);
        });

        it("returns every captures/feed group to a client that pages by offset", async () => {
            const author = await createUser();
            const start = Date.UTC(2035, 0, 1);
            const heads: string[] = [];
            const captures: Partial<Capture>[] = [];
            // 40 groups of 30: one 501-row batch cannot fill a page of 20.
            for (let group = 0; group < 40; group++) {
                for (let shot = 0; shot < 30; shot++) {
                    const at = new Date(
                        start + group * 86_400_000 + shot * 1000,
                    );
                    const id = randomUUID();
                    if (shot === 29) heads.push(id);
                    captures.push({
                        id,
                        profileUserId: author,
                        gameId: GAME_A,
                        storageKey: "offset.webp",
                        originalFormat: "PNG",
                        mimeType: "image/webp",
                        sizeBytes: 1,
                        width: 1,
                        height: 1,
                        moments: [],
                        palette: [],
                        visibility: CaptureVisibility.PUBLIC,
                        processingStatus: CaptureProcessingStatus.READY,
                        capturedAt: at,
                        createdAt: at,
                    });
                }
            }
            await source.getRepository(Capture).insert(captures as any);

            const seen: string[] = [];
            for (const offset of [0, 20]) {
                const page = await capturesService.getFeed({
                    criteria: "all",
                    limit: 20,
                    offset,
                } as any);
                seen.push(...page.data.map((group) => group.captures.at(-1)!.id));
            }
            const byCursor: string[] = [];
            const pageSizes: number[] = [];
            let cursor: string | undefined;
            for (let page = 0; page < 4 && byCursor.length < 40; page++) {
                const result = await capturesService.getFeed({
                    criteria: "all",
                    limit: 20,
                    cursor,
                } as any);
                byCursor.push(
                    ...result.data.map((group) => group.captures.at(-1)!.id),
                );
                pageSizes.push(result.data.length);
                cursor = result.nextCursor ?? undefined;
            }
            await source.query("DELETE FROM capture WHERE profileUserId = ?", [
                author,
            ]);
            heads.reverse();
            expect(seen).toEqual(heads);
            expect(byCursor.slice(0, 40)).toEqual(heads);
            // A cursor page reads one bounded batch, so it is short and says how to go on.
            expect(pageSizes[0]).toBeLessThan(20);
        });

        it("clears inLivePost when moderation removes the post, and keeps it when that rolls back", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const post = await postsService.create(author, {
                content: "<p>reported</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            const { remove } = buildReportTargetHandlers({
                dataSource: source,
                postsService,
            } as any)[ReportSourceType.POST];

            await expect(
                source.transaction(async (manager) => {
                    await remove!(manager, author, post.id);
                    throw new Error("moderation failed");
                }),
            ).rejects.toThrow("moderation failed");
            expect(await inLivePost(capture.id)).toBe(1);

            await source.transaction((manager) =>
                remove!(manager, author, post.id),
            );
            expect(await inLivePost(capture.id)).toBe(0);
        });

        it("lets captures/feed still return captures attached to live posts", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            const created = await postsService.create(author, {
                content: "<p>attached</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });

            const feed = await capturesService.getFeed({
                criteria: "all",
                limit: 20,
            } as any);
            const ids = feed.data.flatMap((group) =>
                group.captures.map((item) => item.id),
            );
            expect(ids).toContain(capture.id);
            expect(
                (
                    await postsService.findOneByIdOrFail(
                        created.id,
                        author,
                    )
                ).captures?.map((item) => item.id),
            ).toEqual([capture.id]);
        });

        it("keeps the legacy MCP create_post input working against the real create path", async () => {
            const author = await createUser();
            const coreTools = new CoreTools(
                new ConfigService({
                    DOMAIN_WEBSITE: "https://gamenode.test",
                }),
                {} as any,
                {
                    findOneByIdOrFail: async (id: number) => ({ id }),
                } as any,
                {} as any,
                {} as any,
                {} as any,
                postsService,
                {} as any,
                {} as any,
            );

            const result = await coreTools.createPost(author, {
                game_id: GAME_A,
                content: "Legacy MCP post",
            });
            expect(result.isError).toBeFalsy();
            const { id, game_id } = result.structuredContent as {
                id: string;
                game_id: number;
            };
            expect(game_id).toBe(GAME_A);
            const post = await postsService.findOneByIdOrFail(id, author);
            expect(post.content).toBe("<p>Legacy MCP post</p>");
            expect(post.captures).toEqual([]);
        });

        it("has no surviving flag to clear when account deletion cascades the profile", async () => {
            const author = await createUser();
            const capture = await seedCapture(author);
            await postsService.create(author, {
                content: "<p>gone</p>",
                gameId: GAME_A,
                captureIds: [capture.id],
            });
            expect(await inLivePost(capture.id)).toBe(1);

            await source.query("DELETE FROM profile WHERE userId = ?", [
                author,
            ]);

            expect(
                await countRows("capture", "id = ?", [capture.id]),
            ).toBe(0);
            expect(
                await countRows("post", "profileUserId = ?", [author]),
            ).toBe(0);
        });
    });

    describe("posts feed and pagination", () => {
        it("limits following criteria to the viewer and followed authors without fallback", async () => {
            const viewer = await createUser();
            const followed = await createUser();
            const unfollowed = await createUser();
            await source.query(
                "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
                [viewer, followed],
            );
            const viewerPost = await postsService.create(viewer, {
                content: "<p>viewer</p>",
                gameId: GAME_A,
            });
            const followedPost = await postsService.create(followed, {
                content: "<p>followed</p>",
                gameId: GAME_A,
            });
            await postsService.create(unfollowed, {
                content: "<p>unfollowed</p>",
                gameId: GAME_A,
            });

            const [followingPosts] = await feedService.buildFeed(viewer, {
                criteria: "following",
                limit: 20,
            } as any);
            const ids = followingPosts.map((post: Post) => post.id);
            expect(ids).toEqual(
                expect.arrayContaining([viewerPost.id, followedPost.id]),
            );
            expect(ids).toHaveLength(2);
            expect(
                followingPosts.every(
                    (post: Post) => post.profileUserId !== unfollowed,
                ),
            ).toBe(true);

            await expect(
                feedService.buildFeed(undefined, {
                    criteria: "following",
                    limit: 20,
                } as any),
            ).rejects.toBeInstanceOf(HttpException);

            const lonely = await createUser();
            await postsService.create(lonely, {
                content: "<p>only mine</p>",
                gameId: GAME_A,
            });
            const [lonelyPosts] = await feedService.buildFeed(lonely, {
                criteria: "following",
                limit: 20,
            } as any);
            expect(
                lonelyPosts.every(
                    (post: Post) => post.profileUserId === lonely,
                ),
            ).toBe(true);
            expect(lonelyPosts.length).toBeGreaterThan(0);
        });

        it("rejects cursor dates that Date cannot read or MySQL cannot store", async () => {
            for (const lastCreatedAt of [
                "2026-W10",
                "9999-12-31T23:59:59-14:00",
                "0000-01-01T00:00:00+14:00",
            ]) {
                await expectBadRequest(
                    postsService.findAllPaginated({
                        lastCreatedAt,
                        lastId: randomUUID(),
                    } as any),
                );
            }
        });

        it("pages by cursor with equal createdAt values without gaps or repeats and no COUNT", async () => {
            const author = await createUser();
            const created: Post[] = [];
            for (let i = 0; i < 3; i++) {
                created.push(
                    await postsService.create(author, {
                        content: `<p>post ${i}</p>`,
                        gameId: GAME_A,
                    }),
                );
            }
            const sameCreatedAt = new Date("2026-02-01T12:00:00.000Z");
            await source.query(
                "UPDATE post SET createdAt = ? WHERE id IN (?)",
                [sameCreatedAt, created.map((post) => post.id)],
            );

            queryLog = [];
            const [pageOne] = await postsService.findAllPaginated({
                limit: 2,
                profileUserId: author,
            });
            expect(pageOne).toHaveLength(2);
            expect(queryLog.some((sql) => /COUNT\s*\(/i.test(sql))).toBe(false);
            expect(
                queryLog.some((sql) => /FROM `post` `p`.*LIMIT 3/s.test(sql)),
            ).toBe(true);

            const last = pageOne[pageOne.length - 1];
            const [pageTwo] = await postsService.findAllPaginated({
                limit: 2,
                profileUserId: author,
                lastCreatedAt: last.createdAt.toISOString(),
                lastId: last.id,
            });
            expect(pageTwo).toHaveLength(1);
            const allIds = [...pageOne, ...pageTwo].map((post) => post.id);
            expect(new Set(allIds).size).toBe(3);
            expect(allIds.sort()).toEqual(
                created.map((post) => post.id).sort(),
            );
        });
    });
});
