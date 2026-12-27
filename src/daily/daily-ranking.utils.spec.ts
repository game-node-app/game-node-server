import { addDays, DailyMode, DailyStatus } from "./daily.constants";
import { buildRankingTotals, computeStreaks } from "./daily-ranking.utils";

const TODAY = "2026-03-04";
const day = (days: number) => addDays(TODAY, days);

describe("computeStreaks", () => {
    it("counts a streak that ends today", () => {
        const streaks = computeStreaks(
            [day(-2), day(-1), TODAY].map((date) => ({
                mode: DailyMode.COVER,
                date,
            })),
            TODAY,
        );
        expect(streaks.current).toBe(3);
    });

    it("keeps the streak alive when the player has not played today", () => {
        const wins = Array.from({ length: 5 }, (_, index) => ({
            mode: DailyMode.COVER,
            date: day(index - 5),
        }));
        expect(computeStreaks(wins, TODAY).current).toBe(5);
    });

    it("breaks when the last win was two days ago", () => {
        const streaks = computeStreaks(
            [day(-4), day(-3), day(-2)].map((date) => ({
                mode: DailyMode.COVER,
                date,
            })),
            TODAY,
        );
        expect(streaks.current).toBe(0);
    });

    it("counts any mode for the current streak and the best run per mode", () => {
        const streaks = computeStreaks(
            [
                { mode: DailyMode.COVER, date: day(-6) },
                { mode: DailyMode.COVER, date: day(-5) },
                { mode: DailyMode.COVER, date: day(-4) },
                { mode: DailyMode.SPECS, date: day(-1) },
                { mode: DailyMode.SPECS, date: TODAY },
                { mode: DailyMode.SPECS, date: day(-1) },
            ],
            TODAY,
        );
        expect(streaks.current).toBe(2);
        expect(streaks.best).toEqual({
            cover: 3,
            artwork: 0,
            keywords: 0,
            specs: 2,
            "word-search": 0,
        });
    });
});

describe("completion bonus", () => {
    const classic = Object.values(DailyMode).filter(
        (mode) => mode !== DailyMode.WORD_SEARCH,
    );
    const points = (modes: DailyMode[], firstWordSearch: string | null) =>
        buildRankingTotals(
            modes.map((mode) => ({
                mode,
                date: TODAY,
                points: 10,
                status: DailyStatus.WON,
                attempts: 1,
                finishedAt: new Date(`${TODAY}T12:00:00Z`),
            })),
            TODAY,
            firstWordSearch,
        ).find((row) => row.period === "today" && row.mode === "overall")!
            .points;

    it("needs the word search only after the day of its first puzzle", () => {
        const bonus = points(classic, null) - 40;
        expect(bonus).toBeGreaterThan(0);
        expect(points(classic, TODAY) - 40).toBe(bonus);
        expect(points(classic, day(-1)) - 40).toBe(0);
        expect(points(Object.values(DailyMode), day(-1)) - 50).toBe(bonus);
    });
});
