import "reflect-metadata";
import { randomInt, randomUUID } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";
import { createCache } from "cache-manager";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { StatisticsRankingService } from "./statistics-ranking.service";
import { StatisticsSourceType } from "./statistics.constants";
import { EGameCategory } from "../game/game-repository/game-repository.constants";
import { MATURE_THEME_ID } from "../game/game-filter/game-filter.constants";
import { ensureStatisticsTarget } from "./statistics-target.repository";

describe("statistics rankings", () => {
    let dataSource: DataSource;
    let service: StatisticsRankingService;

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        service = new StatisticsRankingService(dataSource);
    });

    afterAll(async () => {
        if (dataSource?.isInitialized) await dataSource.destroy();
    });

    async function createGame(
        id: number,
        options: { aggregatedRatingCount?: number | null; firstReleaseDate?: Date | string | null } = {},
    ) {
        const aggregatedRatingCount =
            options.aggregatedRatingCount !== undefined ? options.aggregatedRatingCount : 1;
        const firstReleaseDate = options.firstReleaseDate ?? null;
        await dataSource.query(
            "INSERT INTO game (id, name, slug, aggregatedRatingCount, firstReleaseDate) VALUES (?, ?, ?, ?, ?)",
            [id, `Ranking ${id}`, `ranking-${id}`, aggregatedRatingCount, firstReleaseDate],
        );
        return dataSource.transaction(async (manager) =>
            Number(await ensureStatisticsTarget(manager, StatisticsSourceType.GAME, id)),
        );
    }

    async function setMetric(targetId: number, code: string, value: number) {
        await dataSource.query(
            `INSERT INTO metric_total (targetId, metricCode, metricValue) VALUES (?, ?, ?)
            ON DUPLICATE KEY UPDATE metricValue = VALUES(metricValue)`,
            [targetId, code, value],
        );
    }

    async function createReview(gameId: number, owner: string, isPublic: boolean, score: number) {
        const collectionId = randomUUID();
        const entryId = randomUUID();
        const reviewId = randomUUID();
        await dataSource.query(
            "INSERT IGNORE INTO profile (userId, username, createdAt, updatedAt) VALUES (?, ?, NOW(), NOW())",
            [owner, `u_${owner.slice(0, 16)}`],
        );
        await dataSource.query("INSERT IGNORE INTO library (userId) VALUES (?)", [owner]);
        await dataSource.query(
            "INSERT INTO collection (id, name, isPublic, libraryUserId) VALUES (?, ?, ?, ?)",
            [collectionId, `ranking-${collectionId}`, isPublic ? 1 : 0, owner],
        );
        await dataSource.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, ?, ?, 'planned')",
            [entryId, gameId, owner],
        );
        await dataSource.query(
            "INSERT INTO collection_entry_collections_collection (collectionEntryId, collectionId) VALUES (?, ?)",
            [entryId, collectionId],
        );
        await dataSource.query(
            "INSERT INTO review (id, gameId, profileUserId, collectionEntryId, rating) VALUES (?, ?, ?, ?, 4)",
            [reviewId, gameId, owner, entryId],
        );
        const targetId = await dataSource.transaction((manager) =>
            ensureStatisticsTarget(manager, StatisticsSourceType.REVIEW, reviewId),
        );
        await setMetric(Number(targetId), "views", score);
        return reviewId;
    }

    it("filters games in SQL before paging, excludes mature games, and omits zero scores", async () => {
        const firstId = 2_000_000_000 - randomInt(100_000);
        const zeroId = firstId + 1;
        const matureId = firstId + 2;
        const tiedId = firstId + 3;
        const targets = new Map<number, number>();
        for (const id of [firstId, zeroId, tiedId, matureId]) targets.set(id, await createGame(id));
        await setMetric(targets.get(firstId)!, "views", 10);
        await setMetric(targets.get(matureId)!, "views", 100);
        const themeId = randomInt(1_000_000, 2_000_000_000);
        await dataSource.query(
            "INSERT IGNORE INTO game_theme (id, name, slug) VALUES (?, 'Mature', 'mature'), (?, ?, ?)",
            [MATURE_THEME_ID, themeId, `Adventure ${themeId}`, `adventure-${themeId}`],
        );
        await dataSource.query(
            "INSERT INTO game_themes_game_theme (gameId, gameThemeId) VALUES (?, ?), (?, ?), (?, ?)",
            [firstId, themeId, zeroId, themeId, matureId, MATURE_THEME_ID],
        );

        const page = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids: [firstId, zeroId, tiedId, matureId], themes: [themeId] } as any,
            limit: 10,
            offset: 0,
        });
        expect(page.pagination.total).toBe(1);
        expect(page.items.map((item: any) => item.sourceId)).toEqual([firstId]);

        const allGames = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids: [zeroId, tiedId, matureId] } as any,
            limit: 20,
            offset: 0,
        });
        expect(allGames.items).toEqual([]);
        expect(allGames.pagination).toEqual({ total: 0, limit: 20, offset: 0, hasNextPage: false });
    });

    it("pages positive scores in tie tuple order without padding zeros or missing prepared scores", async () => {
        const firstId = 2_050_000_000 - randomInt(100_000);
        const ids = Array.from({ length: 5 }, (_, index) => firstId + index);
        const targets = new Map<number, number>();
        for (const id of [...ids].reverse()) targets.set(id, await createGame(id));
        for (const [index, score] of [[0, 2], [1, 9], [2, 0], [4, 9]]) {
            await dataSource.query(
                `INSERT INTO ranking_score (rankingKey, targetId, score, definitionVersion, computedAt)
                 VALUES ('game:popular:month', ?, ?, 'engagement-v1', CURRENT_TIMESTAMP(6))`,
                [targets.get(ids[index]), score],
            );
        }
        await setMetric(targets.get(ids[3])!, "views", 123);
        await setMetric(targets.get(ids[3])!, "likes_current", 7);
        const expected = [ids[1], ids[4], ids[0]];
        for (const offset of [0, 1, 2, 3, 4, 5, 10000]) {
            const page = await service.findRankings(undefined, {
                sourceType: StatisticsSourceType.GAME,
                mode: "popular" as any,
                period: "month",
                criteria: { ids } as any,
                limit: 2,
                offset,
            });
            expect(page.items.map((item: any) => item.sourceId)).toEqual(expected.slice(offset, offset + 2));
            expect(page.pagination).toEqual({ total: 3, limit: 2, offset, hasNextPage: offset + 2 < 3 });
        }
        const genreId = randomInt(1_000_000, 2_000_000_000);
        for (const id of [genreId, genreId + 1])
            await dataSource.query("INSERT INTO game_genre (id, name, slug) VALUES (?, ?, ?)", [id, `Ranking ${id}`, `ranking-${id}`]);
        await dataSource.query(
            "INSERT INTO game_genres_game_genre (gameId, gameGenreId) VALUES (?, ?), (?, ?), (?, ?), (?, ?)",
            [ids[4], genreId, ids[4], genreId + 1, ids[0], genreId, ids[2], genreId + 1],
        );
        const filtered = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "month",
            criteria: { ids, genres: [genreId, genreId + 1] } as any,
            limit: 2,
            offset: 1,
        });
        expect(filtered.pagination.total).toBe(2);
        expect(filtered.items.map((item: any) => item.sourceId)).toEqual([ids[0]]);
        expect(filtered.pagination.hasNextPage).toBe(false);
    });

    it("orders games with equal scores by critic review count against native ID order", async () => {
        const baseId = 2_180_000_000 - randomInt(100_000);
        const lowerId = baseId + 1;
        const higherId = baseId + 2;

        const lowerIdTarget = await createGame(lowerId, {
            aggregatedRatingCount: 2,
            firstReleaseDate: new Date("2020-01-01T00:00:00Z"),
        });
        const higherIdTarget = await createGame(higherId, {
            aggregatedRatingCount: 10,
            firstReleaseDate: new Date("2020-01-01T00:00:00Z"),
        });

        await setMetric(lowerIdTarget, "views", 50);
        await setMetric(higherIdTarget, "views", 50);

        const page = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids: [lowerId, higherId] } as any,
            limit: 10,
            offset: 0,
        });

        expect(page.items.map((item: any) => item.sourceId)).toEqual([higherId, lowerId]);
    });

    it("orders games with equal score and critic count by newer release date, with null date last", async () => {
        const baseId = 2_190_000_000 - randomInt(100_000);
        const olderId = baseId + 1;
        const newerId = baseId + 2;
        const nullDateId = baseId + 3;

        const olderTarget = await createGame(olderId, {
            aggregatedRatingCount: 5,
            firstReleaseDate: new Date("2021-01-01T00:00:00Z"),
        });
        const newerTarget = await createGame(newerId, {
            aggregatedRatingCount: 5,
            firstReleaseDate: new Date("2023-01-01T00:00:00Z"),
        });
        const nullDateTarget = await createGame(nullDateId, {
            aggregatedRatingCount: 5,
            firstReleaseDate: null,
        });

        await setMetric(olderTarget, "views", 50);
        await setMetric(newerTarget, "views", 50);
        await setMetric(nullDateTarget, "views", 50);

        const page = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids: [olderId, newerId, nullDateId] } as any,
            limit: 10,
            offset: 0,
        });

        expect(page.items.map((item: any) => item.sourceId)).toEqual([newerId, olderId, nullDateId]);
    });

    it("keeps ascending native ID across two consecutive pages for full ties with no repeat or skip", async () => {
        const baseId = 2_200_000_000 - randomInt(100_000);
        const ids = [baseId + 1, baseId + 2, baseId + 3, baseId + 4];
        const releaseDate = new Date("2022-06-01T00:00:00Z");

        for (const id of ids) {
            const target = await createGame(id, {
                aggregatedRatingCount: 5,
                firstReleaseDate: releaseDate,
            });
            await setMetric(target, "views", 40);
        }

        const page1 = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids } as any,
            limit: 2,
            offset: 0,
        });
        const page2 = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids } as any,
            limit: 2,
            offset: 2,
        });

        expect(page1.items.map((item: any) => item.sourceId)).toEqual([ids[0], ids[1]]);
        expect(page2.items.map((item: any) => item.sourceId)).toEqual([ids[2], ids[3]]);
        expect(page1.pagination).toEqual({ total: 4, limit: 2, offset: 0, hasNextPage: true });
        expect(page2.pagination).toEqual({ total: 4, limit: 2, offset: 2, hasNextPage: false });
    });

    it("serves missing presets from projected metrics without rebuilding a key during the request", async () => {
        const gameId = 2_060_000_000 - randomInt(100_000);
        const targetId = await createGame(gameId);
        await setMetric(targetId, "views", 13);
        await setMetric(targetId, "like_credit", 2);
        await dataSource.query(
            "INSERT INTO metric_hour (targetId, metricCode, bucketStart, metricValue) VALUES (?, 'views', DATE_FORMAT(UTC_TIMESTAMP() - INTERVAL 2 HOUR, '%Y-%m-%d %H:00:00'), 3)",
            [targetId],
        );
        for (const [period, expectedScore] of [["all", 23], ["day", 3]] as const) {
            const key = `game:popular:${period}`;
            await dataSource.query("DELETE FROM ranking_score WHERE rankingKey = ?", [key]);
            const page = await service.findRankings(undefined, {
                sourceType: StatisticsSourceType.GAME,
                mode: "popular" as any,
                period,
                criteria: { ids: [gameId] } as any,
                limit: 20,
                offset: 0,
            });
            expect(page.items).toEqual([expect.objectContaining({ sourceId: gameId, score: expectedScore, viewsCount: 13 })]);
            const [count] = await dataSource.query("SELECT COUNT(*) AS total FROM ranking_score WHERE rankingKey = ?", [key]);
            expect(Number(count.total)).toBe(0);
        }
    });

    it.each(["all", "year"])("defaults %s rankings to main games, remakes and remasters and supports explicit categories", async (period) => {
        const firstId = 2_070_000_000 - randomInt(100_000);
        const categories = [EGameCategory.Main, EGameCategory.Remake, EGameCategory.Remaster, EGameCategory.DlcAddon, EGameCategory.Expansion];
        const ids = categories.map((_, index) => firstId + index);
        for (const [index, category] of categories.entries()) {
            const targetId = await createGame(ids[index]);
            await dataSource.query("UPDATE game SET category = ? WHERE id = ?", [category, ids[index]]);
            await setMetric(targetId, "views", 10);
            await dataSource.query(
                "INSERT INTO metric_hour (targetId, metricCode, bucketStart, metricValue) VALUES (?, 'views', DATE_FORMAT(UTC_TIMESTAMP() - INTERVAL 2 HOUR, '%Y-%m-%d %H:00:00'), 10)",
                [targetId],
            );
        }
        if (period === "year") await (service as any).refreshKey(StatisticsSourceType.GAME, "popular", period);
        const request = { sourceType: StatisticsSourceType.GAME, mode: "popular", period, criteria: { ids }, limit: 20, offset: 0 } as any;
        for (const category of [undefined, []]) {
            const page = await service.findRankings(undefined, { ...request, criteria: { ids, category } });
            expect(page.items.map((item: any) => item.sourceId)).toEqual(ids.slice(0, 3));
            expect(page.pagination.total).toBe(3);
        }
        const expansions = await service.findRankings(undefined, {
            ...request, criteria: { ids, category: [EGameCategory.DlcAddon, EGameCategory.Expansion] },
        });
        expect(expansions.items.map((item: any) => item.sourceId)).toEqual(ids.slice(3));
        expect(expansions.pagination.total).toBe(2);
    });

    it("prepares only positive game scores and drops games whose score fell to zero", async () => {
        const firstId = 2_090_000_000 - randomInt(100_000);
        const scored = await createGame(firstId);
        const unscored = await createGame(firstId + 1);
        // No read can return an unreviewed released game, so it is never prepared; an upcoming one still is.
        const unreviewed = await createGame(firstId + 2, {
            aggregatedRatingCount: 0,
            firstReleaseDate: new Date("2020-01-01T00:00:00Z"),
        });
        const upcoming = await createGame(firstId + 3, {
            aggregatedRatingCount: 0,
            firstReleaseDate: new Date(Date.now() + 365 * 86_400_000),
        });
        await setMetric(scored, "views", 4);
        await setMetric(unreviewed, "views", 9);
        await setMetric(upcoming, "views", 2);
        const rows = () => dataSource.query(
            "SELECT targetId, score FROM ranking_score WHERE rankingKey = 'game:popular:all' AND targetId IN (?, ?, ?) ORDER BY score DESC",
            [scored, unscored, unreviewed],
        );
        try {
            await (service as any).refreshKey(StatisticsSourceType.GAME, "popular", "all");
            expect((await rows()).map((row: any) => [Number(row.targetId), Number(row.score)])).toEqual([[scored, 4]]);
            const [prepared] = await dataSource.query(
                "SELECT score FROM ranking_score WHERE rankingKey = 'game:popular:all' AND targetId = ?",
                [upcoming],
            );
            expect(Number(prepared?.score)).toBe(2);
            await setMetric(scored, "views", 0);
            await (service as any).refreshKey(StatisticsSourceType.GAME, "popular", "all");
            expect(await rows()).toEqual([]);
        } finally {
            // Other tests read "all" live; a published key would switch them to prepared scores.
            await dataSource.query("DELETE FROM ranking_score WHERE rankingKey = 'game:popular:all'");
        }
    });

    it("rechecks cached positive-score eligibility even when the total stays unchanged", async () => {
        const firstId = 2_080_000_000 - randomInt(100_000);
        const firstTarget = await createGame(firstId);
        const secondTarget = await createGame(firstId + 1);
        await setMetric(firstTarget, "views", 5);
        const cache = createCache();
        const rankings = new StatisticsRankingService(dataSource, cache);
        const request = { sourceType: StatisticsSourceType.GAME, mode: "popular", period: "all",
            criteria: { ids: [firstId, firstId + 1] }, limit: 20, offset: 0 } as any;
        const first = await rankings.findRankings(undefined, request);
        expect(first.items.map((item: any) => item.sourceId)).toEqual([firstId]);
        await setMetric(firstTarget, "views", 0);
        await setMetric(secondTarget, "views", 5);
        const changed = await rankings.findRankings(undefined, request);
        expect(changed.pagination.total).toBe(first.pagination.total);
        expect(changed.items.map((item: any) => item.sourceId)).toEqual([firstId + 1]);
        await cache.disconnect();
    });

    it("ranks reviews whatever their collection privacy and rejects unbounded recent/all rankings", async () => {
        const gameId = 2_000_000_000 - randomInt(100_000);
        await createGame(gameId);
        const publicOwner = randomUUID();
        const privateOwner = randomUUID();
        const publicReview = await createReview(gameId, publicOwner, true, 3);
        const privateReview = await createReview(gameId, privateOwner, false, 50);
        const page = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.REVIEW,
            mode: "popular" as any,
            period: "all",
            gameId,
            reviewId: privateReview,
            limit: 10,
            offset: 0,
        });
        expect(page.items.map((item: any) => item.sourceId)).toEqual(
            expect.arrayContaining([publicReview, privateReview]),
        );
        await expect(service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "recent" as any,
            period: "all",
            limit: 20,
            offset: 0,
        })).rejects.toThrow(BadRequestException);
    });

    it("retains microseconds in explicit ranking intervals", async () => {
        const gameId = 2_100_000_000 - randomInt(100_000);
        const targetId = await createGame(gameId);
        const namespace = randomUUID();
        for (const [index, occurredAt] of [
            "2025-04-12 10:20:00.000122",
            "2025-04-12 10:20:00.000123",
            "2025-04-12 10:20:00.000124",
            "2025-04-12 10:20:00.000125",
        ].entries()) {
            await dataSource.query(
                `INSERT INTO statistics_event (eventKey, eventVersion, eventKind, targetId, occurredAt, projectionState, nextAttemptAt)
                VALUES (?, 1, 'view.recorded', ?, ?, 'done', CURRENT_TIMESTAMP(6))`,
                [`ranking-micro:${namespace}:${index}`, targetId, occurredAt],
            );
        }
        const page = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            from: "2025-04-12T10:20:00.000123Z",
            to: "2025-04-12T10:20:00.000125Z",
            criteria: { ids: [gameId] } as any,
            limit: 10,
            offset: 0,
        });
        expect(page.items).toEqual([
            expect.objectContaining({ sourceId: gameId, score: 2 }),
        ]);
        expect(page.effectiveFrom).toBe("2025-04-12T10:20:00.000123Z");
        expect(page.effectiveTo).toBe("2025-04-12T10:20:00.000125Z");
        await expect(service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids: [-1] } as any,
            limit: 20,
            offset: 0,
        })).rejects.toThrow(BadRequestException);
    });

    it("uses first-like weights and halves recent scores after 24 hours", async () => {
        const gameId = 2_100_000_000 - randomInt(100_000);
        const targetId = await createGame(gameId);
        await dataSource.query(
            "INSERT INTO metric_hour (targetId, metricCode, bucketStart, metricValue) VALUES (?, 'views', '2025-04-10 10:00:00', 1), (?, 'like_credit', '2025-04-10 10:00:00', 1)",
            [targetId, targetId],
        );
        const request = { sourceType: StatisticsSourceType.GAME, mode: "recent", from: "2025-04-10T10:00:00Z", criteria: { ids: [gameId] } } as any;
        const first = await service.findRankings(undefined, { ...request, to: "2025-04-11T10:00:00Z" });
        const later = await service.findRankings(undefined, { ...request, to: "2025-04-12T10:00:00Z" });
        expect(first.items[0].score).toBeCloseTo(3);
        expect(later.items[0].score).toBeCloseTo(1.5);
        const popular = await service.findRankings(undefined, { ...request, mode: "popular", to: "2025-04-12T10:00:00Z" });
        expect(popular.items[0].score).toBe(6);
        await expect(service.findRankings(undefined, { ...request, period: "day", to: "2025-04-12T10:00:00Z" })).rejects.toThrow(BadRequestException);
    });

    it.each([StatisticsSourceType.GAME, StatisticsSourceType.REVIEW])("shares public %s pages across actors for fifteen minutes", async (sourceType) => {
        const gameId = 2_120_000_000 - randomInt(100_000);
        let targetId = await createGame(gameId);
        const owner = randomUUID();
        let sourceId: string | number = gameId;
        if (sourceType === StatisticsSourceType.REVIEW) {
            sourceId = await createReview(gameId, owner, true, 8);
            const [review] = await dataSource.query("SELECT statisticsTargetId FROM review WHERE id = ?", [sourceId]);
            targetId = Number(review.statisticsTargetId);
        }
        await setMetric(targetId, "views", 8);
        const cache = createCache();
        const written = jest.spyOn(cache, "set");
        const rankings = new StatisticsRankingService(dataSource, cache);
        const request = { sourceType, mode: "popular", period: "all", limit: 20, offset: 0,
            ...(sourceType === StatisticsSourceType.GAME ? { criteria: { ids: [gameId] } } : { gameId }) } as any;
        const before = Date.now();
        await rankings.findRankings(owner, request);
        await setMetric(targetId, "views", 99);
        for (const actor of [randomUUID(), undefined]) {
            const page = await rankings.findRankings(actor, request);
            expect(page.items).toEqual([expect.objectContaining({ sourceId, viewsCount: 8 })]);
        }
        expect(written).toHaveBeenCalledTimes(1);
        const cached = await cache.stores[0].get(written.mock.calls[0][0], { raw: true });
        expect(cached?.expires).toBeGreaterThanOrEqual(before + 15 * 60_000);
        expect(cached?.expires).toBeLessThanOrEqual(Date.now() + 15 * 60_000);
        await cache.disconnect();
    });

    it("refreshes a cached page immediately when new prepared scores are published", async () => {
        const firstId = 2_130_000_000 - randomInt(100_000);
        const firstTarget = await createGame(firstId);
        const secondTarget = await createGame(firstId + 1);
        const key = "game:popular:month";
        await dataSource.query(
            `INSERT INTO ranking_score (rankingKey, targetId, score, definitionVersion, computedAt)
             VALUES (?, ?, 1, 'engagement-v1', '2025-04-12 10:00:00'), (?, ?, 2, 'engagement-v1', '2025-04-12 10:00:00')`,
            [key, firstTarget, key, secondTarget],
        );
        await dataSource.query("UPDATE ranking_score SET computedAt = '2025-04-12 10:00:00' WHERE rankingKey = ?", [key]);
        const cache = createCache();
        const rankings = new StatisticsRankingService(dataSource, cache);
        const request = { sourceType: StatisticsSourceType.GAME, mode: "popular", period: "month",
            criteria: { ids: [firstId, firstId + 1] }, limit: 1, offset: 0 } as any;
        const first = await rankings.findRankings(undefined, request);
        expect(first.items[0].sourceId).toBe(firstId + 1);
        await dataSource.query(
            "UPDATE ranking_score SET computedAt = '2025-04-12 11:00:00', score = IF(targetId = ?, 10, score) WHERE rankingKey = ?",
            [firstTarget, key],
        );
        const refreshed = await rankings.findRankings(undefined, request);
        expect(refreshed.items[0].sourceId).toBe(firstId);
        expect(refreshed.asOf).not.toBe(first.asOf);
        await cache.disconnect();
    });

    it("reuses a prepared game ranking response until the next refresh publishes new scores", async () => {
        const firstId = 2_190_000_000 - randomInt(100_000);
        const firstTarget = await createGame(firstId);
        const secondTarget = await createGame(firstId + 1);
        const key = "game:popular:week";
        await dataSource.query(
            `INSERT INTO ranking_score (rankingKey, targetId, score, definitionVersion, computedAt)
             VALUES (?, ?, 1, 'engagement-v1', '2025-05-01 10:00:00'), (?, ?, 2, 'engagement-v1', '2025-05-01 10:00:00')`,
            [key, firstTarget, key, secondTarget],
        );
        await dataSource.query("UPDATE ranking_score SET computedAt = '2025-05-01 10:00:00' WHERE rankingKey = ?", [key]);
        const cache = createCache();
        const rankings = new StatisticsRankingService(dataSource, cache);
        const request = { sourceType: StatisticsSourceType.GAME, mode: "popular", period: "week",
            criteria: { ids: [firstId, firstId + 1] }, limit: 2, offset: 0 } as any;
        const first = await rankings.findRankings(undefined, request);
        // A game leaving the ranking between refreshes is not re-checked: the response is served as published.
        await dataSource.query("UPDATE statistics_target SET isActive = 0 WHERE id = ?", [secondTarget]);
        const reused = await rankings.findRankings(undefined, request);
        expect(reused).toEqual(first);
        await dataSource.query("UPDATE ranking_score SET computedAt = '2025-05-01 16:00:00' WHERE rankingKey = ?", [key]);
        const refreshed = await rankings.findRankings(undefined, request);
        expect(refreshed.items.map((item: any) => item.sourceId)).toEqual([firstId]);
        await cache.disconnect();
    });

    it("loads a prepared game list once for requests that miss the cache together", async () => {
        const firstId = 2_200_000_000 - randomInt(100_000);
        const firstTarget = await createGame(firstId);
        const secondTarget = await createGame(firstId + 1);
        const key = "game:popular:week";
        await dataSource.query(
            `INSERT INTO ranking_score (rankingKey, targetId, score, definitionVersion, computedAt)
             VALUES (?, ?, 1, 'engagement-v1', '2025-06-01 10:00:00'), (?, ?, 2, 'engagement-v1', '2025-06-01 10:00:00')`,
            [key, firstTarget, key, secondTarget],
        );
        await dataSource.query("UPDATE ranking_score SET computedAt = '2025-06-01 10:00:00' WHERE rankingKey = ?", [key]);
        const cache = createCache();
        const rankings = new StatisticsRankingService(dataSource, cache);
        const queries = jest.spyOn(EntityManager.prototype, "query");
        const request = { sourceType: StatisticsSourceType.GAME, mode: "popular", period: "week",
            criteria: { ids: [firstId, firstId + 1] }, limit: 2, offset: 0 } as any;
        try {
            const pages = await Promise.all(Array.from({ length: 5 }, () => rankings.findRankings(undefined, request)));
            for (const page of pages)
                expect(page.items.map((item: any) => item.sourceId)).toEqual([firstId + 1, firstId]);
            const listQueries = queries.mock.calls.filter(([sql]) => String(sql).includes("SELECT g.id AS sourceId"));
            expect(listQueries).toHaveLength(1);
        } finally {
            queries.mockRestore();
            await cache.disconnect();
        }
    });

    it("keeps both reviews cached and ranked when collection privacy changes", async () => {
        const gameId = 2_140_000_000 - randomInt(100_000);
        await createGame(gameId);
        const firstReview = await createReview(gameId, randomUUID(), true, 4);
        const secondReview = await createReview(gameId, randomUUID(), false, 5);
        const cache = createCache();
        const rankings = new StatisticsRankingService(dataSource, cache);
        const request = { sourceType: StatisticsSourceType.REVIEW, mode: "popular", period: "all", gameId } as any;
        const first = await rankings.findRankings(randomUUID(), request);
        expect(first.items.map((item: any) => item.sourceId)).toEqual(
            expect.arrayContaining([firstReview, secondReview]),
        );
        expect(first.pagination.total).toBe(2);
        await dataSource.query(
            `UPDATE collection c JOIN collection_entry_collections_collection m ON m.collectionId = c.id
             JOIN review r ON r.collectionEntryId = m.collectionEntryId
             SET c.isPublic = IF(r.id = ?, 0, 1) WHERE r.id IN (?, ?)`,
            [firstReview, firstReview, secondReview],
        );
        const changed = await rankings.findRankings(undefined, request);
        expect(changed.pagination.total).toBe(2);
        expect(changed.items.map((item: any) => item.sourceId)).toEqual(
            expect.arrayContaining([firstReview, secondReview]),
        );
        await cache.disconnect();
    });

    it("keeps actor-specific cached filters separate and serves scores when cache is down", async () => {
        const gameId = 2_100_000_000 - randomInt(100_000);
        await createGame(gameId);
        const firstOwner = randomUUID();
        const secondOwner = randomUUID();
        const firstReview = await createReview(gameId, firstOwner, true, 4);
        const secondReview = await createReview(gameId, secondOwner, true, 1);
        const values = new Map<string, unknown>();
        const rankings = new StatisticsRankingService(dataSource, {
            get: async (key: string) => values.get(key),
            set: async (key: string, value: unknown) => { values.set(key, value); },
        } as any);
        const request = { sourceType: StatisticsSourceType.REVIEW, mode: "popular", period: "all", gameId, excludeOwn: true } as any;
        const first = await rankings.findRankings(firstOwner, request);
        const second = await rankings.findRankings(secondOwner, request);
        expect(first.items.map((item: any) => item.sourceId)).toEqual([secondReview]);
        expect(second.items.map((item: any) => item.sourceId)).toEqual([firstReview]);
        expect(values.size).toBe(2);
        expect((await rankings.findRankings(firstOwner, { ...request, authorId: firstOwner, reviewId: firstReview })).items).toEqual([]);
        const unavailableCache = new StatisticsRankingService(dataSource, {
            get: async () => { throw new Error("cache down"); },
            set: async () => { throw new Error("cache down"); },
        } as any);
        expect((await unavailableCache.findRankings(firstOwner, request)).items).toEqual(first.items);
    });

    it("excludes unreviewed released games with top scores and unreviewed games with null release dates, while ranking unreviewed upcoming games", async () => {
        const baseId = 2_150_000_000 - randomInt(100_000);
        const unreviewedReleasedId = baseId + 1;
        const reviewedReleasedId = baseId + 2;
        const unreviewedUpcomingId = baseId + 3;
        const unreviewedNullDateId = baseId + 4;

        const unreviewedReleasedTarget = await createGame(unreviewedReleasedId, {
            aggregatedRatingCount: 0,
            firstReleaseDate: new Date("2020-01-01T00:00:00Z"),
        });
        const reviewedReleasedTarget = await createGame(reviewedReleasedId, {
            aggregatedRatingCount: 5,
            firstReleaseDate: new Date("2020-01-01T00:00:00Z"),
        });
        const unreviewedUpcomingTarget = await createGame(unreviewedUpcomingId, {
            aggregatedRatingCount: 0,
            firstReleaseDate: new Date(Date.now() + 365 * 86_400_000),
        });
        const unreviewedNullDateTarget = await createGame(unreviewedNullDateId, {
            aggregatedRatingCount: 0,
            firstReleaseDate: null,
        });

        await setMetric(unreviewedReleasedTarget, "views", 100);
        await setMetric(reviewedReleasedTarget, "views", 50);
        await setMetric(unreviewedUpcomingTarget, "views", 40);
        await setMetric(unreviewedNullDateTarget, "views", 200);

        const page = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids: [unreviewedReleasedId, reviewedReleasedId, unreviewedUpcomingId, unreviewedNullDateId] } as any,
            limit: 20,
            offset: 0,
        });

        expect(page.pagination.total).toBe(2);
        expect(page.items.map((item: any) => item.sourceId)).toEqual([reviewedReleasedId, unreviewedUpcomingId]);
    });

    it("returns an empty page with total 0 when criteria.ids select only an unreviewed released game", async () => {
        const gameId = 2_160_000_000 - randomInt(100_000);
        const targetId = await createGame(gameId, {
            aggregatedRatingCount: 0,
            firstReleaseDate: new Date("2020-01-01T00:00:00Z"),
        });
        await setMetric(targetId, "views", 50);

        const page = await service.findRankings(undefined, {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids: [gameId] } as any,
            limit: 20,
            offset: 0,
        });

        expect(page.items).toEqual([]);
        expect(page.pagination.total).toBe(0);
    });

    it("drops a cached game when revalidation detects its critic count was reset to 0", async () => {
        const firstId = 2_170_000_000 - randomInt(100_000);
        const secondId = firstId + 1;
        const thirdId = firstId + 2;
        const firstTarget = await createGame(firstId, {
            aggregatedRatingCount: 3,
            firstReleaseDate: new Date("2020-01-01T00:00:00Z"),
        });
        const secondTarget = await createGame(secondId, {
            aggregatedRatingCount: 3,
            firstReleaseDate: new Date("2020-01-01T00:00:00Z"),
        });
        const thirdTarget = await createGame(thirdId, {
            aggregatedRatingCount: 0,
            firstReleaseDate: new Date("2020-01-01T00:00:00Z"),
        });
        await setMetric(firstTarget, "views", 10);
        await setMetric(secondTarget, "views", 8);
        await setMetric(thirdTarget, "views", 6);

        const cache = createCache();
        const rankings = new StatisticsRankingService(dataSource, cache);
        const request = {
            sourceType: StatisticsSourceType.GAME,
            mode: "popular" as any,
            period: "all",
            criteria: { ids: [firstId, secondId, thirdId] } as any,
            limit: 20,
            offset: 0,
        } as any;

        const first = await rankings.findRankings(undefined, request);
        expect(first.pagination.total).toBe(2);
        expect(first.items.map((item: any) => item.sourceId)).toEqual([firstId, secondId]);

        await dataSource.query("UPDATE game SET aggregatedRatingCount = 0 WHERE id = ?", [firstId]);
        await dataSource.query("UPDATE game SET aggregatedRatingCount = 3 WHERE id = ?", [thirdId]);

        const changed = await rankings.findRankings(undefined, request);
        expect(changed.pagination.total).toBe(first.pagination.total);
        expect(changed.items.map((item: any) => item.sourceId)).toEqual([secondId, thirdId]);
        await cache.disconnect();
    });

    it("serves prepared game pages from ranking scores and reuses the filtered total across pages", async () => {
        const firstId = 2_210_000_000 - randomInt(100_000);
        const ids = [firstId, firstId + 1, firstId + 2];
        const targets = new Map<number, number>();
        for (const id of ids) targets.set(id, await createGame(id));
        const key = "game:popular:quarter";
        await dataSource.query("DELETE FROM ranking_score WHERE rankingKey = ?", [key]);
        await dataSource.query(
            `INSERT INTO ranking_score (rankingKey, targetId, score, definitionVersion, computedAt)
             VALUES (?, ?, 3, 'engagement-v1', '2025-06-01 10:00:00'),
                (?, ?, 2, 'engagement-v1', '2025-06-01 10:00:00'),
                (?, ?, 1, 'engagement-v1', '2025-06-01 10:00:00')`,
            [key, targets.get(ids[0]), key, targets.get(ids[1]), key, targets.get(ids[2])],
        );
        const queries: string[] = [];
        const originalTransaction = dataSource.transaction.bind(dataSource);
        const transaction = jest.spyOn(dataSource, "transaction").mockImplementation((async (...args: any[]) => {
            const callback = args[args.length - 1];
            return (originalTransaction as any)(async (manager: any) => {
                const query = manager.query.bind(manager);
                manager.query = (sql: string, parameters?: any[]) => {
                    queries.push(sql.replace(/\s+/g, " "));
                    return query(sql, parameters);
                };
                return callback(manager);
            });
        }) as any);
        const cache = createCache();
        try {
            const rankings = new StatisticsRankingService(dataSource, cache);
            const request = {
                sourceType: StatisticsSourceType.GAME,
                mode: "popular",
                period: "quarter",
                criteria: { ids },
                limit: 2,
            } as any;

            const first = await rankings.findRankings(undefined, { ...request, offset: 0 });
            expect(first.pagination.total).toBe(3);
            expect(first.items.map((item: any) => item.sourceId)).toEqual([ids[0], ids[1]]);

            const deep = await rankings.findRankings(undefined, { ...request, offset: 60 });
            expect(deep.pagination.total).toBe(3);
            expect(deep.items).toEqual([]);
            const pages = queries.filter((sql) => sql.includes("ORDER BY prepared.score DESC"));
            expect(pages).toHaveLength(1);
            expect(pages[0]).toContain("FROM ranking_score prepared STRAIGHT_JOIN game g");
            expect(pages[0]).toContain("prepared.rankingKey = ? AND prepared.score > 0");
            // The whole ranking fits in the prepared list, so its length is the total: no COUNT.
            expect(queries.filter((sql) => sql.includes("COUNT(*) AS total"))).toHaveLength(0);

            await dataSource.query(
                "UPDATE ranking_score SET computedAt = '2025-06-01 11:00:00', score = IF(targetId = ?, 0, score) WHERE rankingKey = ?",
                [targets.get(ids[2]), key],
            );
            const refreshed = await rankings.findRankings(undefined, { ...request, offset: 60 });
            expect(refreshed.pagination.total).toBe(2);
            expect(queries.filter((sql) => sql.includes("ORDER BY prepared.score DESC"))).toHaveLength(2);
        } finally {
            transaction.mockRestore();
            await dataSource.query("DELETE FROM ranking_score WHERE rankingKey = ?", [key]);
            await cache.disconnect();
        }
    });

    it("serves every page shape of a prepared filter from one list and reads pages past it from the database", async () => {
        const firstId = 2_220_000_000 - randomInt(100_000);
        const ids = Array.from({ length: 202 }, (_, index) => firstId + index);
        const targets: number[] = [];
        for (const id of ids) targets.push(await createGame(id));
        const key = "game:popular:half_year";
        await dataSource.query("DELETE FROM ranking_score WHERE rankingKey = ?", [key]);
        await dataSource.query(
            `INSERT INTO ranking_score (rankingKey, targetId, score, definitionVersion, computedAt) VALUES ${targets.map(() => "(?, ?, ?, 'engagement-v1', '2025-07-01 10:00:00')").join(", ")}`,
            targets.flatMap((targetId, index) => [key, targetId, 1000 - index]),
        );
        const queries: string[] = [];
        const originalTransaction = dataSource.transaction.bind(dataSource);
        const transaction = jest.spyOn(dataSource, "transaction").mockImplementation((async (...args: any[]) => {
            const callback = args[args.length - 1];
            return (originalTransaction as any)(async (manager: any) => {
                const query = manager.query.bind(manager);
                manager.query = (sql: string, parameters?: any[]) => {
                    queries.push(sql.replace(/\s+/g, " "));
                    return query(sql, parameters);
                };
                return callback(manager);
            });
        }) as any);
        const cache = createCache();
        const pageReads = () => queries.filter((sql) => sql.includes("ORDER BY prepared.score DESC")).length;
        const counts = () => queries.filter((sql) => sql.includes("COUNT(*) AS total")).length;
        try {
            const rankings = new StatisticsRankingService(dataSource, cache);
            const request = { sourceType: StatisticsSourceType.GAME, mode: "popular", period: "half_year" } as any;

            const shelf = await rankings.findRankings(undefined, { ...request, criteria: { ids }, limit: 10, offset: 0 });
            // Same filter spelled differently (array order) and another page size share the list.
            const later = await rankings.findRankings(undefined, { ...request, criteria: { ids: [...ids].reverse() }, limit: 20, offset: 180 });
            expect(shelf.items.map((item: any) => item.sourceId)).toEqual(ids.slice(0, 10));
            expect(later.items.map((item: any) => item.sourceId)).toEqual(ids.slice(180, 200));
            expect(later.pagination).toEqual({ total: 202, limit: 20, offset: 180, hasNextPage: true });
            expect(pageReads()).toBe(1);

            const past = await rankings.findRankings(undefined, { ...request, criteria: { ids }, limit: 20, offset: 195 });
            expect(past.items.map((item: any) => item.sourceId)).toEqual(ids.slice(195));
            expect(past.pagination.hasNextPage).toBe(false);
            expect(pageReads()).toBe(2);

            // Deep pages fired together reuse the list's total instead of each running the same COUNT.
            const deep = await Promise.all([200, 201].map((offset) =>
                rankings.findRankings(undefined, { ...request, criteria: { ids }, limit: 1, offset })));
            expect(deep.map((page: any) => page.items.map((item: any) => item.sourceId))).toEqual([[ids[200]], [ids[201]]]);
            expect(deep.map((page: any) => page.pagination.total)).toEqual([202, 202]);
            expect(pageReads()).toBe(4);
            expect(counts()).toBe(1);
        } finally {
            transaction.mockRestore();
            await dataSource.query("DELETE FROM ranking_score WHERE rankingKey = ?", [key]);
            await cache.disconnect();
        }
    });
});
