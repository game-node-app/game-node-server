import { createMemoryDuelService } from "../../test/word-search-duel/duel-memory";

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
].map((name, index) => ({ gameId: index + 1, name, genre: "Indie" }));

describe("word search duel service", () => {
    const at = (time: number) => jest.spyOn(Date, "now").mockReturnValue(time);

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("takes a duel from invite to running match", async () => {
        const service = createMemoryDuelService(titles);
        const { id } = await service.create("host");

        expect((await service.find(id, "guest")).open).toBe(true);
        await service.join(id, "guest");
        await service.ready(id, "host");
        const running = await service.ready(id, "guest");

        expect(running.status).toBe("active");
        expect((await service.find(id, "host")).opponent?.userId).toBe("guest");
        await expect(service.join(id, "third")).rejects.toThrow("closed");
        await expect(service.find(id, "third")).resolves.toMatchObject({
            joined: false,
            rows: [],
        });
    });

    it("remembers ended matches, for both sides", async () => {
        const service = createMemoryDuelService(titles);
        await service.create("host");
        const { id } = await service.create("host");
        await service.join(id, "guest");
        await service.ready(id, "host");
        await service.ready(id, "guest");
        expect(await service.history("host")).toEqual([]);

        await service.leave(id, "guest");

        // The withdrawn invite never was a match.
        expect(await service.history("host")).toMatchObject([
            { id, opponentId: "guest", winnerId: "host", reason: "forfeit" },
        ]);
        expect(await service.history("guest")).toMatchObject([
            { id, opponentId: "host", winnerId: "host" },
        ]);
    });

    it("keeps a walkover that a refused move found out", async () => {
        const service = createMemoryDuelService(titles);
        const { id } = await service.create("host");
        await service.join(id, "guest");
        await service.ready(id, "host");
        await service.ready(id, "guest");
        const start = Date.now();
        // the host keeps polling; the guest is gone
        for (let second = 5; second <= 14; second += 2) {
            at(start + second * 1000);
            await service.find(id, "host");
        }
        at(start + 16_000);
        await expect(service.select(id, "host", [0, 1])).rejects.toThrow(
            "closed",
        );

        expect(service.matchOf(id)).toMatchObject({
            status: "finished",
            winnerId: "host",
            reason: "forfeit",
        });
    });

    it("keeps a player in one duel at a time", async () => {
        const service = createMemoryDuelService(titles);
        const first = await service.create("host");
        const second = await service.create("host");

        expect((await service.find(first.id, "host")).status).toBe("cancelled");
        await service.join(second.id, "guest");
        await service.ready(second.id, "host");
        await service.ready(second.id, "guest");
        await expect(service.create("host")).rejects.toThrow("in-another-duel");
    });

    it("covers the listed titles only", async () => {
        const covers = titles.map(({ gameId }) => ({
            url: `//images.igdb.com/t_thumb/${gameId}.jpg`,
            game: { id: gameId },
        }));
        const service = createMemoryDuelService(titles, covers);
        const { id } = await service.create("host");
        await service.join(id, "guest");
        await service.ready(id, "host");
        await service.ready(id, "guest");
        // past the countdown
        at(Date.now() + 3100);
        const { words } = await service.find(id, "host");

        expect(words.filter((word) => word.coverUrl)).toHaveLength(3);
        for (const word of words)
            expect(!!word.coverUrl).toBe(word.name !== "");
    });

    it("reads finished history from summary columns and still supports legacy rows", async () => {
        const service = createMemoryDuelService(titles);
        const { id } = await service.create("host");
        await service.join(id, "guest");
        await service.ready(id, "host");
        await service.ready(id, "guest");
        await service.leave(id, "guest");

        service.stats.historyMatchReads = 0;
        expect(await service.history("host")).toMatchObject([
            { id, opponentId: "guest", winnerId: "host", reason: "forfeit" },
        ]);
        expect(service.stats.historyMatchReads).toBe(0);

        // Simulate a pre-migration row whose summary columns are still null.
        const row = service.rowOf(id)!;
        row.finishedAt = null;
        row.hostScore = null;
        row.guestScore = null;
        row.reason = null;

        expect(await service.history("host")).toMatchObject([
            { id, opponentId: "guest", winnerId: "host", reason: "forfeit" },
        ]);
        expect(service.stats.historyMatchReads).toBe(1);
    });
});
