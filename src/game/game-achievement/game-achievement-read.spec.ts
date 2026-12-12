import { gunzipSync, gzipSync } from "node:zlib";
import { ConnectionProviderRegistry } from "../../connection/connection-provider.registry";
import dayjs from "dayjs";
import { Test } from "@nestjs/testing";
import { StreamableFile, ValidationPipe, VersioningType } from "@nestjs/common";
import request from "supertest";
import { AuthGuard } from "../../auth/auth.guard";
import { GameAchievementController } from "./game-achievement.controller";
import { GameAchievementV2Controller } from "./game-achievement-v2.controller";
import { GameAchievementService } from "./game-achievement.service";
import { GameAchievementStatusService } from "./game-achievement-status.service";
import { GameAchievementActivityService } from "./game-achievement-activity.service";
import { GameObtainedAchievementService } from "./game-obtained-achievement.service";
import { GameAchievementSyncQueueService } from "./sync/game-achievement-sync-queue.service";
import { EGameExternalGameCategory } from "../game-repository/game-repository.constants";
import { JournalPlayLogService } from "../../journal/journal-play-log.service";
import { JournalController } from "../../journal/journal.controller";
import { LibraryAccessService } from "../../libraries/library-access.service";
import { LibraryVisibility } from "../../libraries/library-visibility.constants";
import { JournalPlaylogItemType } from "../../journal/journal.constants";
import type { INestApplication } from "@nestjs/common";

const date = new Date("2026-10-25T00:00:00Z");
const externalGame = {
    id: 10,
    gameId: 7,
    category: EGameExternalGameCategory.Steam,
};
const row = { externalAchievementId: "award", obtainedAt: date };

describe("persisted obtained reads", () => {
    let app: INestApplication;
    let viewer: string | undefined = "owner";
    let admitted = false;
    const queue = { add: jest.fn() };
    const state = {
        findConnection: jest.fn(async () => ({
            id: 1,
            sourceUserId: "account",
        })),
        claim: jest.fn(async () => {
            if (admitted) return null;
            admitted = true;
            return { externalGameId: 10 };
        }),
        enqueue: jest.fn(async (_owner, queue, name, data) =>
            queue.add(name, data),
        ),
    };
    const provider = {
        getObtainedAchievements: jest.fn(() => {
            throw new Error("read reached provider");
        }),
    };
    const andWhere = jest.fn();
    const getCount = jest.fn(async () => 1);
    const getRawOne = jest.fn(async () => ({ cnt: "1" }));
    const getRawMany = jest.fn(async () => [
        {
            externalGameId: 10,
            externalAchievementId: row.externalAchievementId,
            obtainedAt: row.obtainedAt,
            source: externalGame.category,
            gameId: externalGame.gameId,
        },
    ]);
    type RecordedQb = {
        joins: unknown[][];
        selects: unknown[][];
        andWheres: unknown[][];
    };
    const createdQbs: RecordedQb[] = [];
    const makeQb = () => {
        const record: RecordedQb = { joins: [], selects: [], andWheres: [] };
        createdQbs.push(record);
        const qb: any = {
            innerJoin: (...args: any[]) => {
                record.joins.push(args);
                return qb;
            },
            where: () => qb,
            andWhere: (...args: any[]) => {
                record.andWheres.push(args);
                andWhere(...args);
                return qb;
            },
            clone: () => qb,
            select: (...args: any[]) => {
                record.selects.push(args);
                return qb;
            },
            addSelect: () => qb,
            offset: () => qb,
            limit: () => qb,
            addOrderBy: () => qb,
            getRawMany,
            getRawOne,
            getCount,
        };
        return qb;
    };
    const repository = {
        findBy: jest.fn().mockResolvedValue([row]),
        createQueryBuilder: jest.fn(() => makeQb()),
        save: jest.fn(),
    };
    // The owner's library: its ceiling and the game ids of entries above "public".
    const library = {
        visibility: LibraryVisibility.Public,
        privateGameIds: [] as number[],
    };
    const libraryAccess = new LibraryAccessService(
        {
            findOne: jest.fn(async () => ({
                libraryVisibility: library.visibility,
            })),
        } as any,
        {
            createQueryBuilder: () => ({
                where() {
                    return this;
                },
                andWhere() {
                    return this;
                },
                getExists: async () => false,
            }),
        } as any,
        {
            find: jest.fn(async () =>
                library.privateGameIds.map((gameId) => ({ gameId })),
            ),
        } as any,
    );
    const status = { externalGameId: 10, profileUserId: "owner", externalGame };
    const statusService = {
        findStatusByUserIdOrFail: jest.fn(async () => status),
        findAllStatusByUserId: jest.fn(async () => [status]),
    };
    const activityService = {
        findOneByIdOrFail: jest.fn(async () => ({
            id: 1,
            profileUserId: "owner",
            externalGameId: 10,
            externalGame,
            obtainedGameAchievements: [],
        })),
    };
    const external = {
        findOneByIdOrFail: jest.fn().mockResolvedValue(externalGame),
        findAllForGameId: jest.fn().mockResolvedValue([externalGame]),
    };
    const obtained = new GameObtainedAchievementService(
        repository as any,
        external as any,
        provider as any,
        provider as any,
        provider as any,
        {} as any,
        new GameAchievementSyncQueueService(queue as any, state as any),
        new ConnectionProviderRegistry(),
        {} as any,
    );
    beforeAll(async () => {
        const module = await Test.createTestingModule({
            controllers: [
                GameAchievementController,
                GameAchievementV2Controller,
            ],
            providers: [
                { provide: GameObtainedAchievementService, useValue: obtained },
                { provide: GameAchievementService, useValue: {} },
                {
                    provide: GameAchievementStatusService,
                    useValue: statusService,
                },
                {
                    provide: GameAchievementActivityService,
                    useValue: activityService,
                },
                { provide: LibraryAccessService, useValue: libraryAccess },
            ],
        })
            .overrideGuard(AuthGuard)
            .useValue({
                canActivate(context: any) {
                    context.switchToHttp().getRequest().session = viewer
                        ? { getUserId: () => viewer }
                        : undefined;
                    return true;
                },
            })
            .compile();
        app = module.createNestApplication();
        app.enableVersioning({ type: VersioningType.URI, defaultVersion: "1" });
        app.useGlobalPipes(new ValidationPipe({ transform: true }));
        await app.init();
    });
    beforeEach(() => {
        viewer = "owner";
        library.visibility = LibraryVisibility.Public;
        library.privateGameIds = [];
        repository.createQueryBuilder.mockClear();
        createdQbs.length = 0;
        andWhere.mockClear();
        getCount.mockClear();
        getRawOne.mockClear();
        getRawMany.mockClear();
        admitted = false;
        queue.add.mockClear();
        state.claim.mockClear();
        provider.getObtainedAchievements.mockClear();
    });
    afterAll(async () => app.close());
    const payload = [
        {
            externalGameId: 10,
            externalId: "award",
            obtainedAt: date.toISOString(),
            isObtained: true,
            source: EGameExternalGameCategory.Steam,
            gameId: 7,
        },
    ];
    it("v1/v2 overlapping owner reads return persisted fields and admit one refresh", async () => {
        const responses = await Promise.all([
            request(app.getHttpServer()).get(
                "/v1/game/achievement/10/obtained",
            ),
            request(app.getHttpServer()).get("/v2/game/achievement/7/obtained"),
            request(app.getHttpServer()).get(
                "/v2/game/achievement/owner/7/obtained",
            ),
        ]);
        for (const response of responses) {
            expect(response.status).toBe(200);
            expect(response.body).toEqual(payload);
        }
        expect(queue.add).toHaveBeenCalledTimes(1);
        expect(provider.getObtainedAchievements).not.toHaveBeenCalled();
        expect(repository.save).not.toHaveBeenCalled();
    });
    it("returns persisted GOG progress and queues a GOG refresh", async () => {
        externalGame.category = EGameExternalGameCategory.Gog;
        try {
            const response = await request(app.getHttpServer()).get(
                "/v2/game/achievement/owner/7/obtained",
            );
            expect(response.status).toBe(200);
            expect(response.body).toEqual([
                { ...payload[0], source: EGameExternalGameCategory.Gog },
            ]);
            expect(queue.add.mock.calls[0][0]).toBe(
                "game-achievement-gog-sync",
            );
        } finally {
            externalGame.category = EGameExternalGameCategory.Steam;
        }
    });
    it("anonymous and other-user reads retain visibility without refresh authority", async () => {
        viewer = undefined;
        await request(app.getHttpServer())
            .get("/v1/game/achievement/10/obtained")
            .expect(200, []);
        await request(app.getHttpServer())
            .get("/v2/game/achievement/owner/7/obtained")
            .expect(200, payload);
        viewer = "other";
        await request(app.getHttpServer())
            .get("/v2/game/achievement/owner/7/obtained")
            .expect(200, payload);
        expect(state.claim).not.toHaveBeenCalled();
        expect(queue.add).not.toHaveBeenCalled();
    });
    it("keeps stale rows readable when queue admission fails", async () => {
        state.claim.mockRejectedValueOnce(new Error("Redis unavailable"));
        await request(app.getHttpServer())
            .get("/v1/game/achievement/10/obtained")
            .expect(200, payload);
        expect(repository.save).not.toHaveBeenCalled();
    });
    it("journal playlog uses the same persisted obtained rows and preserves its payload", async () => {
        const catalogue = {
            ...payload[0],
            obtainedAt: date,
            name: "Award",
            platformIds: [6],
        };
        const journal = new JournalPlayLogService(
            {
                findOneByUserIdAndGameIdOrFail: jest
                    .fn()
                    .mockResolvedValue({ ownedPlatforms: [] }),
            } as any,
            {
                findAllByGameId: jest
                    .fn()
                    .mockResolvedValue([{ achievements: [catalogue] }]),
            } as any,
            obtained,
            {} as any,
            { findAllForJournal: jest.fn().mockResolvedValue([]) } as any,
        );
        const result = await journal.getPlaylog("owner", 7, "owner");
        expect(result).toEqual([
            expect.objectContaining({
                date: dayjs(date).format("YYYY-MM-DD"),
                platformIds: [6],
                entries: [
                    expect.objectContaining({
                        obtainedAchievement: expect.objectContaining({
                            externalId: "award",
                            obtainedAt: date,
                            isObtained: true,
                        }),
                    }),
                ],
            }),
        ]);
        expect(queue.add).toHaveBeenCalledTimes(1);
        expect(provider.getObtainedAchievements).not.toHaveBeenCalled();
    });
    it("journal playlog maps captures to their own entries", async () => {
        const captures = {
            findAllForJournal: jest.fn().mockResolvedValue([
                {
                    id: "capture-with-platform",
                    platformId: 6,
                    capturedAt: new Date("2026-10-26T12:00:00Z"),
                    createdAt: new Date("2026-10-27T12:00:00Z"),
                },
                {
                    id: "capture-without-platform",
                    platformId: null,
                    capturedAt: null,
                    createdAt: new Date("2026-10-24T12:00:00Z"),
                },
            ]),
        };
        const journal = new JournalPlayLogService(
            {
                findOneByUserIdAndGameIdOrFail: jest
                    .fn()
                    .mockResolvedValue({ ownedPlatforms: [{ id: 3 }] }),
            } as any,
            { findAllByGameId: jest.fn().mockResolvedValue([]) } as any,
            { findAllObtainedByGameId: jest.fn().mockResolvedValue([]) } as any,
            {} as any,
            captures as any,
        );
        const result = await journal.getPlaylog("owner", 7, "owner");

        expect(captures.findAllForJournal).toHaveBeenCalledWith(
            "owner",
            7,
            "owner",
        );
        expect(result).toEqual([
            expect.objectContaining({
                date: "2026-10-26",
                type: JournalPlaylogItemType.CAPTURE,
                platformIds: [6],
                entries: [
                    expect.objectContaining({
                        capture: expect.objectContaining({
                            id: "capture-with-platform",
                        }),
                    }),
                ],
            }),
            // No capturedAt: the createdAt date is used and the entry's platform fills in.
            expect.objectContaining({
                date: "2026-10-24",
                type: JournalPlaylogItemType.CAPTURE,
                platformIds: [3],
            }),
        ]);
    });
    describe("library visibility", () => {
        const userReads = [
            "/v2/game/achievement/owner/7/obtained",
            "/v2/game/achievement/owner/obtained/all",
            "/v1/game/achievement/status/owner",
            "/v1/game/achievement/status/owner/10",
            "/v2/game/achievement/activity/1",
        ];
        const read = (path: string) => request(app.getHttpServer()).get(path);
        const isEmpty = (response: request.Response) =>
            response.status === 404 ||
            (Array.isArray(response.body)
                ? response.body.length === 0
                : response.body.data?.length === 0);

        it("hides a private library's achievements from everyone but the owner", async () => {
            library.visibility = LibraryVisibility.Private;
            for (const who of [undefined, "other"]) {
                viewer = who;
                for (const path of userReads) {
                    const response = await read(path);
                    expect({ path, empty: isEmpty(response) }).toEqual({
                        path,
                        empty: true,
                    });
                }
            }
            expect(repository.createQueryBuilder).not.toHaveBeenCalled();

            viewer = "owner";
            for (const path of userReads) {
                const response = await read(path);
                expect({ path, empty: isEmpty(response) }).toEqual({
                    path,
                    empty: false,
                });
            }
        });

        it("skips count query when includeCount is false", async () => {
            const [items, count] = await obtained.findAllObtainedByUserId(
                "owner",
                { limit: 10 },
                [],
                false,
            );
            expect(items).toHaveLength(1);
            expect(count).toBe(0);
            expect(getRawMany).toHaveBeenCalledTimes(1);
            expect(getRawOne).not.toHaveBeenCalled();
            expect(getCount).not.toHaveBeenCalled();
            expect(createdQbs).toHaveLength(1);
        });

        it("counts obtained achievements with COUNT(*) without joining game_external_game when no games are hidden", async () => {
            getRawOne.mockResolvedValueOnce({ cnt: "42" });

            const [items, count] = await obtained.findAllObtainedByUserId(
                "owner",
                { limit: 1 },
                [],
            );

            expect(items).toHaveLength(1);
            expect(count).toBe(42);
            expect(getCount).not.toHaveBeenCalled();
            expect(getRawOne).toHaveBeenCalledTimes(1);
            expect(createdQbs).toHaveLength(2);
            const [rowsQb, countQb] = createdQbs;
            expect(rowsQb.joins).toEqual([["oga.externalGame", "eg"]]);
            expect(countQb.joins).toEqual([]);
            expect(countQb.selects).toEqual([["COUNT(*)", "cnt"]]);
        });

        it("joins game_external_game on count query only when hiddenGameIds is non-empty", async () => {
            getRawOne.mockResolvedValueOnce({ cnt: "12" });

            const [, count] = await obtained.findAllObtainedByUserId(
                "owner",
                { limit: 1 },
                [7, 9],
            );

            expect(count).toBe(12);
            expect(getCount).not.toHaveBeenCalled();
            expect(createdQbs).toHaveLength(2);
            const [, countQb] = createdQbs;
            expect(countQb.joins).toEqual([["oga.externalGame", "eg"]]);
            expect(countQb.selects).toEqual([["COUNT(*)", "cnt"]]);
            expect(countQb.andWheres).toEqual([
                [
                    "eg.gameId NOT IN (:...hiddenGameIds)",
                    { hiddenGameIds: [7, 9] },
                ],
            ]);
        });

        it("hides achievements of a game whose entry the viewer may not see", async () => {
            library.privateGameIds = [7];
            viewer = "other";
            for (const path of userReads) {
                const response = await read(path);
                if (path.endsWith("/obtained/all")) {
                    // The page query itself excludes the hidden game.
                    expect(andWhere).toHaveBeenCalledWith(
                        "eg.gameId NOT IN (:...hiddenGameIds)",
                        { hiddenGameIds: [7] },
                    );
                    continue;
                }
                expect({ path, empty: isEmpty(response) }).toEqual({
                    path,
                    empty: true,
                });
            }
        });

        it("journal achievements build per audience, negotiate gzip, and skip hidden libraries", async () => {
            const payloadJson = JSON.stringify({ years: [{ year: 2026 }] });
            const payloadGz = gzipSync(payloadJson);
            const journal = {
                buildObtainedAchievementsJournalGzip: jest.fn(
                    async () => payloadGz,
                ),
            };
            const controller = new JournalController(
                {} as any,
                {} as any,
                {} as any,
                journal as any,
                libraryAccess,
            );
            const session = (id: string) => ({ getUserId: () => id }) as any;
            const makeRes = () => ({
                vary: jest.fn(),
                setHeader: jest.fn(),
            });
            const readStream = async (file: StreamableFile) => {
                const chunks: Buffer[] = [];
                for await (const chunk of file.getStream())
                    chunks.push(Buffer.from(chunk));
                return Buffer.concat(chunks);
            };

            library.privateGameIds = [7];
            const gzipRes = makeRes();
            const gzipFile = (await controller.getObtainedAchievementsJournal(
                session("other"),
                "owner",
                "gzip, deflate, br",
                gzipRes as any,
            )) as StreamableFile;
            expect(gzipFile).toBeInstanceOf(StreamableFile);
            expect(gzipRes.vary).toHaveBeenCalledWith("Accept-Encoding");
            expect(gzipRes.setHeader).toHaveBeenCalledWith(
                "Content-Encoding",
                "gzip",
            );
            expect(
                gunzipSync(await readStream(gzipFile)).toString("utf8"),
            ).toBe(payloadJson);

            const plainRes = makeRes();
            const plainFile = (await controller.getObtainedAchievementsJournal(
                session("owner"),
                "owner",
                "gzip;q=0, br",
                plainRes as any,
            )) as StreamableFile;
            expect(plainFile).toBeInstanceOf(StreamableFile);
            expect(plainRes.vary).toHaveBeenCalledWith("Accept-Encoding");
            expect(plainRes.setHeader).not.toHaveBeenCalledWith(
                "Content-Encoding",
                "gzip",
            );
            expect((await readStream(plainFile)).toString("utf8")).toBe(
                payloadJson,
            );

            expect(
                journal.buildObtainedAchievementsJournalGzip.mock.calls,
            ).toEqual([
                ["owner", [7]],
                ["owner", []],
            ]);

            library.visibility = LibraryVisibility.Private;
            await expect(
                controller.getObtainedAchievementsJournal(
                    undefined,
                    "owner",
                    "gzip",
                    makeRes() as any,
                ),
            ).resolves.toEqual({ years: [] });
            expect(
                journal.buildObtainedAchievementsJournalGzip,
            ).toHaveBeenCalledTimes(2);
        });
    });
});
