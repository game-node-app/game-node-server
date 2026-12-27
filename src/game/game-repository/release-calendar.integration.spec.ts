import { randomInt } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../../test/notifications/notification-test-harness";
import { AddGameReleaseDatePrecision1800900000000 } from "../../migrations/1800900000000-AddGameReleaseDatePrecision";
import { MATURE_THEME_ID } from "../game-filter/game-filter.constants";
import { GameRepositoryCollectionType } from "./dto/game-repository-collection.dto";
import { Game } from "./entities/game.entity";
import { GamePlatform } from "./entities/game-platform.entity";
import { EGameCategory } from "./game-repository.constants";
import { GameRepositoryService } from "./game-repository.service";

describe("release calendar (MySQL)", () => {
    let dataSource: DataSource;
    let service: GameRepositoryService;
    const base = 2_000_000_000 - randomInt(1_000_000);
    let next = base;

    const insert = async (
        count: number,
        date: string,
        precision: string,
        category = EGameCategory.Main,
    ) => {
        const ids = Array.from({ length: count }, () => next++);
        await dataSource.query(
            "INSERT INTO game (id, name, slug, category, firstReleaseDate, firstReleaseDatePrecision, updatedAt) VALUES ?",
            [
                ids.map((id) => [
                    id,
                    `Game ${id}`,
                    `calendar-${id}`,
                    category,
                    date,
                    precision,
                    "2020-01-01",
                ]),
            ],
        );
        return ids;
    };

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        service = new GameRepositoryService(
            dataSource,
            dataSource.getRepository(GamePlatform),
            {} as never,
            dataSource.getRepository(Game),
            { get: async () => null, set: async () => undefined } as never,
        );
    });
    afterAll(async () => {
        if (!dataSource?.isInitialized) return;
        await dataSource.query(
            "DELETE FROM game_themes_game_theme WHERE gameId >= ? AND gameId < ?",
            [base, next],
        );
        await dataSource.query("DELETE FROM game WHERE id >= ? AND id < ?", [
            base,
            next,
        ]);
        await dataSource.destroy();
    });

    it("counts exact days in full, whatever the size of the placeholder day before them", async () => {
        await insert(1200, "2096-12-31", "year");
        const [exact] = await insert(1, "2096-12-31", "day");
        const busy = await insert(25, "2097-01-01", "day");
        const late = await insert(1, "2097-01-02 23:30:00", "day");
        await insert(1, "2097-01-02", "day", EGameCategory.Mod);
        const [mature] = await insert(1, "2097-01-02", "day");
        await dataSource.query(
            "INSERT IGNORE INTO game_theme (id, name, slug) VALUES (?, 'Mature', 'mature')",
            [MATURE_THEME_ID],
        );
        await dataSource.query(
            "INSERT INTO game_themes_game_theme (gameId, gameThemeId) VALUES (?, ?)",
            [mature, MATURE_THEME_ID],
        );
        await insert(1, "2097-01-03", "day");

        const { days } = await service.findReleaseCalendar({
            from: "2096-12-31",
            to: "2097-01-02",
        });
        expect(
            days.map(({ date, count, games }) => [
                date,
                count,
                games.map((game) => Number(game.id)),
            ]),
        ).toEqual([
            ["2096-12-31", 1, [exact]],
            ["2097-01-01", 25, busy.slice(0, 5)],
            ["2097-01-02", 1, late],
        ]);
        expect(days[0].games[0]).toHaveProperty("platforms", []);

        // Paging one day continues the calendar's order and agrees with its count.
        const [page, total] = await service.findGamesByCollectionType({
            collectionType: GameRepositoryCollectionType.UPCOMING,
            from: "2097-01-01",
            to: "2097-01-01T23:59:59.999Z",
            offset: 20,
            limit: 20,
        });
        expect(total).toBe(25);
        expect(page.map((game) => Number(game.id))).toEqual(busy.slice(20));
    });

    it.each([
        ["2097-01-02", "2097-01-01"],
        ["2097-01-01", "2097-03-04"],
    ])("rejects the range %s to %s", async (from, to) => {
        await expect(
            service.findReleaseCalendar({ from, to }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("backfills existing rows without touching updatedAt", async () => {
        const [year] = await insert(1, "2098-12-31", "day");
        const [quarter] = await insert(1, "2098-06-30", "day");
        const [month] = await insert(1, "2098-06-01", "day");
        const [past] = await insert(1, "2015-06-01", "day");
        const [day] = await insert(1, "2098-06-29", "day");
        const migration = new AddGameReleaseDatePrecision1800900000000();
        const runner = dataSource.createQueryRunner();
        try {
            await migration.down(runner);
            await migration.up(runner);
        } finally {
            await runner.release();
        }
        const rows = await dataSource.query(
            "SELECT firstReleaseDatePrecision AS value, YEAR(updatedAt) AS updated FROM game WHERE id IN (?) ORDER BY id",
            [[year, quarter, month, past, day]],
        );
        expect(rows).toEqual([
            { value: "year", updated: 2020 },
            { value: "quarter", updated: 2020 },
            { value: "month", updated: 2020 },
            { value: "day", updated: 2020 },
            { value: "day", updated: 2020 },
        ]);
    });
});
