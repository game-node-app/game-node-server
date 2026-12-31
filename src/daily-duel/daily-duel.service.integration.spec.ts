import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { DailyMode } from "../daily/daily.constants";
import { evaluateDaily } from "../daily/daily-evaluator";
import type { DailyGameData } from "../daily/daily-evaluator";
import type { DailyPoolService } from "../daily/daily-pool.service";
import { DailyService } from "../daily/daily.service";
import { DailyDuelService } from "./daily-duel.service";
import { DailyDuel } from "./entity/daily-duel.entity";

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

describe("Daily duels on MySQL", () => {
    let dataSource: DataSource;
    let service: DailyDuelService;
    const users: string[] = [];

    const createUsers = (count: number) =>
        Promise.all(
            Array.from({ length: count }, async () => {
                const id = randomUUID();
                await dataSource.query(
                    "INSERT INTO profile (userId, username) VALUES (?, ?)",
                    [id, `dduel_${id.slice(0, 8)}`],
                );
                users.push(id);
                return id;
            }),
        );

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        const daily: DailyService = Object.assign(
            Object.create(DailyService.prototype),
            {
                imageSecret: "integration-secret",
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
        service = new DailyDuelService(dataSource, pool, daily);
    });

    afterAll(async () => {
        if (users.length)
            await dataSource.query("DELETE FROM profile WHERE userId IN (?)", [
                users,
            ]);
        await dataSource?.destroy();
    });

    it("persists heartbeats in scalar columns without rewriting match JSON and stores history summary", async () => {
        const [host, guest] = await createUsers(2);
        const created = await service.create(host, DailyMode.SPECS);
        await service.join(created.id, guest);
        await service.ready(created.id, host);
        await service.ready(created.id, guest);

        // Move startsAt and hostSeenAt back so the next find() triggers a heartbeat.
        const past = Date.now() - 5_000;
        await dataSource.query(
            "UPDATE daily_duel SET hostSeenAt = ?, guestSeenAt = ?, `match` = JSON_SET(`match`, '$.startsAt', ?, '$.players[0].lastSeenAt', ?, '$.players[1].lastSeenAt', ?) WHERE id = ?",
            [past, past, past, past, past, created.id],
        );

        await service.find(created.id, host);
        const afterPoll = await dataSource
            .getRepository(DailyDuel)
            .findOneByOrFail({ id: created.id });

        // Scalar hostSeenAt moved forward while match JSON kept the previous timestamp.
        expect(afterPoll.hostSeenAt!).toBeGreaterThan(past);
        expect(afterPoll.match.players[0].lastSeenAt).toBe(past);

        // Finish match and check summary columns + UNION ALL history query for both sides.
        await service.guess(created.id, host, { round: 0, gameId: 1 });
        await service.leave(created.id, guest);

        const finished = await dataSource
            .getRepository(DailyDuel)
            .findOneByOrFail({ id: created.id });
        expect(finished).toMatchObject({
            status: "finished",
            mode: DailyMode.SPECS,
            winnerId: host,
            reason: "forfeit",
            hostScore: 1,
            guestScore: 0,
        });
        expect(finished.finishedAt).toBeInstanceOf(Date);

        expect(await service.history(host)).toMatchObject([
            {
                id: created.id,
                mode: DailyMode.SPECS,
                opponentId: guest,
                winnerId: host,
                reason: "forfeit",
                solved: 1,
                opponentSolved: 0,
            },
        ]);
        expect(await service.history(guest)).toMatchObject([
            {
                id: created.id,
                mode: DailyMode.SPECS,
                opponentId: host,
                winnerId: host,
                reason: "forfeit",
                solved: 0,
                opponentSolved: 1,
            },
        ]);
    });
});
