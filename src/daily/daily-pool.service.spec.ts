import { Cache } from "@nestjs/cache-manager";
import { DataSource } from "typeorm";
import { DailyMode } from "./daily.constants";
import { DailyPoolService, PRACTICE_POOL_TTL_MS } from "./daily-pool.service";

const createMemoryCache = () => {
    const store = new Map<string, { value: unknown; expiresAt: number }>();
    const cache = {
        get: jest.fn(async (key: string) => {
            const entry = store.get(key);
            if (!entry) return undefined;
            if (entry.expiresAt <= Date.now()) {
                store.delete(key);
                return undefined;
            }
            return entry.value;
        }),
        set: jest.fn(async (key: string, value: unknown, ttl: number) => {
            store.set(key, { value, expiresAt: Date.now() + ttl });
        }),
    };
    return cache as unknown as Cache & {
        get: jest.Mock;
        set: jest.Mock;
    };
};

describe("DailyPoolService practice pool", () => {
    let reserved: number[];
    let query: jest.Mock;
    let cache: ReturnType<typeof createMemoryCache>;
    let pool: DailyPoolService;
    const rankingCalls = () =>
        query.mock.calls.filter(([sql]) => sql.includes("recognitionScore"))
            .length;

    beforeEach(() => {
        reserved = [];
        query = jest.fn(async (sql: string) => {
            if (sql.includes("AS ready")) return [{ ready: 0 }];
            if (sql.includes("recognitionScore"))
                return [{ id: "1" }, { id: "2" }];
            if (sql.includes("FROM daily_puzzle"))
                return reserved.map((gameId) => ({ gameId }));
            throw new Error(`Unexpected query: ${sql}`);
        });
        cache = createMemoryCache();
        pool = new DailyPoolService({ query } as unknown as DataSource, cache);
    });
    afterEach(() => jest.restoreAllMocks());

    it("shares one ranked pool per mode and TTL across replicas via Redis while reading reservations on every start", async () => {
        const now = jest.spyOn(Date, "now").mockReturnValue(1_000);
        const replica = new DailyPoolService(
            { query } as unknown as DataSource,
            cache,
        );
        reserved = [1];
        expect(await pool.pickPractice(DailyMode.COVER)).toEqual({
            gameId: 2,
            meta: {},
        });
        expect(cache.set).toHaveBeenCalledWith(
            "daily:practice-pool:v1:cover",
            [1, 2],
            PRACTICE_POOL_TTL_MS,
        );

        reserved = [2];
        expect(await replica.pickPractice(DailyMode.COVER)).toEqual({
            gameId: 1,
            meta: {},
        });
        reserved = [1, 2];
        expect(await replica.pickPractice(DailyMode.COVER)).toBeNull();
        expect(rankingCalls()).toBe(1);

        await pool.pickPractice(DailyMode.SPECS);
        expect(rankingCalls()).toBe(2);

        now.mockReturnValue(1_000 + PRACTICE_POOL_TTL_MS);
        await replica.pickPractice(DailyMode.COVER);
        expect(rankingCalls()).toBe(3);
    });

    it("deduplicates concurrent cache misses within a replica", async () => {
        const [first, second] = await Promise.all([
            pool.pickPractice(DailyMode.COVER),
            pool.pickPractice(DailyMode.COVER),
        ]);
        expect(first).not.toBeNull();
        expect(second).not.toBeNull();
        expect(rankingCalls()).toBe(1);
    });

    it("retries a failed ranking on the next start without poisoning cache", async () => {
        // Reject the ranking query itself: failing the sibling reservation query would
        // still let the concurrent pool load finish and cache a valid ranking.
        query.mockImplementation(async (sql: string) => {
            if (sql.includes("AS ready")) return [{ ready: 0 }];
            if (sql.includes("recognitionScore")) throw new Error("timeout");
            if (sql.includes("FROM daily_puzzle")) return [];
            throw new Error(`Unexpected query: ${sql}`);
        });
        await expect(pool.pickPractice(DailyMode.COVER)).rejects.toThrow(
            "timeout",
        );
        expect(cache.set).not.toHaveBeenCalled();
        query.mockImplementation(async (sql: string) => {
            if (sql.includes("AS ready")) return [{ ready: 0 }];
            if (sql.includes("recognitionScore"))
                return [{ id: "1" }, { id: "2" }];
            if (sql.includes("FROM daily_puzzle")) return [];
            throw new Error(`Unexpected query: ${sql}`);
        });
        expect(await pool.pickPractice(DailyMode.COVER)).not.toBeNull();
    });

    it("fails open when Redis read or write errors", async () => {
        cache.get.mockRejectedValueOnce(new Error("redis down"));
        cache.set.mockRejectedValueOnce(new Error("redis down"));
        expect(await pool.pickPractice(DailyMode.COVER)).not.toBeNull();
    });

    it("unions both rating-count index branches once totalRating backfill is ready", async () => {
        query.mockImplementation(async (sql: string) => {
            if (sql.includes("AS ready")) return [{ ready: 1 }];
            if (sql.includes("recognitionScore")) return [{ id: "1" }];
            if (sql.includes("FROM daily_puzzle")) return [];
            throw new Error(`Unexpected query: ${sql}`);
        });

        await pool.pickPractice(DailyMode.COVER);

        const [sql, params] = query.mock.calls.find(([q]) =>
            q.includes("recognitionScore"),
        )!;
        expect(sql).toContain("UNION");
        expect(sql).toContain("INNER JOIN game g ON g.id = candidate.id");
        expect(sql).not.toContain("WITH noise_keywords");
        expect(params).toEqual([1, "1995-01-01", 50, "1995-01-01", 70]);
    });

    it("keeps a single game scan before totalRating backfill is ready", async () => {
        await pool.pickPractice(DailyMode.COVER);

        const [sql, params] = query.mock.calls.find(([q]) =>
            q.includes("recognitionScore"),
        )!;
        expect(sql).not.toContain("UNION");
        expect(sql).toContain("FROM game g");
        expect(params).toEqual([1, 70, "1995-01-01"]);
    });

    it("materializes noise keywords once and short-circuits at DAILY_KEYWORDS_COUNT in keywords mode", async () => {
        query.mockImplementation(async (sql: string) => {
            if (sql.includes("AS ready")) return [{ ready: 1 }];
            if (sql.includes("recognitionScore")) return [{ id: "1" }];
            if (sql.includes("FROM game_keywords_game_keyword")) return [];
            throw new Error(`Unexpected query: ${sql}`);
        });

        await pool.pick(DailyMode.KEYWORDS, "2026-12-12");

        const [sql, params] = query.mock.calls.find(([q]) =>
            q.includes("recognitionScore"),
        )!;
        expect(sql).toMatch(/^\s*WITH noise_keywords AS \(/);
        expect(sql).toContain("/*+ NO_MERGE(nk) */");
        expect(sql).toContain("LIMIT 1 OFFSET 7");
        expect(params).toEqual([
            1,
            "1995-01-01",
            50,
            "1995-01-01",
            70,
            DailyMode.KEYWORDS,
            "2026-12-12",
            "2026-12-12",
        ]);
    });
});
