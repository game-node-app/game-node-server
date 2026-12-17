import { GameVideo } from "../../src/game/game-repository/entities/game-video.entity";
import { GameRepositoryService } from "../../src/game/game-repository/game-repository.service";
import { GameScreenshot } from "../../src/game/game-repository/entities/game-screenshot.entity";
import { DataSource, In } from "typeorm";
import { ConfigService } from "@nestjs/config";
import { Logger } from "@nestjs/common";
import { testEnvironment } from "./helpers/test-environment";
import { importEntities } from "./helpers/import-entities";
import { Game } from "../../src/game/game-repository/entities/game.entity";
import { expandedGame } from "../../src/sync/igdb/catalog/fixtures/expanded-game";
import { GameCompanyLogo } from "../../src/game/game-repository/entities/game-company-logo.entity";
import { GameCompany } from "../../src/game/game-repository/entities/game-company.entity";
import { GameCover } from "../../src/game/game-repository/entities/game-cover.entity";
import { StatisticsSourceType } from "../../src/statistics/statistics.constants";
import { ensureStatisticsTarget } from "../../src/statistics/statistics-target.repository";
import { GameRepositoryCreateService } from "../../src/game/game-repository/create/game-repository-create.service";
import { AsyncLeafLimiter } from "../../src/sync/igdb/catalog/async-leaf-limiter";
import { normalizeIgdbGame } from "../../src/sync/igdb/utils/game-conversor-utils";
import type { GameImportContext } from "../../src/game/game-repository/create/game-import-context";
import { GameCoverOption } from "../../src/game/game-cover/entities/game-cover-option.entity";
import { UserGameCover } from "../../src/game/game-cover/entities/user-game-cover.entity";
import {
    GameCoverKind,
    GameCoverOrigin,
} from "../../src/game/game-cover/game-cover.constants";
import { Profile } from "../../src/profile/entities/profile.entity";

describe("transactional game import on isolated MySQL", () => {
    let source: DataSource;
    let service: GameRepositoryCreateService;
    let logs: jest.SpyInstance;
    beforeAll(async () => {
        logs = jest
            .spyOn(Logger.prototype, "log")
            .mockImplementation(() => undefined);
        source = await new DataSource({
            ...testEnvironment(process.env).mysql,
            timezone: "Z",
            entityPrefix: "gi_",
            entities: importEntities(),
            synchronize: true,
        }).initialize();
        const reset = source.createQueryRunner();
        try {
            await reset.connect();
            await reset.query("SET FOREIGN_KEY_CHECKS = 0");
            for (const metadata of source.entityMetadatas)
                await reset.query(`TRUNCATE TABLE \`${metadata.tableName}\``);
        } finally {
            await reset.query("SET FOREIGN_KEY_CHECKS = 1");
            await reset.release();
        }
        service = new GameRepositoryCreateService({
            get: (_key: string, fallback: unknown) => fallback,
        } as ConfigService);
    }, 30_000);
    afterAll(async () => {
        if (source?.isInitialized) {
            const cleanup = source.createQueryRunner();
            try {
                await cleanup.connect();
                await cleanup.query("SET FOREIGN_KEY_CHECKS = 0");
                for (const metadata of source.entityMetadatas)
                    await cleanup.query(
                        `DROP TABLE IF EXISTS \`${metadata.tableName}\``,
                    );
            } finally {
                await cleanup.query("SET FOREIGN_KEY_CHECKS = 1");
                await cleanup.release();
                await source.destroy();
            }
        }
        logs?.mockRestore();
    });
    const context = (
        manager: GameImportContext["manager"],
    ): GameImportContext => ({
        manager,
        ownershipGuard: async () => undefined,
        limiter: new AsyncLeafLimiter(2),
        forceReconciliation: true,
        ensureStatistics: async (manager, gameId) => {
            await ensureStatisticsTarget(
                manager,
                StatisticsSourceType.GAME,
                gameId,
            );
        },
    });

    it("registers both sides of the video relation", () => {
        expect(
            source.getMetadata(GameVideo).relations[0].inverseEntityMetadata
                .target,
        ).toBe(Game);
        expect(
            source
                .getMetadata(Game)
                .relations.find(
                    (relation) => relation.propertyName === "videos",
                )?.inverseEntityMetadata.target,
        ).toBe(GameVideo);
    });

    it("imports, replays and reconciles video metadata without changing statistics", async () => {
        const raw = {
            id: 15001,
            name: "Video game",
            slug: "video-game",
            checksum: "same",
            videos: [
                {
                    id: 15010,
                    game: 15001,
                    name: "Trailer",
                    video_id: "first",
                    checksum: "one",
                },
            ],
        };
        const save = (data: Record<string, unknown>, force = true) =>
            source.transaction((manager) =>
                service.createOrUpdate(normalizeIgdbGame(data), {
                    ...context(manager),
                    forceReconciliation: force,
                    reconcileRelations: true,
                }),
            );
        await save(raw);
        const targetId = (
            await source.getRepository(Game).findOneByOrFail({ id: 15001 })
        ).statisticsTargetId;
        await source.query(
            "INSERT INTO gi_metric_total (targetId, metricCode, metricValue) VALUES (?, 'views', 7)",
            [targetId],
        );
        await save(raw);
        expect(
            await source.getRepository(GameVideo).countBy({ id: 15010 }),
        ).toBe(1);
        let video = await source
            .getRepository(GameVideo)
            .findOneOrFail({ where: { id: 15010 }, relations: { game: true } });
        expect(video).toMatchObject({
            game: { id: 15001 },
            videoId: "first",
            url: "https://www.youtube.com/watch?v=first",
        });
        await save({
            ...raw,
            videos: [
                { id: 15010, name: "New", video_id: "a&b", checksum: "two" },
            ],
        });
        video = await source
            .getRepository(GameVideo)
            .findOneByOrFail({ id: 15010 });
        expect(video).toMatchObject({
            name: "New",
            checksum: "two",
            url: "https://www.youtube.com/watch?v=a%26b",
        });
        await save({ ...raw, videos: [{ id: 15010, checksum: "three" }] });
        expect(
            await source
                .getRepository(GameVideo)
                .findOneByOrFail({ id: 15010 }),
        ).toMatchObject({ videoId: null, url: null });
        expect(
            await source.query(
                "SELECT metricValue FROM gi_metric_total WHERE targetId = ? AND metricCode = 'views'",
                [targetId],
            ),
        ).toMatchObject([{ metricValue: 7 }]);
        await source.getRepository(GameVideo).delete(15010);
        await save(raw);
        expect(
            await source.getRepository(GameVideo).countBy({ id: 15010 }),
        ).toBe(1);
        await source.getRepository(GameVideo).delete(15010);
        const clock = jest.spyOn(Date, "now").mockReturnValue(604800000);
        try {
            await save(raw, false);
            expect(
                await source.getRepository(GameVideo).countBy({ id: 15010 }),
            ).toBe(1);
        } finally {
            clock.mockRestore();
        }
    });

    it("retains absent videos and rolls back a failed video write for retry", async () => {
        const raw = {
            id: 16001,
            name: "Before",
            slug: "retention",
            checksum: "one",
            videos: [
                { id: 16010, checksum: "a" },
                { id: 16011, checksum: "b" },
            ],
        };
        const save = (data: Record<string, unknown>) =>
            source.transaction((manager) =>
                service.createOrUpdate(
                    normalizeIgdbGame(data),
                    context(manager),
                ),
            );
        await save(raw);
        for (const videos of [
            undefined,
            null,
            [],
            [{ id: 16010, checksum: "a" }],
        ]) {
            await save({ ...raw, videos });
            expect(
                await source
                    .getRepository(GameVideo)
                    .countBy({ game: { id: 16001 } }),
            ).toBe(2);
        }
        const original = service.handleOneToMany.bind(service);
        const failure = jest
            .spyOn(service, "handleOneToMany")
            .mockImplementation((incoming, existing, path, ctx) =>
                path === "videos"
                    ? Promise.reject(new Error("video fault"))
                    : original(incoming, existing, path, ctx),
            );
        try {
            await expect(
                save({ ...raw, name: "After", checksum: "two" }),
            ).rejects.toThrow("video fault");
        } finally {
            failure.mockRestore();
        }
        expect(
            await source.getRepository(Game).findOneByOrFail({ id: 16001 }),
        ).toMatchObject({ name: "Before", checksum: "one" });
        await save({ ...raw, name: "After", checksum: "two" });
        expect(
            await source.getRepository(Game).findOneByOrFail({ id: 16001 }),
        ).toMatchObject({ name: "After", checksum: "two" });
        expect(
            await source
                .getRepository(GameVideo)
                .countBy({ game: { id: 16001 } }),
        ).toBe(2);
    });

    it("loads videos through the existing single, multiple and resource queries", async () => {
        await source.transaction((manager) =>
            service.createOrUpdate(
                normalizeIgdbGame({
                    id: 17001,
                    name: "Videos",
                    slug: "videos",
                    checksum: "one",
                    videos: [
                        { id: 17010, video_id: "trailer", checksum: "one" },
                    ],
                }),
                context(manager),
            ),
        );
        await source.transaction((manager) =>
            service.createOrUpdate(
                normalizeIgdbGame({
                    id: 17002,
                    name: "No videos",
                    slug: "no-videos",
                    checksum: "one",
                }),
                context(manager),
            ),
        );
        const repository = new GameRepositoryService(
            source,
            null as any,
            null as any,
            source.getRepository(Game),
            { mget: async () => [], mset: async () => {} } as any,
        );
        const one = await repository.findOneByIdOrFail(17001, {
            relations: { videos: true },
        });
        expect(one.videos).toMatchObject([
            {
                id: 17010,
                videoId: "trailer",
                url: "https://www.youtube.com/watch?v=trailer",
            },
        ]);
        expect(
            (await repository.findOneByIdOrFail(17001)).videos,
        ).toBeUndefined();
        const many = await repository.findAllByIds({
            gameIds: [17001, 17002],
            relations: { videos: true },
        });
        expect(many[0].videos).toHaveLength(1);
        expect(many[1].videos).toEqual([]);
        await expect(repository.getResource("videos")).rejects.toThrow(
            "Resource type not allowed",
        );
    });

    it("creates forward references atomically, preserves existing metadata and later hydrates", async () => {
        await source.query(
            "ALTER TABLE gi_game MODIFY statisticsTargetId BIGINT UNSIGNED NOT NULL",
        );
        try {
            const game = normalizeIgdbGame({
                id: 11001,
                name: "Main",
                slug: "main",
                checksum: "main-checksum",
                dlcs: [
                    {
                        id: 11002,
                        name: "Future",
                        slug: "future",
                        checksum: "do-not-copy",
                    },
                ],
            });
            await source.transaction((manager) =>
                service.createOrUpdate(game, context(manager)),
            );
            expect(
                await source.getRepository(Game).findOneByOrFail({ id: 11002 }),
            ).toMatchObject({ name: "Future", checksum: null });
            const targetRows = await source.query(
                "SELECT statisticsTargetId FROM gi_game WHERE id = ?",
                [11002],
            );
            const targetId = Number(targetRows[0].statisticsTargetId);
            await source.query(
                "INSERT INTO gi_metric_total (targetId, metricCode, metricValue) VALUES (?, 'views', 8)",
                [targetId],
            );
            await source.query(
                "UPDATE gi_metric_total SET metricValue = 3 WHERE targetId = ? AND metricCode = 'likes_current'",
                [targetId],
            );
            await source.transaction((manager) =>
                service.createOrUpdate(game, context(manager)),
            );
            expect(
                await source.query(
                    "SELECT id FROM gi_statistics_target WHERE id = ?",
                    [targetId],
                ),
            ).toHaveLength(1);
            expect(
                await source.query(
                    "SELECT metricCode, metricValue FROM gi_metric_total WHERE targetId = ? ORDER BY metricCode",
                    [targetId],
                ),
            ).toEqual([
                { metricCode: "likes_current", metricValue: 3 },
                { metricCode: "views", metricValue: 8 },
            ]);
            const full = normalizeIgdbGame({
                id: 11002,
                name: "Hydrated",
                slug: "hydrated",
                checksum: "full-checksum",
                summary: "Complete metadata",
            });
            await source.transaction((manager) =>
                service.createOrUpdate(full, context(manager)),
            );
            await source.transaction((manager) =>
                service.createOrUpdate(game, context(manager)),
            );
            expect(
                await source.getRepository(Game).findOneByOrFail({ id: 11002 }),
            ).toMatchObject({
                name: "Hydrated",
                checksum: "full-checksum",
                summary: "Complete metadata",
            });
            const linked = await source.getRepository(Game).findOneOrFail({
                where: { id: 11001 },
                relations: { dlcs: true },
            });
            expect(linked.dlcs.map((entry) => Number(entry.id))).toEqual([
                11002,
            ]);
        } finally {
            await source.query(
                "ALTER TABLE gi_game MODIFY statisticsTargetId BIGINT UNSIGNED NULL",
            );
        }
    });

    it("rolls back base checksum, image, reference row/statistics and junction after failure", async () => {
        const game = normalizeIgdbGame({
            id: 12001,
            name: "Rollback",
            slug: "rollback",
            checksum: "new",
            cover: { id: 12010, image_id: "fixture", checksum: "image" },
            dlcs: [{ id: 12002, name: "Later", slug: "later" }],
        });
        await source.getRepository(Game).insert({
            id: 12001,
            name: "Before",
            slug: "before",
            checksum: "old",
        });
        await expect(
            source.transaction(async (manager) => {
                const importing = context(manager);
                importing.ensureStatistics = async (transaction, id) => {
                    await ensureStatisticsTarget(
                        transaction,
                        StatisticsSourceType.GAME,
                        id,
                    );
                    if (id === 12001)
                        throw new Error("injected after relations");
                };
                await service.createOrUpdate(game, importing);
            }),
        ).rejects.toThrow("injected");
        expect(
            await source.getRepository(Game).findOneByOrFail({ id: 12001 }),
        ).toMatchObject({ checksum: "old", name: "Before" });
        expect(await source.getRepository(Game).countBy({ id: 12002 })).toBe(0);
        expect(
            await source.getRepository(GameCover).countBy({ id: 12010 }),
        ).toBe(0);
        expect(
            await source.query(
                "SELECT id FROM gi_statistics_target WHERE id IN (SELECT statisticsTargetId FROM gi_game WHERE id = 12002)",
            ),
        ).toHaveLength(0);
        await source.transaction((manager) =>
            service.createOrUpdate(game, context(manager)),
        );
        expect(await source.getRepository(Game).countBy({ id: 12001 })).toBe(1);
    });
    it("uses transaction repositories throughout nested companies/logos/engines and rolls back midway", async () => {
        const game = normalizeIgdbGame(expandedGame(13001));
        const fail = jest
            .spyOn(service, "handleEngines")
            .mockRejectedValueOnce(new Error("nested fault"));
        await expect(
            source.transaction((manager) =>
                service.createOrUpdate(game, context(manager)),
            ),
        ).rejects.toThrow("nested fault");
        fail.mockRestore();
        expect(await source.getRepository(Game).countBy({ id: 13001 })).toBe(0);
        expect(
            await source.getRepository(GameCompany).countBy({ id: 401 }),
        ).toBe(0);
        expect(
            await source.getRepository(GameCompanyLogo).countBy({ id: 402 }),
        ).toBe(0);
        await source.transaction((manager) =>
            service.createOrUpdate(game, context(manager)),
        );
        const stored = await source.getRepository(Game).findOneOrFail({
            where: { id: 13001 },
            relations: {
                involvedCompanies: { company: { logo: true } },
                gameEngines: { platforms: true },
            },
        });
        expect(stored.involvedCompanies[0].company.logo?.id).toBe(402);
        expect(stored.gameEngines[0].platforms[0].id).toBe(301);
    });
    it("rolls back immediately after base upsert", async () => {
        const fault = jest
            .spyOn(service as any, "processRelationships")
            .mockRejectedValueOnce(new Error("after base"));
        try {
            await expect(
                source.transaction((manager) =>
                    service.createOrUpdate(
                        normalizeIgdbGame({
                            id: 14001,
                            name: "Fault",
                            slug: "fault",
                            checksum: "must-rollback",
                        }),
                        context(manager),
                    ),
                ),
            ).rejects.toThrow("after base");
            expect(
                await source.getRepository(Game).countBy({ id: 14001 }),
            ).toBe(0);
        } finally {
            fault.mockRestore();
        }
    });

    it("initializes statistics safely under concurrent inserts and repairs unchanged relations", async () => {
        await source
            .getRepository(Game)
            .insert({ id: 14002, name: "Concurrent", slug: "concurrent" });
        await Promise.all([
            source.transaction((manager) =>
                ensureStatisticsTarget(
                    manager,
                    StatisticsSourceType.GAME,
                    14002,
                ),
            ),
            source.transaction((manager) =>
                ensureStatisticsTarget(
                    manager,
                    StatisticsSourceType.GAME,
                    14002,
                ),
            ),
        ]);
        expect(
            await source.query(
                "SELECT statisticsTargetId FROM gi_game WHERE id = 14002 AND statisticsTargetId IS NOT NULL",
            ),
        ).toHaveLength(1);
        await source.getRepository(GameScreenshot).delete(102);
        await source.transaction((manager) =>
            service.createOrUpdate(
                normalizeIgdbGame(expandedGame(13001)),
                context(manager),
            ),
        );
        expect(
            await source.getRepository(GameScreenshot).countBy({ id: 102 }),
        ).toBe(1);
    });

    const saveGame = (data: Record<string, unknown>) =>
        source.transaction((manager) =>
            service.createOrUpdate(normalizeIgdbGame(data), context(manager)),
        );

    it("stores the edition link only when the base game exists locally", async () => {
        await saveGame({
            id: 18401,
            name: "Base game",
            slug: "base-game",
            checksum: "base",
            cover: { id: 18411, image_id: "base-cover" },
        });
        await saveGame({
            id: 18402,
            name: "Edition",
            slug: "edition",
            checksum: "edition",
            version_parent: 18401,
            version_title: "Edition title",
            cover: { id: 18412, image_id: "edition-cover" },
        });
        expect(
            await source.getRepository(Game).findOneByOrFail({ id: 18402 }),
        ).toMatchObject({
            versionParentId: 18401,
            versionTitle: "Edition title",
        });

        await saveGame({
            id: 18403,
            name: "Orphan edition",
            slug: "orphan-edition",
            checksum: "orphan",
            version_parent: 18999,
            version_title: "Orphan",
            cover: { id: 18413, image_id: "orphan-cover" },
        });
        expect(
            await source.getRepository(Game).findOneByOrFail({ id: 18403 }),
        ).toMatchObject({ versionParentId: null, versionTitle: null });
        expect(await source.getRepository(Game).countBy({ id: 18999 })).toBe(0);
    });

    it("stores edition cover options for an edition and its base game", async () => {
        await saveGame({
            id: 18101,
            name: "Base game",
            slug: "base-game",
            checksum: "base",
            cover: {
                id: 18111,
                image_id: "base-cover",
                checksum: "base-image",
                width: 10,
                height: 20,
            },
        });
        expect(
            await source
                .getRepository(GameCoverOption)
                .countBy({ gameId: 18101 }),
        ).toBe(0);

        await saveGame({
            id: 18102,
            name: "Deluxe edition",
            slug: "deluxe-edition",
            checksum: "edition",
            version_parent: 18101,
            version_title: "Deluxe",
            cover: {
                id: 18112,
                image_id: "edition-cover",
                checksum: "edition-image",
                width: 30,
                height: 40,
            },
        });
        expect(
            await source.getRepository(GameCoverOption).findOneByOrFail({
                origin: GameCoverOrigin.Game,
                igdbId: 18102,
            }),
        ).toMatchObject({
            gameId: 18101,
            kind: GameCoverKind.Edition,
            label: "Deluxe",
            imageId: "edition-cover",
            checksum: "edition-image",
            width: 30,
            height: 40,
        });
        expect(
            await source.getRepository(GameCoverOption).findOneByOrFail({
                origin: GameCoverOrigin.Game,
                igdbId: 18101,
            }),
        ).toMatchObject({
            gameId: 18101,
            kind: GameCoverKind.Edition,
            label: "Base game",
            imageId: "base-cover",
        });

        // Re-importing a base that already has stored editions restores its own option.
        await source.getRepository(GameCoverOption).delete({
            origin: GameCoverOrigin.Game,
            igdbId: 18101,
        });
        await saveGame({
            id: 18101,
            name: "Base game",
            slug: "base-game",
            checksum: "base",
            cover: {
                id: 18111,
                image_id: "base-cover",
                checksum: "base-image",
            },
        });
        expect(
            await source.getRepository(GameCoverOption).findOneByOrFail({
                origin: GameCoverOrigin.Game,
                igdbId: 18101,
            }),
        ).toMatchObject({ gameId: 18101, label: "Base game" });

        await saveGame({
            id: 18103,
            name: "Standalone",
            slug: "standalone",
            checksum: "standalone",
            cover: { id: 18113, image_id: "standalone-cover" },
        });
        expect(
            await source.getRepository(GameCoverOption).countBy({
                origin: GameCoverOrigin.Game,
                igdbId: 18103,
            }),
        ).toBe(0);
    });

    it("keeps the same edition option and user choice when the cover changes", async () => {
        const edition = (cover: Record<string, unknown>, checksum: string) => ({
            id: 18202,
            name: "Collector edition",
            slug: "collector-edition",
            checksum,
            version_parent: 18201,
            version_title: "Collector",
            cover,
        });
        await saveGame({
            id: 18201,
            name: "Base two",
            slug: "base-two",
            checksum: "base-two",
            cover: { id: 18211, image_id: "base-two-cover" },
        });
        await saveGame(
            edition(
                { id: 18212, image_id: "old-cover", checksum: "old" },
                "one",
            ),
        );
        const option = await source
            .getRepository(GameCoverOption)
            .findOneByOrFail({
                origin: GameCoverOrigin.Game,
                igdbId: 18202,
            });
        await source
            .getRepository(Profile)
            .insert({ userId: "cover-user", username: "cover-user" });
        await source.getRepository(UserGameCover).insert({
            userId: "cover-user",
            gameId: 18202,
            coverOptionId: option.id,
        });

        await saveGame(
            edition(
                { id: 18213, image_id: "new-cover", checksum: "new" },
                "two",
            ),
        );
        const updated = await source
            .getRepository(GameCoverOption)
            .findOneByOrFail({
                origin: GameCoverOrigin.Game,
                igdbId: 18202,
            });
        expect(updated.id).toBe(option.id);
        expect(updated).toMatchObject({
            imageId: "new-cover",
            checksum: "new",
        });
        expect(
            await source.getRepository(UserGameCover).findOneByOrFail({
                userId: "cover-user",
                gameId: 18202,
            }),
        ).toMatchObject({ coverOptionId: option.id });

        await saveGame(
            edition(
                { id: 18213, image_id: "new-cover", checksum: "new" },
                "two",
            ),
        );
        expect(
            await source.getRepository(GameCoverOption).countBy({
                origin: GameCoverOrigin.Game,
                igdbId: 18202,
            }),
        ).toBe(1);
    });

    it("stores totalRating and totalRatingCount and clears them to null when omitted on refresh", async () => {
        const refresh = (data: Record<string, unknown>) =>
            source.transaction((manager) =>
                service.createOrUpdate(normalizeIgdbGame(data), {
                    ...context(manager),
                    reconcileRelations: true,
                }),
            );
        await refresh({
            id: 18501,
            name: "Rated game",
            slug: "rated-game",
            checksum: "rated",
            total_rating: 87.25,
            total_rating_count: 42,
        });
        expect(
            await source.getRepository(Game).findOneByOrFail({ id: 18501 }),
        ).toMatchObject({ totalRating: 87.25, totalRatingCount: 42 });

        await refresh({
            id: 18501,
            name: "Rated game",
            slug: "rated-game",
            checksum: "rated",
            total_rating: 0,
            total_rating_count: 0,
        });
        expect(
            await source.getRepository(Game).findOneByOrFail({ id: 18501 }),
        ).toMatchObject({ totalRating: 0, totalRatingCount: 0 });

        await refresh({
            id: 18501,
            name: "Rated game",
            slug: "rated-game",
            checksum: "rated",
        });
        expect(
            await source.getRepository(Game).findOneByOrFail({ id: 18501 }),
        ).toMatchObject({ totalRating: null, totalRatingCount: null });
    });

    it("fast-loads detail relations with the same shape as TypeORM in 5 queries instead of 18", async () => {
        await source.transaction((manager) =>
            service.createOrUpdate(
                normalizeIgdbGame({
                    ...expandedGame(18601),
                    screenshots: [
                        { id: 18620, image_id: "sc1", url: "//img/sc1.jpg" },
                        { id: 18621, image_id: "sc2", url: "//img/sc2.jpg" },
                    ],
                    artworks: [
                        { id: 18630, image_id: "aw1", url: "//img/aw1.jpg" },
                    ],
                    genres: [{ id: 18640, name: "RPG", slug: "rpg" }],
                    game_modes: [
                        { id: 18641, name: "Single player", slug: "sp" },
                    ],
                    themes: [{ id: 18642, name: "Fantasy", slug: "fantasy" }],
                    platforms: [{ id: 18643, name: "PC", abbreviation: "PC" }],
                    player_perspectives: [
                        { id: 18644, name: "Third person", slug: "tp" },
                    ],
                }),
                context(manager),
            ),
        );
        await source.transaction((manager) =>
            service.createOrUpdate(
                normalizeIgdbGame({
                    id: 18602,
                    name: "Bare game",
                    slug: "bare-game",
                    checksum: "bare",
                }),
                context(manager),
            ),
        );

        const relations = {
            artworks: true,
            cover: true,
            gameModes: true,
            genres: true,
            involvedCompanies: { company: true },
            platforms: true,
            playerPerspectives: true,
            screenshots: true,
            themes: true,
        } as const;

        const repository = new GameRepositoryService(
            source,
            null as any,
            null as any,
            source.getRepository(Game),
            { mget: async () => [], mset: async () => {} } as any,
        );

        const normalize = (g: Game) => {
            const plain = JSON.parse(JSON.stringify(g));
            for (const key of [
                "artworks",
                "screenshots",
                "genres",
                "gameModes",
                "themes",
                "platforms",
                "playerPerspectives",
                "involvedCompanies",
            ]) {
                plain[key]?.sort(
                    (a: { id: number }, b: { id: number }) => a.id - b.id,
                );
            }
            return plain;
        };

        const countQueries = async <T>(fn: () => Promise<T>) => {
            const queries: string[] = [];
            const logSpy = jest
                .spyOn(source.logger, "logQuery")
                .mockImplementation((query: string) => {
                    queries.push(query);
                });
            try {
                const value = await fn();
                return { value, count: queries.length };
            } finally {
                logSpy.mockRestore();
            }
        };

        // Warm the in-memory static lookup maps first, matching steady-state production reads.
        await repository.findOneByIdOrFail(18601, { relations });

        const fastOne = await countQueries(() =>
            repository.findOneByIdOrFail(18601, { relations }),
        );
        const typeormOne = await countQueries(() =>
            source.getRepository(Game).findOneOrFail({
                where: { id: 18601 },
                relations,
                relationLoadStrategy: "query",
            }),
        );

        expect(normalize(fastOne.value)).toEqual(normalize(typeormOne.value));
        expect(fastOne.count).toBe(5);
        expect(typeormOne.count).toBeGreaterThanOrEqual(18);

        const fastCoverOnly = await countQueries(() =>
            repository.findOneByIdOrFail(18601, {
                relations: { cover: true },
            }),
        );
        expect(fastCoverOnly.count).toBe(1);
        expect(fastCoverOnly.value.cover).toEqual(typeormOne.value.cover);

        const fastBatch = await repository.findAllByIds({
            gameIds: [18601, 18602],
            relations,
        });
        const typeormBatch = await source.getRepository(Game).find({
            where: { id: In([18601, 18602]) },
            relations,
            relationLoadStrategy: "query",
        });
        const byId = new Map(typeormBatch.map((g) => [g.id, g]));
        expect(fastBatch.map(normalize)).toEqual(
            [18601, 18602].map((id) => normalize(byId.get(id)!)),
        );
    });
});
