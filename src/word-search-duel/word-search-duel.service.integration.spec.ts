import { randomUUID } from "node:crypto";
import { DataSource, In } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import type { DailyPoolService } from "../daily/daily-pool.service";
import { WordSearchDuel } from "./entity/word-search-duel.entity";
import { WordSearchDuelService } from "./word-search-duel.service";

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

describe("Word search duels on MySQL", () => {
    let dataSource: DataSource;
    let service: WordSearchDuelService;
    const users: string[] = [];

    const createUsers = (count: number) =>
        Promise.all(
            Array.from({ length: count }, async () => {
                const id = randomUUID();
                await dataSource.query(
                    "INSERT INTO profile (userId, username) VALUES (?, ?)",
                    [id, `duel_${id.slice(0, 8)}`],
                );
                users.push(id);
                return id;
            }),
        );

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        service = new WordSearchDuelService(dataSource, {
            wordSearchCandidates: async () => titles,
        } as unknown as DailyPoolService);
    });

    afterAll(async () => {
        // duels go with their players
        if (users.length)
            await dataSource.query("DELETE FROM profile WHERE userId IN (?)", [
                users,
            ]);
        await dataSource?.destroy();
    });

    it("opens many invites at once without deadlocking", async () => {
        const hosts = await createUsers(10);
        for (let round = 0; round < 10; round++)
            await Promise.all(hosts.map((host) => service.create(host)));

        await expect(
            dataSource.getRepository(WordSearchDuel).countBy({
                hostId: In(hosts),
                status: "waiting",
            }),
        ).resolves.toBe(hosts.length);
    });

    it("lets two hosts join each other's invite at once", async () => {
        for (let round = 0; round < 20; round++) {
            const [first, second] = await createUsers(2);
            const mine = await service.create(first);
            const theirs = await service.create(second);

            const results = await Promise.allSettled([
                service.join(theirs.id, first),
                service.join(mine.id, second),
            ]);

            // Whoever goes second finds that invite withdrawn.
            expect(
                results.filter((result) => result.status === "fulfilled"),
            ).toHaveLength(1);
            for (const result of results)
                if (result.status === "rejected")
                    expect(result.reason.message).toBe("closed");
        }
    });

    it("drops stale invites and keeps recent matches", async () => {
        const [host, guest, lonely] = await createUsers(3);
        const stale = await service.create(lonely);
        const match = await service.create(host);
        await service.join(match.id, guest);
        await service.ready(match.id, host);
        await service.ready(match.id, guest);
        await service.leave(match.id, guest);

        await service.removeOld(Date.now() + 2 * 24 * 60 * 60 * 1000);

        const repository = dataSource.getRepository(WordSearchDuel);
        await expect(repository.existsBy({ id: stale.id })).resolves.toBe(
            false,
        );
        await expect(repository.existsBy({ id: match.id })).resolves.toBe(true);
    });
});
