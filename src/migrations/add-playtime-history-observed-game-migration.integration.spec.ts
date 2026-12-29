import "reflect-metadata";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { createConnection, Connection } from "mysql2/promise";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { AddPlaytimeHistoryObservedGame1802100000000 } from "./1802100000000-AddPlaytimeHistoryObservedGame";

const DATABASE = "playtime_history_observed_game_migration_test";
// Test container credentials from test/igdb/docker-compose.yml.
const ADMIN = { user: "root", password: "igdb-test-root" };
const TIMESTAMP = 1802100000000;
const USER_ID = "migration-playtime-user";

const migration = () => new AddPlaytimeHistoryObservedGame1802100000000();

describe("add playtime history observed game migration", () => {
    let source: DataSource;
    let admin: Connection;
    const earlierMigrations = readdirSync(__dirname).filter(
        (name) =>
            /^\d+-.*\.ts$/.test(name) && Number(name.split("-")[0]) < TIMESTAMP,
    );

    const up = async () => {
        const runner = source.createQueryRunner();
        try {
            await migration().up(runner);
        } finally {
            await runner.release();
        }
    };

    const down = async () => {
        const runner = source.createQueryRunner();
        try {
            await migration().down(runner);
        } finally {
            await runner.release();
        }
    };

    const column = async () =>
        source.query(
            `SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable,
                    DATA_TYPE AS dataType, COLUMN_DEFAULT AS defaultValue
             FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE()
               AND TABLE_NAME = 'user_playtime_history'
               AND COLUMN_NAME = 'observedGameId'`,
        );

    beforeAll(async () => {
        const mysql = testEnvironment(process.env).mysql;
        admin = await createConnection({
            host: mysql.host,
            port: mysql.port,
            ...ADMIN,
        });
        await admin.query(`DROP DATABASE IF EXISTS \`${DATABASE}\``);
        await admin.query(
            `CREATE DATABASE \`${DATABASE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
        );
        source = await new DataSource({
            type: "mysql",
            host: mysql.host,
            port: mysql.port,
            username: ADMIN.user,
            password: ADMIN.password,
            database: DATABASE,
            timezone: "Z",
            synchronize: false,
            migrations: earlierMigrations.map((name) =>
                resolve(__dirname, name),
            ),
        }).initialize();
        await source.runMigrations();
    }, 120000);

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
        if (admin) {
            await admin.query(`DROP DATABASE IF EXISTS \`${DATABASE}\``);
            await admin.end();
        }
    });

    it("adds the nullable column without index or foreign key and removes it on down", async () => {
        await source.query(
            "INSERT INTO profile (userId, username) VALUES (?, ?)",
            [USER_ID, "migration-playtime"],
        );
        await source.query(
            "INSERT INTO game (id, name, slug) VALUES (980001, 'Observed Game', 'observed-game')",
        );
        await source.query(
            "INSERT INTO game_platform (id, name) VALUES (980001, 'PC')",
        );
        await source.query(
            `INSERT INTO user_playtime_history
                (source, profileUserId, gameId, totalPlaytimeSeconds, recentPlaytimeSeconds,
                 totalPlayCount, platformId, checksum, createdAt, updatedAt)
             VALUES ('desktop', ?, 980001, 60, 0, 0, 980001, NULL,
                 '2026-01-01 00:00:00', '2026-01-01 00:00:00')`,
            [USER_ID],
        );
        expect(await column()).toHaveLength(0);

        await up();

        expect(await column()).toEqual([
            {
                name: "observedGameId",
                nullable: "YES",
                dataType: "bigint",
                defaultValue: null,
            },
        ]);
        expect(
            await source.query(
                "SELECT observedGameId FROM user_playtime_history WHERE profileUserId = ?",
                [USER_ID],
            ),
        ).toEqual([{ observedGameId: null }]);
        expect(
            await source.query(
                `SELECT INDEX_NAME FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE()
                   AND TABLE_NAME = 'user_playtime_history'
                   AND COLUMN_NAME = 'observedGameId'`,
            ),
        ).toHaveLength(0);
        expect(
            await source.query(
                `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
                 WHERE TABLE_SCHEMA = DATABASE()
                   AND TABLE_NAME = 'user_playtime_history'
                   AND COLUMN_NAME = 'observedGameId'
                   AND REFERENCED_TABLE_NAME IS NOT NULL`,
            ),
        ).toHaveLength(0);

        await down();

        expect(await column()).toHaveLength(0);
        expect(
            await source.query(
                "SELECT COUNT(*) AS total FROM user_playtime_history WHERE profileUserId = ?",
                [USER_ID],
            ),
        ).toEqual([{ total: "1" }]);
    });
});
