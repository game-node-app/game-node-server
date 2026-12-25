import { countedPlaytimes } from "./counted-playtime";
import { UserPlaytimeSource } from "./playtime.constants";

const { DESKTOP, RETROACHIEVEMENTS, STEAM } = UserPlaytimeSource;
const row = (
    source: UserPlaytimeSource,
    totalPlaytimeSeconds: number,
    platformId = 19,
    gameId = 1,
    profileUserId = "user",
) => ({ profileUserId, gameId, platformId, source, totalPlaytimeSeconds });

describe("countedPlaytimes", () => {
    it.each([
        [1200, 1000, DESKTOP],
        [1000, 1200, RETROACHIEVEMENTS],
        [1000, 1000, RETROACHIEVEMENTS],
        [0, 0, RETROACHIEVEMENTS],
    ])("keeps the larger of %d and %d", (desktop, retro, source) => {
        const rows = [row(DESKTOP, desktop), row(RETROACHIEVEMENTS, retro)];
        for (const list of [rows, [...rows].reverse()])
            expect(countedPlaytimes(list).map((item) => item.source)).toEqual([
                source,
            ]);
    });

    it("keeps other sources, platforms, games and users", () => {
        const rows = [
            row(DESKTOP, 5),
            row(STEAM, 1),
            row(RETROACHIEVEMENTS, 9, 4),
            row(RETROACHIEVEMENTS, 9, 19, 2),
            row(RETROACHIEVEMENTS, 9, 19, 1, "other"),
        ];
        expect(countedPlaytimes(rows)).toEqual(rows);
    });
});
