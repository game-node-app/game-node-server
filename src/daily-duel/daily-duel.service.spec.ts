import { DailyDuelService } from "./daily-duel.service";
import { DailyDuel } from "./entity/daily-duel.entity";
import type { DailyDuelMatch, DailyDuelMode } from "./daily-duel-rules";
import { evaluateDaily } from "../daily/daily-evaluator";
import type { DailyGameData } from "../daily/daily-evaluator";
import { verifyDailyImageToken } from "../daily/daily-image-token";
import { DailyPoolService } from "../daily/daily-pool.service";
import { DailyService } from "../daily/daily.service";
import { DailyMode, DailyStatus } from "../daily/daily.constants";
import { createMemoryDataSource } from "../../test/duel/memory-data-source";

const game = (id: number): DailyGameData => ({
    id,
    name: `Game ${id}`,
    slug: `game-${id}`,
    year: 2000 + id,
    coverUrl: null,
    franchises: [],
    genres: [{ id, name: `Genre ${id}` }],
    platforms: [],
    themes: [],
    gameModes: [],
    perspectives: [],
    gameEngines: [],
    companies: [],
});

/** Answers are games 1 to 5; anything above is a wrong guess. */
const WRONG = 90;
const START = 1_000_000;

const createService = () => {
    // The real evaluator and play state, over games held in memory.
    const daily: DailyService = Object.assign(
        Object.create(DailyService.prototype),
        {
            imageSecret: "secret",
            evaluate: async (
                puzzle: { mode: DailyMode; gameId: number },
                guesses: (number | null)[],
                hintAt: number | null,
            ) =>
                evaluateDaily({
                    mode: puzzle.mode,
                    answer: game(puzzle.gameId),
                    guesses: guesses.map((id) =>
                        id === null ? null : game(id),
                    ),
                    hintAt,
                    keywords: [],
                }),
        },
    );
    const pool = {
        pickPracticeSet: async (_mode: DailyMode, count: number) =>
            Array.from({ length: count }, (_, i) => ({
                gameId: i + 1,
                meta: {},
            })),
    } as unknown as DailyPoolService;
    const { dataSource, matchOf, rowOf, stats } =
        createMemoryDataSource<DailyDuelMatch>(DailyDuel);
    const service = new DailyDuelService(dataSource, pool, daily);
    return Object.assign(service, { matchOf, rowOf, stats });
};

describe("daily duel service", () => {
    let now = START;

    beforeEach(() => {
        now = START;
        jest.spyOn(Date, "now").mockImplementation(() => now);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const start = async (mode: DailyMode) => {
        const service = createService();
        const { id } = await service.create("host", mode as DailyDuelMode);
        await service.join(id, "guest");
        await service.ready(id, "host");
        await service.ready(id, "guest");
        return { service, id };
    };

    /** A second later, past the countdown. */
    const later = (ms = 4_000) => {
        now += ms;
    };

    it("tells nothing about the games before the match starts", async () => {
        const { service, id } = await start(DailyMode.COVER);

        const view = await service.find(id, "host");
        expect(view).toMatchObject({ status: "active", total: 5, rounds: [] });
        await expect(
            service.guess(id, "host", { round: 0, gameId: 1 }),
        ).rejects.toThrow("not-started");
    });

    it("shows only the games reached, without the answer", async () => {
        const { service, id } = await start(DailyMode.COVER);
        later();

        const view = await service.find(id, "host");

        expect(view.rounds).toHaveLength(1);
        expect(view.rounds[0].answer).toBeUndefined();
        expect(
            verifyDailyImageToken(
                view.rounds[0].hints.imageTokens[0],
                "secret",
            ),
        ).toEqual({ p: `${id}.0`, s: "d", k: "cover", l: 0 });
    });

    it("moves on after a solved or lost game", async () => {
        const { service, id } = await start(DailyMode.COVER);
        later();

        for (let i = 0; i < 6; i++)
            await service.guess(id, "host", { round: 0, gameId: null });
        const view = await service.guess(id, "host", { round: 1, gameId: 2 });

        expect(view.rounds.map((round) => round.status)).toEqual([
            DailyStatus.LOST,
            DailyStatus.WON,
            DailyStatus.IN_PROGRESS,
        ]);
        expect((await service.find(id, "guest")).opponent?.results).toEqual([
            DailyStatus.LOST,
            DailyStatus.WON,
        ]);
        await expect(
            service.guess(id, "host", { round: 1, gameId: 2 }),
        ).rejects.toThrow("stale");
    });

    it("gives the match to whoever solved the most first", async () => {
        const { service, id } = await start(DailyMode.ARTWORK);
        later();

        // Three of five: the guest can still reach five.
        for (const round of [0, 1, 2])
            await service.guess(id, "host", { round, gameId: round + 1 });
        expect((await service.find(id, "host")).status).toBe("active");
        // Once the guest has lost two, three is the most they can reach, later.
        for (const round of [0, 1])
            for (let i = 0; i < 6; i++)
                await service.guess(id, "guest", { round, gameId: WRONG });

        const view = await service.find(id, "guest");
        expect(view).toMatchObject({
            status: "finished",
            winnerId: "host",
            reason: "solved",
        });
        expect(view.rounds.map((round) => round.answer?.name)).toEqual([
            "Game 1",
            "Game 2",
            "Game 3",
            "Game 4",
            "Game 5",
        ]);
        expect(await service.history("host")).toMatchObject([
            { id, mode: "artwork", solved: 3, opponentSolved: 0 },
        ]);
    });

    it("decides by the games solved when the time runs out", async () => {
        const { service, id } = await start(DailyMode.KEYWORDS);
        later();
        await service.guess(id, "guest", { round: 0, gameId: 1 });
        // Both keep reading, so neither forfeits.
        for (let i = 0; i < 40; i++) {
            later(10_000);
            await service.find(id, "host");
            await service.find(id, "guest");
        }

        expect(await service.find(id, "host")).toMatchObject({
            status: "finished",
            winnerId: "guest",
            reason: "time",
        });
    });

    it("draws when nobody solves anything", async () => {
        const { service, id } = await start(DailyMode.SPECS);
        later();

        for (const player of ["host", "guest"])
            for (const round of [0, 1, 2])
                for (let i = 0; i < 10; i++)
                    await service.guess(id, player, { round, gameId: WRONG });

        expect(await service.find(id, "host")).toMatchObject({
            status: "finished",
            winnerId: null,
        });
    });

    it("takes a specs hint only once it is earned", async () => {
        const { service, id } = await start(DailyMode.SPECS);
        later();

        await expect(
            service.guess(id, "host", { round: 0, hint: true }),
        ).rejects.toThrow("no-hint");
        for (let i = 0; i < 5; i++)
            await service.guess(id, "host", { round: 0, gameId: WRONG });
        const view = await service.guess(id, "host", { round: 0, hint: true });

        expect(view.rounds[0]).toMatchObject({ attempts: 6, hintAt: 5 });
        expect(view.rounds[0].hints.reveal?.column).toBe("releaseYear");
    });

    it("keeps one open duel per player", async () => {
        const { service } = await start(DailyMode.COVER);

        await expect(
            service.create("host", DailyMode.SPECS as DailyDuelMode),
        ).rejects.toThrow("in-another-duel");
    });

    it("polls lock-free and updates only presence columns until state changes", async () => {
        const { service, id } = await start(DailyMode.COVER);
        later();

        const txBefore = service.stats.transactions;
        const savesBefore = service.stats.saves;
        const seenBefore = service.stats.seenUpdates;

        // First poll after countdown: updates hostSeenAt without a transaction or full save.
        await service.find(id, "host");
        expect(service.stats.transactions).toBe(txBefore);
        expect(service.stats.saves).toBe(savesBefore);
        expect(service.stats.seenUpdates).toBe(seenBefore + 1);

        // Poll within HEARTBEAT_MS: neither transaction nor presence write.
        later(1_000);
        await service.find(id, "host");
        expect(service.stats.transactions).toBe(txBefore);
        expect(service.stats.saves).toBe(savesBefore);
        expect(service.stats.seenUpdates).toBe(seenBefore + 1);

        // Host keeps polling while guest makes a move: hydrated hostSeenAt prevents false forfeit.
        for (let i = 0; i < 6; i++) {
            later(3_000);
            await service.find(id, "host");
            await service.find(id, "guest");
        }
        const afterGuess = await service.guess(id, "guest", {
            round: 0,
            gameId: WRONG,
        });
        expect(afterGuess.status).toBe("active");

        // Guest stops polling for 14s: host's poll transitions the match atomically to forfeit.
        for (let i = 0; i < 5; i++) {
            later(3_000);
            await service.find(id, "host");
        }
        const forfeited = await service.find(id, "host");
        expect(forfeited).toMatchObject({
            status: "finished",
            winnerId: "host",
            reason: "forfeit",
        });

        // Reading a finished duel never locks or writes.
        const txAfter = service.stats.transactions;
        const seenAfter = service.stats.seenUpdates;
        later(5_000);
        await service.find(id, "host");
        expect(service.stats.transactions).toBe(txAfter);
        expect(service.stats.seenUpdates).toBe(seenAfter);
    });

    it("reads finished history from summary columns without loading match JSON", async () => {
        const { service, id } = await start(DailyMode.SPECS);
        later();
        await service.guess(id, "host", { round: 0, gameId: 1 });
        await service.leave(id, "guest");

        const row = service.rowOf(id);
        expect(row).toMatchObject({
            mode: DailyMode.SPECS,
            winnerId: "host",
            reason: "forfeit",
            hostScore: 1,
            guestScore: 0,
        });
        expect(row?.finishedAt).toBeInstanceOf(Date);

        service.stats.historyMatchReads = 0;
        const history = await service.history("host");
        expect(history).toMatchObject([
            {
                id,
                mode: DailyMode.SPECS,
                opponentId: "guest",
                winnerId: "host",
                reason: "forfeit",
                solved: 1,
                opponentSolved: 0,
            },
        ]);
        expect(service.stats.historyMatchReads).toBe(0);
    });

    it("still includes expired unread active duels in history", async () => {
        const { service, id } = await start(DailyMode.COVER);
        later();
        await service.guess(id, "host", { round: 0, gameId: 1 });
        // Advance past the 5-minute limit without polling.
        later(6 * 60_000);

        const history = await service.history("host");
        expect(history).toMatchObject([
            {
                id,
                mode: DailyMode.COVER,
                winnerId: "host",
                reason: "time",
                solved: 1,
                opponentSolved: 0,
            },
        ]);
    });
});
