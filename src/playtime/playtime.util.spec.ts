import { toCumulativePlaytime } from "./playtime.util";

test("cumulative playtime keeps the earliest first and the latest last date", () => {
    const row = (first: string, last: string) =>
        ({
            totalPlaytimeSeconds: 60,
            recentPlaytimeSeconds: 0,
            totalPlayCount: 0,
            firstPlayedDate: new Date(first),
            lastPlayedDate: new Date(last),
        }) as any;
    const early = row("2024-01-01", "2024-02-01");
    const late = row("2026-01-01", "2026-02-01");

    for (const rows of [
        [early, late],
        [late, early],
    ]) {
        expect(toCumulativePlaytime("user", 1, rows)).toMatchObject({
            totalPlaytimeSeconds: 120,
            firstPlayedDate: early.firstPlayedDate,
            lastPlayedDate: late.lastPlayedDate,
        });
    }
});
