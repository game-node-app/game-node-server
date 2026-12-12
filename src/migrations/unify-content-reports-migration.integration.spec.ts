import "reflect-metadata";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { createConnection, Connection } from "mysql2/promise";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { UnifyContentReports1799000000000 } from "./1799000000000-UnifyContentReports";

const DATABASE = "report_migration_test";
// Test container credentials from test/igdb/docker-compose.yml.
const ADMIN = { user: "root", password: "igdb-test-root" };
const TIMESTAMP = 1799000000000;

const reportsMigration = () => new UnifyContentReports1799000000000();

const CREATE_CAPTURE_REPORT = `CREATE TABLE \`capture_report\` (
    \`id\` varchar(36) NOT NULL,
    \`captureId\` varchar(36) NOT NULL,
    \`reporterUserId\` varchar(36) NOT NULL,
    \`category\` varchar(32) NOT NULL,
    \`reason\` varchar(500) DEFAULT NULL,
    \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (\`id\`),
    CONSTRAINT \`FK_capture_report_capture\` FOREIGN KEY (\`captureId\`) REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE,
    CONSTRAINT \`FK_capture_report_profile\` FOREIGN KEY (\`reporterUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`;

/**
 * The migration runs on a database built by every earlier migration, seeded with what production
 * is expected to hold: open, dismissed and sanctioned reports, a report whose content was
 * deleted, and capture reports that were never visible to staff.
 */
describe("unify content reports migration", () => {
    let source: DataSource;
    let admin: Connection;
    // Nothing to build on top of this one.
    const earlierMigrations = readdirSync(__dirname).filter(
        (name) =>
            /^\d+-.*\.ts$/.test(name) && Number(name.split("-")[0]) < TIMESTAMP,
    );

    const up = async () => {
        const runner = source.createQueryRunner();
        try {
            await reportsMigration().up(runner);
        } finally {
            await runner.release();
        }
    };

    const down = async () => {
        const runner = source.createQueryRunner();
        try {
            await reportsMigration().down(runner);
        } finally {
            await runner.release();
        }
    };

    const reports = async () =>
        (await source.query(
            `SELECT id, sourceType, category, targetId, targetProfileUserId, profileUserId,
                 isClosed, contentAction, userAction, reason,
                 DATE_FORMAT(createdAt, '%Y-%m-%d %H:%i:%s.%f') AS createdAt,
                 DATE_FORMAT(updatedAt, '%Y-%m-%d %H:%i:%s.%f') AS updatedAt,
                 CAST(targetSnapshot AS CHAR) AS snapshot
             FROM report ORDER BY id`,
        )) as any[];

    const hasColumn = async (table: string, column: string) =>
        (
            await source.query(
                `SELECT 1 FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
                [table, column],
            )
        ).length > 0;

    const hasIndex = async (table: string, index: string) =>
        (
            await source.query(
                `SELECT 1 FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
                [table, index],
            )
        ).length > 0;

    const deleteRule = async (table: string, constraint: string) => {
        const [row] = (await source.query(
            `SELECT DELETE_RULE AS rule FROM information_schema.REFERENTIAL_CONSTRAINTS
             WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?`,
            [table, constraint],
        )) as Array<{ rule: string }>;
        return row?.rule;
    };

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

        await source.query(
            "INSERT INTO `profile` (`userId`, `username`) VALUES ('user-a', 'user-a'), ('user-b', 'user-b'), ('mod-user', 'mod-user')",
        );
        await source.query(
            "INSERT INTO `game` (`id`, `name`, `slug`) VALUES (990101, 'Report Game', 'report-game')",
        );
        await source.query(
            `INSERT INTO \`post\` (\`id\`, \`content\`, \`profileUserId\`, \`gameId\`) VALUES
                 ('post-1', 'First post', 'user-b', 990101),
                 ('post-2', 'Second post', 'user-b', 990101),
                 ('gone-post', 'Deleted before the upgrade', 'user-b', 990101)`,
        );
        await source.query(
            `INSERT INTO \`capture\` (\`id\`, \`profileUserId\`, \`gameId\`, \`storageKey\`, \`caption\`,
                 \`originalFormat\`, \`mimeType\`, \`sizeBytes\`, \`width\`, \`height\`, \`moments\`, \`palette\`)
             VALUES
                 ('capture-1', 'user-b', 990101, 'captures/one.webp', 'A reported caption',
                     'WebP', 'image/webp', 1234, 1920, 1080, JSON_ARRAY(), JSON_ARRAY()),
                 ('capture-2', 'user-b', NULL, NULL, NULL,
                     'PNG', 'image/png', 99, 10, 10, JSON_ARRAY(), JSON_ARRAY())`,
        );
        await source.query(
            `INSERT INTO \`capture_report\` (\`id\`, \`captureId\`, \`reporterUserId\`, \`category\`, \`reason\`, \`createdAt\`)
             VALUES
                 ('cr-1', 'capture-1', 'user-a', 'sensitive', 'shocking', '2026-12-08 10:00:00.000000'),
                 ('cr-2', 'capture-2', 'mod-user', 'spam', NULL, '2026-12-08 11:30:00.000000')`,
        );
        await source.query(
            `INSERT INTO \`report\`
                 (\`id\`, \`sourceType\`, \`category\`, \`reason\`, \`targetProfileUserId\`, \`profileUserId\`,
                  \`targetPostId\`, \`isClosed\`, \`closeHandleAction\`, \`createdAt\`, \`updatedAt\`)
             VALUES
                 (1, 'post', 'spam', 'open report', 'user-b', 'user-a', 'post-1', 0, NULL,
                     '2026-12-01 00:00:00.000000', '2026-12-02 03:04:05.123456'),
                 (2, 'profile', 'personal', 'dismissed', 'user-b', 'user-a', NULL, 1, 'discard',
                     '2026-12-01 00:00:01.000000', '2026-12-02 03:04:05.123456'),
                 (3, 'post', 'nudity', 'sanctioned', 'user-b', 'user-a', 'post-2', 1, 'alert',
                     '2026-12-01 00:00:02.000000', '2026-12-02 03:04:05.123456'),
                 (4, 'post', 'spam', 'content gone', 'user-b', 'user-a', 'gone-post', 0, NULL,
                     '2026-12-01 00:00:03.000000', '2026-12-02 03:04:05.123456')`,
        );
        // `targetPostId` becomes NULL through the foreign key, as it did for deleted content.
        await source.query("DELETE FROM `post` WHERE `id` = 'gone-post'");
    }, 120000);

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
        if (admin) {
            await admin.query(`DROP DATABASE IF EXISTS \`${DATABASE}\``);
            await admin.end();
        }
    });

    it("loses and duplicates nothing when emptying capture_report fails", async () => {
        // MySQL has already committed the migration's transaction at the first DDL statement, so
        // only an explicit transaction makes the copy and the emptying all-or-nothing.
        await source.query(
            `CREATE TRIGGER block_capture_report_delete BEFORE DELETE ON capture_report
             FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'blocked by test'`,
        );
        try {
            await expect(up()).rejects.toThrow(/blocked by test/);
        } finally {
            await source.query("DROP TRIGGER block_capture_report_delete");
        }

        const [remaining] = await source.query(
            "SELECT COUNT(*) AS total FROM capture_report",
        );
        expect(Number(remaining.total)).toBe(2);
        expect(
            (await reports()).filter((row) => row.sourceType === "capture"),
        ).toHaveLength(0);
    });

    it("backfills targetId and decisions, keeping the original dates", async () => {
        await up();

        const rows = (await reports()).filter(
            (row) => row.sourceType !== "capture",
        );
        expect(
            rows.map((row) => ({
                id: row.id,
                targetId: row.targetId,
                contentAction: row.contentAction,
                userAction: row.userAction,
                createdAt: row.createdAt,
                updatedAt: row.updatedAt,
            })),
        ).toEqual([
            {
                id: 1,
                targetId: "post-1",
                contentAction: null,
                userAction: null,
                createdAt: "2026-12-01 00:00:00.000000",
                updatedAt: "2026-12-02 03:04:05.123456",
            },
            {
                id: 2,
                targetId: "user-b",
                contentAction: "keep",
                userAction: "none",
                createdAt: "2026-12-01 00:00:01.000000",
                updatedAt: "2026-12-02 03:04:05.123456",
            },
            {
                id: 3,
                targetId: "post-2",
                // The old table did not record what happened to the content.
                contentAction: null,
                userAction: "alert",
                createdAt: "2026-12-01 00:00:02.000000",
                updatedAt: "2026-12-02 03:04:05.123456",
            },
            {
                id: 4,
                targetId: "lost-4",
                contentAction: null,
                userAction: null,
                createdAt: "2026-12-01 00:00:03.000000",
                updatedAt: "2026-12-02 03:04:05.123456",
            },
        ]);
    });

    it("copies capture reports with a snapshot and their original date", async () => {
        const rows = (await reports()).filter(
            (row) => row.sourceType === "capture",
        );

        expect(
            rows.map((row) => ({
                targetId: row.targetId,
                category: row.category,
                reason: row.reason,
                reporter: row.profileUserId,
                author: row.targetProfileUserId,
                isClosed: row.isClosed,
                createdAt: row.createdAt,
                updatedAt: row.updatedAt,
                snapshot: JSON.parse(row.snapshot),
            })),
        ).toEqual([
            {
                targetId: "capture-1",
                category: "sensitive",
                reason: "shocking",
                reporter: "user-a",
                author: "user-b",
                isClosed: 0,
                createdAt: "2026-12-08 10:00:00.000000",
                updatedAt: "2026-12-08 10:00:00.000000",
                snapshot: {
                    text: "A reported caption",
                    images: ["captures/one.webp"],
                    gameId: 990101,
                },
            },
            {
                targetId: "capture-2",
                category: "spam",
                reason: null,
                reporter: "mod-user",
                author: "user-b",
                isClosed: 0,
                createdAt: "2026-12-08 11:30:00.000000",
                updatedAt: "2026-12-08 11:30:00.000000",
                snapshot: { text: null, images: [], gameId: null },
            },
        ]);

        expect(
            await source.query("SHOW TABLES LIKE 'capture_report'"),
        ).toHaveLength(0);
    });

    it("leaves the schema the entity expects", async () => {
        expect(await hasColumn("report", "targetId")).toBe(true);
        expect(await hasColumn("report", "targetSnapshot")).toBe(true);
        expect(await hasColumn("report", "contentAction")).toBe(true);
        expect(await hasColumn("report", "userAction")).toBe(true);
        for (const column of [
            "targetReviewId",
            "targetReviewCommentId",
            "targetActivityCommentId",
            "targetPostId",
            "targetPostCommentId",
            "closeHandleAction",
        ]) {
            expect(`${column}:${await hasColumn("report", column)}`).toBe(
                `${column}:false`,
            );
        }

        expect(
            await source.query(
                `SELECT IS_NULLABLE AS nullable FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'report' AND COLUMN_NAME = 'targetId'`,
            ),
        ).toEqual([{ nullable: "NO" }]);
        expect(
            await source.query(
                `SELECT COLUMN_NAME AS name FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'report'
                     AND INDEX_NAME = 'IDX_report_source_target'
                 ORDER BY SEQ_IN_INDEX`,
            ),
        ).toEqual([{ name: "sourceType" }, { name: "targetId" }]);
        expect(await hasIndex("report", "IDX_3a7070162985d5f495871230b4")).toBe(
            false,
        );
        expect(await deleteRule("report", "FK_report_close_profile")).toBe(
            "SET NULL",
        );
        expect(
            await deleteRule("report", "FK_fdcc5b014fbc88337fb9fb71e58"),
        ).toBe("CASCADE");
    });

    it("is safe to rerun", async () => {
        const before = await reports();
        await up();
        expect(await reports()).toEqual(before);
    });

    it("rolls back to the old columns and capture_report", async () => {
        // Filed after the upgrade: the old code does not know the first type.
        await source.query(
            `INSERT INTO \`report\` (\`sourceType\`, \`category\`, \`targetId\`, \`targetSnapshot\`,
                 \`reason\`, \`targetProfileUserId\`, \`profileUserId\`, \`isClosed\`)
             VALUES ('capture_comment', 'spam', 'comment-1', NULL, 'comment', 'user-b', 'user-a', 0),
                 ('capture', 'spam', 'deleted-capture', NULL, 'gone', 'user-b', 'user-a', 0)`,
        );

        await down();

        expect(
            await source.query("SHOW TABLES LIKE 'capture_report'"),
        ).toHaveLength(1);
        expect(
            (
                await source.query(
                    `SELECT captureId, reporterUserId, category, reason,
                         DATE_FORMAT(createdAt, '%Y-%m-%d %H:%i:%s.%f') AS createdAt
                     FROM capture_report ORDER BY captureId`,
                )
            ).map((row: any) => ({ ...row })),
        ).toEqual([
            {
                captureId: "capture-1",
                reporterUserId: "user-a",
                category: "sensitive",
                reason: "shocking",
                createdAt: "2026-12-08 10:00:00.000000",
            },
            {
                captureId: "capture-2",
                reporterUserId: "mod-user",
                category: "spam",
                reason: null,
                createdAt: "2026-12-08 11:30:00.000000",
            },
        ]);

        // The capture comment and the report whose capture is gone are lost, as designed.
        expect(
            await source.query(
                `SELECT id, sourceType, targetPostId, closeHandleAction,
                     DATE_FORMAT(updatedAt, '%Y-%m-%d %H:%i:%s.%f') AS updatedAt
                 FROM report ORDER BY id`,
            ),
        ).toEqual([
            {
                id: 1,
                sourceType: "post",
                targetPostId: "post-1",
                closeHandleAction: null,
                updatedAt: "2026-12-02 03:04:05.123456",
            },
            {
                id: 2,
                sourceType: "profile",
                targetPostId: null,
                closeHandleAction: "discard",
                updatedAt: "2026-12-02 03:04:05.123456",
            },
            {
                id: 3,
                sourceType: "post",
                targetPostId: "post-2",
                closeHandleAction: "alert",
                updatedAt: "2026-12-02 03:04:05.123456",
            },
            {
                id: 4,
                sourceType: "post",
                targetPostId: null,
                closeHandleAction: null,
                updatedAt: "2026-12-02 03:04:05.123456",
            },
        ]);

        for (const column of [
            "targetId",
            "targetSnapshot",
            "contentAction",
            "userAction",
        ]) {
            expect(`${column}:${await hasColumn("report", column)}`).toBe(
                `${column}:false`,
            );
        }
        expect(await hasIndex("report", "IDX_3a7070162985d5f495871230b4")).toBe(
            true,
        );
        expect(await hasIndex("report", "IDX_report_source_target")).toBe(
            false,
        );
        expect(
            await deleteRule("report", "FK_bffe504d681d385fae133a723fa"),
        ).toBe("CASCADE");
    });

    it("applies again after a rollback, without duplicating capture reports", async () => {
        await up();

        const rows = await reports();
        const captures = rows.filter((row) => row.sourceType === "capture");
        expect(
            rows
                .filter((row) => row.sourceType !== "capture")
                .map((row) => [row.id, row.targetId]),
        ).toEqual([
            [1, "post-1"],
            [2, "user-b"],
            [3, "post-2"],
            [4, "lost-4"],
        ]);
        expect(captures.map((row) => row.targetId).sort()).toEqual([
            "capture-1",
            "capture-2",
        ]);
        expect(
            await source.query("SHOW TABLES LIKE 'capture_report'"),
        ).toHaveLength(0);
    });

    it("recovers a rerun after a partial failure", async () => {
        // The state a crash between the copy and the emptying leaves: capture_report still holds
        // the rows, report already has their copies. Earlier steps may have partly failed too.
        await source.query(CREATE_CAPTURE_REPORT);
        await source.query(
            `INSERT INTO \`capture_report\` (\`id\`, \`captureId\`, \`reporterUserId\`, \`category\`, \`reason\`, \`createdAt\`)
             VALUES
                 ('cr-1', 'capture-1', 'user-a', 'sensitive', 'shocking', '2026-12-08 10:00:00.000000'),
                 ('cr-2', 'capture-2', 'mod-user', 'spam', NULL, '2026-12-08 11:30:00.000000')`,
        );
        await source.query(
            "ALTER TABLE `report` DROP INDEX `IDX_report_source_target`",
        );
        await source.query("ALTER TABLE `report` DROP COLUMN `targetSnapshot`");

        await up();

        expect(
            (await reports()).filter((row) => row.sourceType === "capture"),
        ).toHaveLength(2);
        expect(
            await source.query("SHOW TABLES LIKE 'capture_report'"),
        ).toHaveLength(0);
        expect(await hasColumn("report", "targetSnapshot")).toBe(true);
        expect(await hasIndex("report", "IDX_report_source_target")).toBe(true);
    });
});
