import { DailyService } from "./daily.service";
import { DailyMode, dailyToday } from "./daily.constants";
import { buildWordSearchBoards } from "./daily-word-search";

const titles = [
    "Hades",
    "Celeste",
    "Bastion",
    "Portal",
    "Control",
    "Inside",
    "Journey",
    "Braid",
    "Limbo",
    "Tunic",
    "Sifu",
    "Gris",
    "Stray",
    "Cuphead",
    "Fez",
    "Spiritfarer",
].map((name, index) => ({ gameId: index + 1, name, genre: "Indie" }));

function fixture() {
    const boards = buildWordSearchBoards(titles, dailyToday())!;
    const puzzle = {
        id: 1,
        number: 1,
        date: dailyToday(),
        kind: "daily",
        mode: DailyMode.WORD_SEARCH,
        gameId: 1,
        meta: { wordSearch: boards, wordSearchGuest: boards },
    };
    let row: any = null;
    const results = {
        findOneBy: jest.fn(async () => structuredClone(row)),
        upsert: jest.fn(async (next: any) => {
            row = structuredClone(next);
        }),
    };
    const manager = { query: jest.fn(), getRepository: () => results };
    const service = new DailyService(
        { findOneBy: async () => puzzle } as any,
        results as any,
        {
            transaction: async (work: any) => work(manager),
            getRepository: () => ({ find: async () => [] }),
            query: async () => [{ players: 0, averageAttempts: 0 }],
        } as any,
        {} as any,
        { getOrThrow: () => "secret" } as any,
        { recompute: jest.fn(), summaryAfterPlay: jest.fn() } as any,
    );
    jest.spyOn(service as any, "loadContext").mockResolvedValue({
        games: new Map(),
        keywords: new Map(),
    });
    const win = async (difficulty: "easy" | "medium") => {
        await service.playWordSearch("user", 1, { start: true, difficulty });
        return service.playWordSearch("user", 1, {
            difficulty,
            paths: boards[difficulty].words.map((word) => word.cells),
        });
    };
    return { service, win, row: () => row };
}

describe("daily word search on every difficulty", () => {
    it("adds up the points while the day stays one game", async () => {
        const { service, win, row } = fixture();

        await win("easy");
        const easyPoints = row().points;
        const medium = await win("medium");

        expect(medium.status).toBe("won");
        expect(medium.levels.map((level) => level.difficulty)).toEqual([
            "easy",
            "medium",
        ]);
        expect(row().points).toBeGreaterThan(easyPoints);
        expect(row()).toMatchObject({ difficulty: "easy", status: "won" });
        const hard = await service.playWordSearch("user", 1, {
            difficulty: "hard",
        });
        expect(hard.startedAt).toBeNull();
    });

    it("keeps a finished difficulty closed", async () => {
        const { service, win, row } = fixture();
        await win("easy");
        const { points } = row();

        await service.playWordSearch("user", 1, {
            start: true,
            difficulty: "easy",
        });

        expect(row().points).toBe(points);
    });
});
