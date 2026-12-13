import "reflect-metadata";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { createConnection, Connection } from "mysql2/promise";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { AddUserOnboarding1800100000000 } from "./1800100000000-AddUserOnboarding";

const DATABASE = "onboarding_migration_test";
// Test container credentials from test/igdb/docker-compose.yml.
const ADMIN = { user: "root", password: "igdb-test-root" };
const TIMESTAMP = 1800100000000;
const MILESTONE_ID = "first-shelf";

const onboardingMigration = () => new AddUserOnboarding1800100000000();

/**
 * The migration's CREATE TABLE commits implicitly, so only an explicit transaction keeps the
 * definition and its tier together. Without it a failed tier insert leaves a definition behind,
 * and the rerun's INSERT IGNORE reports 0 rows and never creates the tier.
 */
describe("add user onboarding migration", () => {
    let source: DataSource;
    let admin: Connection;
    const earlierMigrations = readdirSync(__dirname).filter(
        (name) =>
            /^\d+-.*\.ts$/.test(name) && Number(name.split("-")[0]) < TIMESTAMP,
    );

    const up = async () => {
        const runner = source.createQueryRunner();
        try {
            await onboardingMigration().up(runner);
        } finally {
            await runner.release();
        }
    };

    const definitions = async () =>
        (await source.query(
            "SELECT id, name, status, metric FROM achievement_definition WHERE id = ?",
            [MILESTONE_ID],
        )) as any[];

    const tiers = async () =>
        (await source.query(
            "SELECT definitionId, level, threshold, expReward FROM achievement_tier WHERE definitionId = ?",
            [MILESTONE_ID],
        )) as any[];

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

    it("leaves neither row behind when the tier insert fails", async () => {
        await source.query(
            `CREATE TRIGGER block_tier_insert BEFORE INSERT ON achievement_tier
             FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'blocked by test'`,
        );
        try {
            await expect(up()).rejects.toThrow(/blocked by test/);
        } finally {
            await source.query("DROP TRIGGER block_tier_insert");
        }

        expect(await definitions()).toEqual([]);
        expect(await tiers()).toEqual([]);
    });

    it("creates the definition and its tier on the rerun, and only once", async () => {
        await up();

        expect(await definitions()).toEqual([
            {
                id: MILESTONE_ID,
                name: "First Shelf",
                status: "published",
                metric: "manual",
            },
        ]);
        expect(await tiers()).toEqual([
            {
                definitionId: MILESTONE_ID,
                level: 1,
                threshold: 1,
                expReward: 150,
            },
        ]);
        expect(
            await source.query("SHOW TABLES LIKE 'user_onboarding'"),
        ).toHaveLength(1);

        await up();
        expect(await definitions()).toHaveLength(1);
        expect(await tiers()).toHaveLength(1);
    });

    it("leaves an editor-owned definition untouched and adds no tier", async () => {
        await source.query("DELETE FROM achievement_definition WHERE id = ?", [
            MILESTONE_ID,
        ]);
        // An editor already published a definition under this id, without the tier.
        await source.query(
            "INSERT INTO achievement_definition (id, name, description, category, metric, criteria, icon, isHidden, status, publishedAt) VALUES (?, 'Editor Shelf', 'Written by an editor.', 0, 'manual', '{}', '{}', 0, 'published', NOW())",
            [MILESTONE_ID],
        );

        await up();

        expect((await definitions()).map((row) => [row.name, row.id])).toEqual([
            ["Editor Shelf", MILESTONE_ID],
        ]);
        expect(await tiers()).toEqual([]);
    });
});
