import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { addDays, DailyMode, dailyToday, mondayOf } from "./daily.constants";
import {
    DAILY_MIN_RATING,
    DAILY_MIN_TOTAL_RATING_COUNT,
    DailyPoolService,
    SPORT_GENRE_ID,
    TOTAL_RATING_BACKFILL_MIN_RECENT_GAMES,
    WEEKLY_POOL_WINDOW,
} from "./daily-pool.service";
import type { QueryRunner } from "typeorm";

const id = 987654321;
const date = "2099-01-01";
// Above the fixture in recognition score, so with the weekly window the fixture sits at pool position 501.
const DEEP_POOL_ID = 988_500_000;

describe("DailyPoolService on MySQL", () => {
    let db: DataSource;
    let tx: QueryRunner;
    let pool: DailyPoolService;
    const query = (sql: string, params: unknown[] = []) =>
        tx.query(sql, params);
    const pick = (mode = DailyMode.COVER) => pool.pick(mode, date);
    const pickWeekly = (mode = DailyMode.COVER) =>
        pool.pick(mode, date, WEEKLY_POOL_WINDOW);
    const pickPractice = (mode = DailyMode.COVER) => pool.pickPractice(mode);

    /** 500 games that qualify for every mode and outrank the fixture, filling positions 1-500. */
    const addDeepPool = async () => {
        const ids = Array.from({ length: 500 }, (_, n) => DEEP_POOL_ID + n);
        const rows = ids.map((gameId) => [
            gameId,
            `deep ${gameId}`,
            `deep-${gameId}`,
            0,
            85,
            2,
            "2000-01-01",
        ]);
        await query(
            "INSERT INTO game (id, name, slug, category, aggregatedRating, aggregatedRatingCount, firstReleaseDate) VALUES ?",
            [rows],
        );
        await query("INSERT INTO game_cover (id, gameId, url) VALUES ?", [
            ids.map((gameId) => [gameId, gameId, "fixture"]),
        ]);
        await query("INSERT INTO game_genre (id) VALUES ?", [
            ids.map((gameId) => [gameId]),
        ]);
        await query("INSERT INTO game_platform (id, name) VALUES ?", [
            ids.map((gameId) => [gameId, `platform ${gameId}`]),
        ]);
        await query("INSERT INTO game_company (id, name, slug) VALUES ?", [
            ids.map((gameId) => [
                gameId,
                `company ${gameId}`,
                `company-${gameId}`,
            ]),
        ]);
        await query(
            "INSERT INTO game_involved_company (id, companyId, developer, publisher, porting, supporting) VALUES ?",
            [ids.map((gameId) => [gameId, gameId, 1, 0, 0, 0])],
        );
        await query("INSERT INTO game_genres_game_genre VALUES ?", [
            ids.map((gameId) => [gameId, gameId]),
        ]);
        await query("INSERT INTO game_platform_games_game VALUES ?", [
            ids.map((gameId) => [gameId, gameId]),
        ]);
        await query(
            "INSERT INTO game_involved_companies_game_involved_company VALUES ?",
            [ids.map((gameId) => [gameId, gameId])],
        );
        return new Set(ids);
    };

    const addSpecsAttributes = async () => {
        await query("INSERT INTO game_genre (id) VALUES (?)", [id]);
        await query(
            "INSERT INTO game_platform (id, name) VALUES (?, 'fixture')",
            [id],
        );
        await query(
            "INSERT INTO game_company (id, name, slug) VALUES (?, 'fixture', ?)",
            [id, `fixture-${id}`],
        );
        await query(
            "INSERT INTO game_involved_company (id, companyId, developer, publisher, porting, supporting) VALUES (?, ?, 1, 0, 0, 0)",
            [id, id],
        );
        await query("INSERT INTO game_genres_game_genre VALUES (?, ?)", [
            id,
            id,
        ]);
        await query("INSERT INTO game_platform_games_game VALUES (?, ?)", [
            id,
            id,
        ]);
        await query(
            "INSERT INTO game_involved_companies_game_involved_company VALUES (?, ?)",
            [id, id],
        );
    };

    beforeAll(async () => {
        db = await createNotificationTestDataSource();
    }, 120000);
    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
    });
    beforeEach(async () => {
        tx = db.createQueryRunner();
        await tx.connect();
        await tx.startTransaction();
        pool = new DailyPoolService({ query: query } as DataSource);
        await query(
            "INSERT INTO game (id, name, slug, category, aggregatedRating, aggregatedRatingCount, firstReleaseDate) VALUES (?, ?, ?, 0, 80, 1, '2000-01-01')",
            [id, "Pool fixture", `pool-fixture-${id}`],
        );
        await query(
            "INSERT INTO game_cover (id, gameId, url) VALUES (?, ?, 'fixture')",
            [id, id],
        );
    });
    afterEach(async () => {
        await tx.rollbackTransaction();
        await tx.release();
    });

    it.each([null, 0, 1, 2])(
        "applies critic floor for %s regardless of popularity",
        async (count) => {
            await query(
                "INSERT INTO statistics_target (id, sourceType) VALUES (?, 'GAME')",
                [id],
            );
            await query(
                "UPDATE game SET aggregatedRatingCount = ?, statisticsTargetId = ? WHERE id = ?",
                [count, id, id],
            );
            await query(
                "INSERT INTO ranking_score (rankingKey, targetId, score, definitionVersion) VALUES ('game:popular:all', ?, 999, 'test')",
                [id],
            );
            expect(await pick()).toEqual(
                count ? { gameId: id, meta: {} } : null,
            );
        },
    );

    it.each([null, DAILY_MIN_RATING - 1, DAILY_MIN_RATING])(
        "enforces minimum critic rating %s",
        async (rating) => {
            await query("UPDATE game SET aggregatedRating = ? WHERE id = ?", [
                rating,
                id,
            ]);
            expect(await pick()).toEqual(
                rating !== null && rating >= DAILY_MIN_RATING
                    ? { gameId: id, meta: {} }
                    : null,
            );
        },
    );

    it.each([
        [null, false],
        ["1994-12-31", false],
        ["1995-01-01", true],
        ["2099-01-01", false],
    ])(
        "enforces release date window for %s across modes",
        async (releaseDate, eligible) => {
            await query("UPDATE game SET firstReleaseDate = ? WHERE id = ?", [
                releaseDate,
                id,
            ]);
            expect(await pick()).toEqual(
                eligible ? { gameId: id, meta: {} } : null,
            );
        },
    );

    it("excludes annual sports editions while keeping non-annual sports games", async () => {
        await query(
            "INSERT IGNORE INTO game_genre (id, name) VALUES (?, 'Sport')",
            [SPORT_GENRE_ID],
        );
        await query(
            "INSERT INTO game_genres_game_genre (gameId, gameGenreId) VALUES (?, ?)",
            [id, SPORT_GENRE_ID],
        );
        for (const title of [
            "NBA 2K15",
            "FIFA 17",
            "Madden NFL 16",
            "UFC 2009 Undisputed",
        ]) {
            await query("UPDATE game SET name = ? WHERE id = ?", [title, id]);
            expect(await pick()).toBeNull();
        }
        for (const title of ["Rocket League", "Tony Hawk's Pro Skater 2"]) {
            await query("UPDATE game SET name = ? WHERE id = ?", [title, id]);
            expect(await pick()).toEqual({ gameId: id, meta: {} });
        }
    });

    it("does not require a ranking row", async () => {
        expect(await pick()).toEqual({ gameId: id, meta: {} });
        await query("UPDATE game_cover SET url = NULL WHERE id = ?", [id]);
        expect(await pick()).toBeNull();
    });

    it("filters noise keywords before the 8-keyword gate and orders clues broad to specific", async () => {
        expect(await pick(DailyMode.ARTWORK)).toBeNull();
        expect(await pick(DailyMode.KEYWORDS)).toBeNull();
        expect(await pick(DailyMode.SPECS)).toBeNull();
        await query(
            "INSERT INTO game_artwork (id, gameId, url) VALUES (?, ?, 'fixture')",
            [id, id],
        );
        const noise = [
            "steam",
            "steam achievements",
            "digital distribution",
            "pax west 2017",
            "cross-save",
            "retail games with steam activation",
            "available on - pc gamepass",
            "xbox controller support for pc",
        ];
        for (let n = 0; n < noise.length; n++) {
            await query("INSERT INTO game_keyword (id, name) VALUES (?, ?)", [
                id + 100 + n,
                noise[n],
            ]);
            await query(
                "INSERT INTO game_keywords_game_keyword (gameId, gameKeywordId) VALUES (?, ?)",
                [id, id + 100 + n],
            );
        }
        // Eight noise keywords do not qualify the game.
        expect(await pick(DailyMode.KEYWORDS)).toBeNull();

        const valid = [
            "metroidvania",
            "hand-drawn",
            "parrying",
            "steampunk",
            "surrealism",
            "time travel",
            "soulslike",
            "armed bugs",
        ];
        // Give earlier valid keywords higher global frequency via dummy games.
        const dummyIds = Array.from(
            { length: valid.length },
            (_, n) => id + 200 + n,
        );
        await query("INSERT INTO game (id, name, slug, category) VALUES ?", [
            dummyIds.map((gid) => [gid, `dummy ${gid}`, `dummy-${gid}`, 0]),
        ]);
        for (let n = 0; n < valid.length; n++) {
            const kwId = id + n;
            await query("INSERT INTO game_keyword (id, name) VALUES (?, ?)", [
                kwId,
                valid[n],
            ]);
            await query(
                "INSERT INTO game_keywords_game_keyword (gameId, gameKeywordId) VALUES (?, ?)",
                [id, kwId],
            );
            // Attach kwId to (valid.length - 1 - n) extra games so freq strictly decreases with n.
            const extra = dummyIds.slice(0, valid.length - 1 - n);
            if (extra.length) {
                await query(
                    "INSERT INTO game_keywords_game_keyword (gameId, gameKeywordId) VALUES ?",
                    [extra.map((gid) => [gid, kwId])],
                );
            }
        }

        expect(await pick(DailyMode.ARTWORK)).toEqual({
            gameId: id,
            meta: { artworkId: id },
        });
        await query("UPDATE game_artwork SET url = NULL WHERE id = ?", [id]);
        expect(await pick(DailyMode.ARTWORK)).toBeNull();

        const result = await pick(DailyMode.KEYWORDS);
        expect(result?.gameId).toBe(id);
        // Only the 8 clean keywords, ordered strictly from broadest (id+0) to most specific (id+7).
        expect(result?.meta.keywordIds).toEqual(
            Array.from({ length: 8 }, (_, n) => id + n),
        );
        await query("UPDATE game_keyword SET name = NULL WHERE id = ?", [id]);
        expect(await pick(DailyMode.KEYWORDS)).toBeNull();
    });

    it("requires all specs attributes", async () => {
        await addSpecsAttributes();
        expect(await pick(DailyMode.SPECS)).toEqual({ gameId: id, meta: {} });
        await query("DELETE FROM game_genres_game_genre WHERE gameId = ?", [
            id,
        ]);
        expect(await pick(DailyMode.SPECS)).toBeNull();
        await query("INSERT INTO game_genres_game_genre VALUES (?, ?)", [
            id,
            id,
        ]);
        await query("DELETE FROM game_platform_games_game WHERE gameId = ?", [
            id,
        ]);
        expect(await pick(DailyMode.SPECS)).toBeNull();
        await query("INSERT INTO game_platform_games_game VALUES (?, ?)", [
            id,
            id,
        ]);
        await query(
            "UPDATE game_involved_company SET developer = 0 WHERE id = ?",
            [id],
        );
        expect(await pick(DailyMode.SPECS)).toBeNull();
    });

    it("excludes non-main and mature games", async () => {
        await query("UPDATE game SET category = 1 WHERE id = ?", [id]);
        expect(await pick()).toBeNull();
        await query("UPDATE game SET category = 0 WHERE id = ?", [id]);
        await query(
            "INSERT IGNORE INTO game_theme (id, name) VALUES (42, 'Mature')",
        );
        await query(
            "INSERT INTO game_themes_game_theme (gameId, gameThemeId) VALUES (?, 42)",
            [id],
        );
        expect(await pick()).toBeNull();
    });

    it.each([
        ["2098-01-01", DailyMode.COVER, true],
        ["2098-01-02", DailyMode.COVER, false],
        ["2099-01-02", DailyMode.COVER, false],
        ["2099-01-01", DailyMode.ARTWORK, false],
        ["2099-01-02", DailyMode.ARTWORK, true],
    ])("handles reservation %s in %s", async (reserved, mode, eligible) => {
        await query(
            "INSERT INTO daily_puzzle (mode, number, date, gameId, meta) VALUES (?, 987654321, ?, ?, '{}')",
            [mode, reserved, id],
        );
        expect(await pick()).toEqual(
            eligible ? { gameId: id, meta: {} } : null,
        );
    });

    it("prefers landscape opaque artworks over portrait or transparent ones", async () => {
        await query(
            "INSERT INTO game_artwork (id, gameId, url, width, height, alphaChannel) VALUES (?, ?, 'portrait', 600, 900, 0), (?, ?, 'transparent', 1920, 1080, 1), (?, ?, 'landscape', 1920, 1080, 0)",
            [id + 1, id, id + 2, id, id + 3, id],
        );
        for (let draw = 0; draw < 5; draw++) {
            expect(await pick(DailyMode.ARTWORK)).toEqual({
                gameId: id,
                meta: { artworkId: id + 3 },
            });
        }
        // Still falls back when only portrait/alpha artworks exist.
        await query("DELETE FROM game_artwork WHERE id = ?", [id + 3]);
        const fallback = await pick(DailyMode.ARTWORK);
        expect([id + 1, id + 2]).toContain(fallback?.meta.artworkId);
    });

    it("filters unsuitable high-count games before the cap", async () => {
        const values = Array.from({ length: 501 }, (_, n) => [
            id + n + 1,
            `cap ${n}`,
            `cap-${id + n + 1}`,
            0,
            90,
            100,
            "2015-01-01",
        ]);
        await query(
            "INSERT INTO game (id, name, slug, category, aggregatedRating, aggregatedRatingCount, firstReleaseDate) VALUES ?",
            [values],
        );
        expect(await pick()).toEqual({ gameId: id, meta: {} });
    });

    it("keeps the 500 most recognizable games out of the weekly challenge", async () => {
        const topIds = await addDeepPool();
        for (let draw = 0; draw < 10; draw++) {
            const picked = await pickWeekly();
            expect(picked).not.toBeNull();
            expect(picked && topIds.has(picked.gameId)).toBe(false);
        }
    });

    it("excludes a recent daily Specs answer from the weekly challenge", async () => {
        await addDeepPool();
        await addSpecsAttributes();
        await query(
            "INSERT INTO daily_puzzle (kind, mode, number, date, gameId, meta) VALUES ('daily', 'specs', 777001, ?, ?, '{}')",
            [addDays(date, -100), id],
        );
        expect(await pickWeekly(DailyMode.SPECS)).toBeNull();
        // Past the 365-day window it is eligible again, so the exclusion above was the reservation.
        await query("UPDATE daily_puzzle SET date = ? WHERE gameId = ?", [
            addDays(date, -400),
            id,
        ]);
        expect(await pickWeekly(DailyMode.SPECS)).toEqual({
            gameId: id,
            meta: {},
        });
    });

    it("excludes a queued weekly answer from daily Specs", async () => {
        await addSpecsAttributes();
        await query(
            "INSERT INTO daily_puzzle (kind, mode, number, date, gameId, meta) VALUES ('weekly', 'specs', 777002, ?, ?, '{}')",
            [addDays(date, 7), id],
        );
        expect(await pick(DailyMode.SPECS)).toBeNull();
        await query("DELETE FROM daily_puzzle WHERE number = 777002");
        expect(await pick(DailyMode.SPECS)).toEqual({ gameId: id, meta: {} });
    });

    const insertDailyAnswer = (
        mode: DailyMode,
        answerDate: string,
        number: number,
    ) =>
        query(
            "INSERT INTO daily_puzzle (kind, mode, number, date, gameId, meta) VALUES ('daily', ?, ?, ?, ?, '{}')",
            [mode, number, answerDate, id],
        );
    const insertWeeklyAnswer = (answerDate: string, number: number) =>
        query(
            "INSERT INTO daily_puzzle (kind, mode, number, date, gameId, meta) VALUES ('weekly', 'specs', ?, ?, ?, '{}')",
            [number, answerDate, id],
        );

    it("excludes today's and future daily answers in every mode from practice", async () => {
        const today = dailyToday();
        expect(await pickPractice()).toEqual({ gameId: id, meta: {} });
        let number = 778_000;
        for (const mode of Object.values(DailyMode))
            await insertDailyAnswer(mode, today, ++number);
        expect(await pickPractice()).toBeNull();
        await query("DELETE FROM daily_puzzle WHERE number >= 778000");
        await insertDailyAnswer(DailyMode.ARTWORK, addDays(today, 1), 778_100);
        expect(await pickPractice()).toBeNull();
    });

    it("excludes the current and next weekly answer from practice", async () => {
        const monday = mondayOf(dailyToday());
        await insertWeeklyAnswer(addDays(monday, 7), 778_200);
        expect(await pickPractice()).toBeNull();
        await query("DELETE FROM daily_puzzle WHERE number = 778200");
        await insertWeeklyAnswer(monday, 778_201);
        expect(await pickPractice()).toBeNull();
    });

    it("allows past daily answers in practice and keeps the mode filters", async () => {
        await addSpecsAttributes();
        await insertDailyAnswer(
            DailyMode.SPECS,
            addDays(dailyToday(), -100),
            778_300,
        );
        // Still inside the daily repeat window, but practice has none.
        expect(await pool.pick(DailyMode.SPECS, dailyToday())).toBeNull();
        expect(await pickPractice(DailyMode.SPECS)).toEqual({
            gameId: id,
            meta: {},
        });
        expect(await pickPractice(DailyMode.ARTWORK)).toBeNull();
        expect(await pickPractice(DailyMode.KEYWORDS)).toBeNull();
    });

    it("activates totalRatingCount gate and ranking only once 2020+ games are backfilled", async () => {
        // Give the fixture no external critics, only IGDB combined ratings.
        await query(
            "UPDATE game SET aggregatedRating = NULL, aggregatedRatingCount = NULL, totalRating = 85, totalRatingCount = ? WHERE id = ?",
            [DAILY_MIN_TOTAL_RATING_COUNT, id],
        );
        // Before backfill completes, totalRatingCount is ignored so partial sweeps cannot skew the pool.
        expect(await pick()).toBeNull();

        // Populate 300 recent 2020+ games without covers so backfill readiness flips on without competing in Cover mode.
        const recentRows = Array.from(
            { length: TOTAL_RATING_BACKFILL_MIN_RECENT_GAMES },
            (_, n) => [
                id + 5000 + n,
                `recent ${n}`,
                `recent-${id + 5000 + n}`,
                0,
                "2023-01-01",
                80,
                25,
            ],
        );
        await query(
            "INSERT INTO game (id, name, slug, category, firstReleaseDate, totalRating, totalRatingCount) VALUES ?",
            [recentRows],
        );

        // Once backfilled, games with >= 50 totalRatingCount and >= 70 totalRating qualify without critics.
        expect(await pick()).toEqual({ gameId: id, meta: {} });

        await query("UPDATE game SET totalRatingCount = ? WHERE id = ?", [
            DAILY_MIN_TOTAL_RATING_COUNT - 1,
            id,
        ]);
        expect(await pick()).toBeNull();

        await query(
            "UPDATE game SET totalRating = ?, totalRatingCount = ? WHERE id = ?",
            [DAILY_MIN_RATING - 1, DAILY_MIN_TOTAL_RATING_COUNT, id],
        );
        expect(await pick()).toBeNull();
    });
});
