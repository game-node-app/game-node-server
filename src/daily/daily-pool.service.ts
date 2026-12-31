import { Inject, Injectable, Optional } from "@nestjs/common";
import { CACHE_MANAGER, Cache } from "@nestjs/cache-manager";
import { DataSource } from "typeorm";
import { DailyMode, dailyToday, mondayOf } from "./daily.constants";
import type { DailyPuzzleMeta } from "./entity/daily-puzzle.entity";
import { EGameCategory } from "../game/game-repository/game-repository.constants";
import {
    MATURE_THEME_ID,
    MINIMUM_CRITIC_REVIEWS,
} from "../game/game-filter/game-filter.constants";
import {
    DAILY_KEYWORDS_COUNT,
    selectDailyKeywords,
    usableKeywordSqlPredicate,
} from "./daily-keywords";
import { buildWordSearchBoards } from "./daily-word-search";

const USABLE_KEYWORD_SQL = usableKeywordSqlPredicate("k");

/** Minimum IGDB rating (0-100) for a game to enter the Daily pool. */
export const DAILY_MIN_RATING = 70;
/** Earliest release date eligible for automatic Daily puzzles. */
export const DAILY_MIN_RELEASE_DATE = "1995-01-01";
/** Minimum IGDB combined rating count when a game has no external critic reviews (post-backfill). */
export const DAILY_MIN_TOTAL_RATING_COUNT = 50;
/** Guard against partial ascending-ID sweeps: switch to totalRating once 2020+ games are populated. */
export const TOTAL_RATING_BACKFILL_MIN_RECENT_GAMES = 300;
const TOTAL_RATING_BACKFILL_MIN_DATE = "2020-01-01";
const TOTAL_RATING_BACKFILL_MIN_COUNT = 20;
/** IGDB "Sport" genre id, paired with year-in-title to exclude annual sports editions. */
export const SPORT_GENRE_ID = 14;
const ANNUAL_SPORTS_TITLE_REGEXP =
    "(2[kK][0-9]{2}|\\\\b(19[89][0-9]|20[0-2][0-9]|9[0-9]|[0-2][0-9])\\\\b)";

const MODE_FILTERS: Record<DailyMode, string> = {
    [DailyMode.COVER]:
        "EXISTS (SELECT 1 FROM game_cover c WHERE c.gameId = g.id AND c.url IS NOT NULL)",
    [DailyMode.ARTWORK]:
        "EXISTS (SELECT 1 FROM game_artwork a WHERE a.gameId = g.id AND a.url IS NOT NULL)",
    [DailyMode.KEYWORDS]: `EXISTS (
        SELECT 1 FROM game_keywords_game_keyword gk
        WHERE gk.gameId = g.id
            AND NOT EXISTS (SELECT /*+ NO_MERGE(nk) */ 1 FROM noise_keywords nk WHERE nk.id = gk.gameKeywordId)
        LIMIT 1 OFFSET ${DAILY_KEYWORDS_COUNT - 1}
    )`,
    [DailyMode.SPECS]: `EXISTS (SELECT 1 FROM game_genres_game_genre x WHERE x.gameId = g.id)
        AND EXISTS (SELECT 1 FROM game_platform_games_game x WHERE x.gameId = g.id)
        AND EXISTS (SELECT 1 FROM game_involved_companies_game_involved_company x
            JOIN game_involved_company ic ON ic.id = x.gameInvolvedCompanyId
            WHERE x.gameId = g.id AND (ic.developer = 1 OR ic.publisher = 1))`,
    [DailyMode.WORD_SEARCH]:
        "CHAR_LENGTH(g.name) BETWEEN 4 AND 24 AND g.name NOT REGEXP '[0-9]'",
};

const SHARED_SCORE_SQL = `LEAST((SELECT COUNT(*) FROM collection_entry ce WHERE ce.gameId = g.id), 15) * 4
    + LEAST(COALESCE(ttb.submitCount, 0), 30) * 1.5
    + LEAST((SELECT COUNT(*) FROM game_external_game eg WHERE eg.gameId = g.id), 40) * 0.5`;

/** Positions within the candidate list ordered by composite recognition score descending. */
export interface DailyPoolWindow {
    offset: number;
    size: number;
}

export const DAILY_POOL_WINDOW: DailyPoolWindow = { offset: 0, size: 500 };
/** Weekly challenges draw from positions 501-2,500, leaving the most recognizable games to the daily. */
export const WEEKLY_POOL_WINDOW: DailyPoolWindow = { offset: 500, size: 2000 };
/** How long one practice ranking is shared in Redis before it is rebuilt. */
export const PRACTICE_POOL_TTL_MS = 10 * 60 * 1000;
const PRACTICE_POOL_CACHE_PREFIX = "daily:practice-pool:v1";
/** Ranked games fetched past the pool so dropping reserved answers still leaves a full pool. */
const PRACTICE_POOL_MARGIN = 100;

@Injectable()
export class DailyPoolService {
    /** Deduplicates concurrent cache misses within one replica; the ranked pool itself lives in Redis. */
    private readonly inflightPracticePools = new Map<
        DailyMode,
        Promise<number[]>
    >();

    constructor(
        private readonly dataSource: DataSource,
        @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
    ) {}

    /** Picks a random eligible game for `mode` on `date`, or `null` when none is left. */
    async pick(
        mode: DailyMode,
        date: string,
        window: DailyPoolWindow = DAILY_POOL_WINDOW,
    ): Promise<{ gameId: number; meta: DailyPuzzleMeta } | null> {
        if (mode === DailyMode.WORD_SEARCH)
            return this.pickWordSearch(date, window);
        // The repeat filter has no kind: daily and weekly Specs answers share one history,
        // and no game appears in two daily modes on the same day.
        const ids = await this.rankedIds(
            mode,
            window,
            `AND g.id NOT IN (SELECT p.gameId FROM daily_puzzle p
                WHERE (p.mode = ? AND p.date > DATE_SUB(?, INTERVAL 365 DAY))
                    OR (p.kind = 'daily' AND p.date = ?))`,
            [mode, date, date],
        );
        return this.drawFrom(mode, ids);
    }

    /**
     * Titles for a word search that is not the daily one: the practice pool,
     * which skips reserved answers. A daily word search reserves only its first
     * word, so its other words can show up here.
     */
    async wordSearchCandidates(): Promise<
        { gameId: number; name: string; genre: string | null }[]
    > {
        const ids = await this.recognizableGames(DailyMode.WORD_SEARCH);
        if (!ids.length) return [];
        const rows: {
            gameId: number | string;
            name: string;
            genre: string | null;
        }[] = await this.dataSource.query(
            `SELECT g.id AS gameId, g.name AS name, genre.name AS genre
            FROM game g
            LEFT JOIN game_genres_game_genre x ON x.gameId = g.id
            LEFT JOIN game_genre genre ON genre.id = x.gameGenreId
            WHERE g.id IN (?)`,
            [ids],
        );
        return rows.map((row) => ({ ...row, gameId: Number(row.gameId) }));
    }

    /** Builds the day's word search boards, excluding the day's other Daily answers. */
    private async pickWordSearch(
        date: string,
        window: DailyPoolWindow,
    ): Promise<{ gameId: number; meta: DailyPuzzleMeta } | null> {
        const ids = await this.rankedIds(
            DailyMode.WORD_SEARCH,
            window,
            `AND g.id NOT IN (SELECT p.gameId FROM daily_puzzle p
                WHERE (p.mode = ? AND p.date > DATE_SUB(?, INTERVAL 365 DAY))
                    OR (p.kind = 'daily' AND p.date = ?))`,
            [DailyMode.WORD_SEARCH, date, date],
        );
        if (!ids.length) return null;

        const [rows, recentBoards] = await Promise.all([
            this.dataSource.query(
                `SELECT g.id AS gameId, g.name AS name, genre.name AS genre
                FROM game g
                LEFT JOIN game_genres_game_genre x ON x.gameId = g.id
                LEFT JOIN game_genre genre ON genre.id = x.gameGenreId
                WHERE g.id IN (?)`,
                [ids],
            ) as Promise<
                {
                    gameId: number | string;
                    name: string;
                    genre: string | null;
                }[]
            >,
            this.dataSource.query(
                `SELECT p.meta AS meta FROM daily_puzzle p
                WHERE p.kind = 'daily' AND p.mode = ?
                    AND p.date BETWEEN DATE_SUB(?, INTERVAL 14 DAY) AND DATE_ADD(?, INTERVAL 14 DAY)`,
                [DailyMode.WORD_SEARCH, date, date],
            ) as Promise<{ meta: DailyPuzzleMeta | string | null }[]>,
        ]);
        const recentWordIds = new Set<number>();
        for (const row of recentBoards) {
            const meta =
                typeof row.meta === "string"
                    ? (JSON.parse(row.meta) as DailyPuzzleMeta)
                    : row.meta;
            for (const board of Object.values(meta?.wordSearch ?? {}))
                for (const word of board.words)
                    recentWordIds.add(Number(word.gameId));
        }

        const candidates = rows.map((row) => ({
            gameId: Number(row.gameId),
            name: row.name,
            genre: row.genre,
        }));
        const freshCandidates = candidates.filter(
            (candidate) => !recentWordIds.has(candidate.gameId),
        );
        const boards =
            buildWordSearchBoards(freshCandidates, date) ??
            buildWordSearchBoards(candidates, date);
        if (!boards) return null;
        const rankedIds = new Set(
            Object.values(boards).flatMap((board) =>
                board.words.map((word) => word.gameId),
            ),
        );
        const guestSeed = `${date}:guest`;
        const guestBoards =
            buildWordSearchBoards(
                candidates.filter(({ gameId }) => !rankedIds.has(gameId)),
                guestSeed,
            ) ?? buildWordSearchBoards(candidates, guestSeed);
        if (!guestBoards) return null;
        return {
            gameId: boards.medium.words[0].gameId,
            meta: { wordSearch: boards, wordSearchGuest: guestBoards },
        };
    }

    /**
     * Practice: the daily pool without the repeat window, minus every game reserved for a
     * daily puzzle dated today or later, or for the current or a future weekly challenge.
     */
    async pickPractice(
        mode: DailyMode,
    ): Promise<{ gameId: number; meta: DailyPuzzleMeta } | null> {
        return this.drawFrom(mode, await this.recognizableGames(mode));
    }

    /** `count` distinct practice answers, or `null` when the pool is too small. */
    async pickPracticeSet(
        mode: DailyMode,
        count: number,
    ): Promise<{ gameId: number; meta: DailyPuzzleMeta }[] | null> {
        const ids = await this.recognizableGames(mode);
        if (ids.length < count) return null;
        const picked = Array.from(
            { length: count },
            () => ids.splice(Math.floor(Math.random() * ids.length), 1)[0],
        );
        return Promise.all(
            picked.map(async (gameId) => ({
                gameId,
                meta: await this.meta(mode, gameId),
            })),
        );
    }

    /** The practice pool: recognizable games that aren't reserved as an answer. */
    async recognizableGames(mode: DailyMode): Promise<number[]> {
        const today = dailyToday();
        // Reservations are read on every start so a newly queued answer never leaks from the shared ranking.
        const [ranked, reservedRows] = await Promise.all([
            this.practicePool(mode),
            this.dataSource.query(
                `SELECT p.gameId FROM daily_puzzle p
                WHERE (p.kind = 'daily' AND p.date >= ?) OR (p.kind = 'weekly' AND p.date >= ?)`,
                [today, mondayOf(today)],
            ) as Promise<{ gameId: number | string }[]>,
        ]);
        const reserved = new Set(reservedRows.map((row) => Number(row.gameId)));
        return ranked
            .filter((gameId) => !reserved.has(gameId))
            .slice(0, DAILY_POOL_WINDOW.size);
    }

    private async practicePool(mode: DailyMode): Promise<number[]> {
        const cacheKey = `${PRACTICE_POOL_CACHE_PREFIX}:${mode}`;
        const cached = await this.cache
            ?.get<number[]>(cacheKey)
            .catch(() => undefined);
        if (Array.isArray(cached)) return cached;

        const inflight = this.inflightPracticePools.get(mode);
        if (inflight) return inflight;

        const load = (async () => {
            try {
                const ranked = await this.rankedIds(
                    mode,
                    {
                        offset: 0,
                        size: DAILY_POOL_WINDOW.size + PRACTICE_POOL_MARGIN,
                    },
                    "",
                    [],
                );
                await this.cache
                    ?.set(cacheKey, ranked, PRACTICE_POOL_TTL_MS)
                    .catch(() => undefined);
                return ranked;
            } finally {
                this.inflightPracticePools.delete(mode);
            }
        })();
        this.inflightPracticePools.set(mode, load);
        return load;
    }

    /** True once the ascending-ID IGDB sweep has populated `totalRatingCount` on 2020+ games. */
    private async hasTotalRatingBackfill(): Promise<boolean> {
        const [row] = await this.dataSource.query(
            `SELECT COUNT(*) >= ? AS ready FROM (
                SELECT 1 FROM game
                WHERE firstReleaseDate >= ?
                    AND category = ${EGameCategory.Main}
                    AND totalRatingCount >= ?
                LIMIT ?
            ) recent`,
            [
                TOTAL_RATING_BACKFILL_MIN_RECENT_GAMES,
                TOTAL_RATING_BACKFILL_MIN_DATE,
                TOTAL_RATING_BACKFILL_MIN_COUNT,
                TOTAL_RATING_BACKFILL_MIN_RECENT_GAMES,
            ],
        );
        return Boolean(Number(row?.ready));
    }

    private async drawFrom(
        mode: DailyMode,
        ids: number[],
    ): Promise<{ gameId: number; meta: DailyPuzzleMeta } | null> {
        if (!ids.length) return null;
        const gameId = ids[Math.floor(Math.random() * ids.length)];
        return { gameId, meta: await this.meta(mode, gameId) };
    }

    /** Eligible game ids for `mode`, most recognizable first, within `window`. */
    private async rankedIds(
        mode: DailyMode,
        window: DailyPoolWindow,
        reservation: string,
        params: unknown[],
    ): Promise<number[]> {
        const useTotalRating = await this.hasTotalRatingBackfill();
        const effectiveRating = useTotalRating
            ? "COALESCE(g.totalRating, g.aggregatedRating)"
            : "g.aggregatedRating";
        const ratingBonus = `IF(${effectiveRating} >= 85, 18, IF(${effectiveRating} >= 80, 12, IF(${effectiveRating} >= 75, 6, 0)))`;

        const scoreSql = useTotalRating
            ? `LN(1 + COALESCE(g.totalRatingCount, g.aggregatedRatingCount, 0)) * 18 + ${SHARED_SCORE_SQL} + ${ratingBonus}`
            : `PERCENT_RANK() OVER (PARTITION BY YEAR(g.firstReleaseDate) ORDER BY g.aggregatedRatingCount)
                    * 35 * LEAST(g.aggregatedRatingCount, 5) / 5
                + LN(1 + g.aggregatedRatingCount) * 6
                + ${SHARED_SCORE_SQL}
                + ${ratingBonus}`;
        // Union the two selective rating-count covering indexes instead of scanning `game`
        // (OR across two columns otherwise forces a full scan of the catalog).
        const fromSql = useTotalRating
            ? `FROM (
                    SELECT id FROM game
                    WHERE category = ${EGameCategory.Main}
                        AND aggregatedRatingCount >= ?
                        AND firstReleaseDate >= ?
                        AND firstReleaseDate <= NOW()
                    UNION
                    SELECT id FROM game
                    WHERE category = ${EGameCategory.Main}
                        AND totalRatingCount >= ?
                        AND firstReleaseDate >= ?
                        AND firstReleaseDate <= NOW()
                ) candidate
                INNER JOIN game g ON g.id = candidate.id`
            : "FROM game g";
        const baseFilterSql = useTotalRating
            ? `${effectiveRating} >= ?`
            : `g.category = ${EGameCategory.Main}
                    AND g.aggregatedRatingCount >= ?
                    AND g.aggregatedRating >= ?
                    AND g.firstReleaseDate >= ?
                    AND g.firstReleaseDate <= NOW()`;
        const baseParams = useTotalRating
            ? [
                  MINIMUM_CRITIC_REVIEWS,
                  DAILY_MIN_RELEASE_DATE,
                  DAILY_MIN_TOTAL_RATING_COUNT,
                  DAILY_MIN_RELEASE_DATE,
                  DAILY_MIN_RATING,
              ]
            : [
                  MINIMUM_CRITIC_REVIEWS,
                  DAILY_MIN_RATING,
                  DAILY_MIN_RELEASE_DATE,
              ];
        const tieBreakSql = useTotalRating
            ? "COALESCE(g.totalRatingCount, g.aggregatedRatingCount, 0)"
            : "g.aggregatedRatingCount";
        // Materialize noise keyword IDs once per query instead of re-running the regexes per join row.
        const cteSql =
            mode === DailyMode.KEYWORDS
                ? `WITH noise_keywords AS (
                    SELECT id FROM game_keyword k WHERE NOT (${USABLE_KEYWORD_SQL})
                )\n                `
                : "";

        const rows: { id: number | string }[] = await this.dataSource.query(
            `${cteSql}SELECT g.id,
                    (${scoreSql}) AS recognitionScore,
                    ${tieBreakSql} AS recognitionCount
                ${fromSql}
                LEFT JOIN game_time_to_beat ttb ON ttb.gameId = g.id
                WHERE ${baseFilterSql}
                    AND ${MODE_FILTERS[mode]}
                    AND NOT EXISTS (SELECT 1 FROM game_themes_game_theme m WHERE m.gameId = g.id AND m.gameThemeId = ${MATURE_THEME_ID})
                    AND NOT (
                        EXISTS (SELECT 1 FROM game_genres_game_genre sg WHERE sg.gameId = g.id AND sg.gameGenreId = ${SPORT_GENRE_ID})
                        AND g.name REGEXP '${ANNUAL_SPORTS_TITLE_REGEXP}'
                    )
                    ${reservation}
                ORDER BY recognitionScore DESC, recognitionCount DESC, g.id DESC
                LIMIT ${window.offset}, ${window.size}`,
            [...baseParams, ...params],
        );
        return rows.map((row) => Number(row.id));
    }

    private async meta(
        mode: DailyMode,
        gameId: number,
    ): Promise<DailyPuzzleMeta> {
        if (mode === DailyMode.ARTWORK) {
            // Prefer landscape opaque artworks so 16:9 framing doesn't crop vertical art or stickers.
            const [artwork] = await this.dataSource.query(
                `SELECT id FROM game_artwork
                WHERE gameId = ? AND url IS NOT NULL
                ORDER BY (width > height AND COALESCE(alphaChannel, 0) = 0) DESC, RAND()
                LIMIT 1`,
                [gameId],
            );
            return { artworkId: Number(artwork.id) };
        }
        if (mode === DailyMode.KEYWORDS) {
            const rows: { id: number; name: string; freq: number }[] =
                await this.dataSource.query(
                    `SELECT k.id, k.name,
                        (SELECT COUNT(*) FROM game_keywords_game_keyword gk2 WHERE gk2.gameKeywordId = k.id) AS freq
                    FROM game_keywords_game_keyword gk
                    JOIN game_keyword k ON k.id = gk.gameKeywordId
                    WHERE gk.gameId = ? AND ${USABLE_KEYWORD_SQL}`,
                    [gameId],
                );
            return {
                keywordIds: selectDailyKeywords(
                    rows.map((row) => ({
                        id: Number(row.id),
                        name: row.name,
                        freq: Number(row.freq),
                    })),
                ),
            };
        }
        return {};
    }
}
