import { DataSource } from "typeorm";
import { DailyMode } from "./daily.constants";
import { DailyPoolService, PRACTICE_POOL_TTL_MS } from "./daily-pool.service";

describe("DailyPoolService practice pool", () => {
    let reserved: number[];
    let query: jest.Mock;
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
        pool = new DailyPoolService({ query } as unknown as DataSource);
    });
    afterEach(() => jest.restoreAllMocks());

    it("ranks once per mode and TTL while reading reservations on every start", async () => {
        const now = jest.spyOn(Date, "now").mockReturnValue(1_000);
        reserved = [1];
        expect(await pool.pickPractice(DailyMode.COVER)).toEqual({
            gameId: 2,
            meta: {},
        });
        reserved = [2];
        expect(await pool.pickPractice(DailyMode.COVER)).toEqual({
            gameId: 1,
            meta: {},
        });
        reserved = [1, 2];
        expect(await pool.pickPractice(DailyMode.COVER)).toBeNull();
        expect(rankingCalls()).toBe(1);

        await pool.pickPractice(DailyMode.SPECS);
        expect(rankingCalls()).toBe(2);

        now.mockReturnValue(1_000 + PRACTICE_POOL_TTL_MS);
        await pool.pickPractice(DailyMode.COVER);
        expect(rankingCalls()).toBe(3);
    });

    it("retries a failed ranking on the next start", async () => {
        query.mockRejectedValueOnce(new Error("timeout"));
        await expect(pool.pickPractice(DailyMode.COVER)).rejects.toThrow(
            "timeout",
        );
        expect(await pool.pickPractice(DailyMode.COVER)).not.toBeNull();
    });
});
