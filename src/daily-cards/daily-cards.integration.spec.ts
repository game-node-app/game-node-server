import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { addDays, dailyToday } from "../daily/daily.constants";
import { setCacheManager } from "../utils/cacheable";
import { roundOf } from "./daily-cards";
import { DailyCardsService } from "./daily-cards.service";
import { DailyCardPlay } from "./entity/daily-card-play.entity";
import { DailyCardVote } from "./entity/daily-card-vote.entity";

describe("DailyCardsService on MySQL", () => {
    const yesterday = addDays(dailyToday(), -1);
    const [first, second] = roundOf(yesterday).answers.map((card) => card.id);
    const users = Array.from({ length: 4 }, () => randomUUID());
    const [locked, player, other, voter] = users;
    const cache = new Map<string, unknown>();
    let dataSource: DataSource;
    let service: DailyCardsService;

    beforeAll(async () => {
        setCacheManager({
            get: async (key: string) => cache.get(key),
            set: async (key: string, value: unknown) => cache.set(key, value),
        } as any);
        dataSource = await createNotificationTestDataSource();
        await dataSource.query(
            "INSERT INTO profile (userId, username) VALUES ?",
            [users.map((id) => [id, `cards_${id.slice(0, 8)}`])],
        );
        await dataSource.query(
            "INSERT INTO daily_card_play (date, userId, cardId) VALUES ?",
            [
                [
                    [yesterday, locked, first],
                    [yesterday, player, first],
                    [yesterday, other, second],
                ],
            ],
        );
        service = new DailyCardsService(
            dataSource.getRepository(DailyCardPlay),
            dataSource.getRepository(DailyCardVote),
            { getLockedUserIds: async () => [locked] } as any,
        );
    }, 120000);

    afterAll(async () => {
        if (!dataSource?.isInitialized) return;
        await dataSource.query("DELETE FROM profile WHERE userId IN (?)", [
            users,
        ]);
        await dataSource.destroy();
    });

    it("reads a closed round once for every guest and never credits a locked player", async () => {
        const reads = jest.spyOn(
            dataSource.getRepository(DailyCardPlay),
            "find",
        );
        const { yesterday: round } = await service.findToday();
        await service.findToday();

        expect(reads).toHaveBeenCalledTimes(1);
        const result = round.results!.find((item) => item.card.id === first)!;
        expect(result.players).toBe(2);
        expect(result.userIds).toEqual([player]);
        reads.mockRestore();
    });

    it("keeps each voter's own duels out of the shared cache", async () => {
        expect((await service.findToday(voter)).yesterday.pair).toHaveLength(2);
        const voted = await service.vote(voter, first, second);
        expect(voted.yesterday.pair).toBeNull();
        expect(voted.yesterday.votesLeft).toBe(9);
        expect(voted.yesterday.results).not.toBeNull();
        // The player's own card is never in a duel, so nothing is left to judge.
        expect((await service.findToday(player)).yesterday.pair).toBeNull();
        await expect(service.vote(player, first, second)).rejects.toThrow(
            "These cards cannot be judged",
        );
    });
});
