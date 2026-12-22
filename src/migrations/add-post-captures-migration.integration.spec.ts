import "reflect-metadata";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource, type DataSourceOptions } from "typeorm";
import { createConnection, Connection } from "mysql2/promise";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { AddPostCaptures1800700000000 } from "./1800700000000-AddPostCaptures";

const DATABASE = "post_captures_migration_test";
// Test container credentials from test/igdb/docker-compose.yml.
const ADMIN = { user: "root", password: "igdb-test-root" };
const TIMESTAMP = 1800700000000;

const postCapturesMigration = () => new AddPostCaptures1800700000000();

describe("add post captures migration", () => {
    let source: DataSource;
    let admin: Connection;
    const earlierMigrations = readdirSync(__dirname).filter(
        (name) =>
            /^\d+-.*\.ts$/.test(name) && Number(name.split("-")[0]) < TIMESTAMP,
    );

    const up = async () => {
        const runner = source.createQueryRunner();
        try {
            await postCapturesMigration().up(runner);
        } finally {
            await runner.release();
        }
    };

    const down = async () => {
        const runner = source.createQueryRunner();
        try {
            await postCapturesMigration().down(runner);
        } finally {
            await runner.release();
        }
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
    }, 120000);

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
        if (admin) {
            await admin.query(`DROP DATABASE IF EXISTS \`${DATABASE}\``);
            await admin.end();
        }
    });

    it("creates the post_capture table and playtime column with a working down", async () => {
        expect(
            await source.query("SHOW TABLES LIKE 'post_capture'"),
        ).toHaveLength(0);

        const indexNames = async (table: string): Promise<string[]> =>
            (
                await source.query(
                    "SELECT DISTINCT INDEX_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY INDEX_NAME",
                    [table],
                )
            ).map((row: { name: string }) => row.name);
        const before = {
            post: await indexNames("post"),
            capture: await indexNames("capture"),
        };
        expect(before.capture).toContain("IDX_capture_visibility_created");

        await up();

        expect(await indexNames("capture")).not.toContain(
            "IDX_capture_visibility_created",
        );
        expect(
            await source.query("SHOW TABLES LIKE 'post_capture'"),
        ).toHaveLength(1);
        expect(
            await source.query(
                "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'post_capture' ORDER BY ORDINAL_POSITION",
            ),
        ).toEqual([
            { name: "id" },
            { name: "postId" },
            { name: "captureId" },
            { name: "position" },
        ]);
        const indexes = await source.query(
            "SELECT INDEX_NAME AS name, NON_UNIQUE AS nonUnique, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columnsList FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'post_capture' GROUP BY INDEX_NAME, NON_UNIQUE ORDER BY INDEX_NAME",
        );
        expect(indexes).toEqual([
            {
                name: "IDX_post_capture_capture",
                nonUnique: 1,
                columnsList: "captureId",
            },
            {
                name: "PRIMARY",
                nonUnique: 0,
                columnsList: "id",
            },
            {
                name: "UQ_post_capture_post_capture",
                nonUnique: 0,
                columnsList: "postId,captureId",
            },
            {
                name: "UQ_post_capture_post_position",
                nonUnique: 0,
                columnsList: "postId,position",
            },
        ]);
        expect(
            await source.query(
                "SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, DATA_TYPE AS dataType FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'post' AND COLUMN_NAME = 'playtimeMinutesAtPost'",
            ),
        ).toEqual([
            { name: "playtimeMinutesAtPost", nullable: "YES", dataType: "int" },
        ]);
        expect(
            await source.query(
                "SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS defaultValue, DATA_TYPE AS dataType FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'capture' AND COLUMN_NAME IN ('inLivePost', 'visibilityOutsidePost') ORDER BY ORDINAL_POSITION",
            ),
        ).toEqual([
            {
                name: "inLivePost",
                nullable: "NO",
                defaultValue: "0",
                dataType: "tinyint",
            },
            {
                name: "visibilityOutsidePost",
                nullable: "YES",
                defaultValue: null,
                dataType: "varchar",
            },
        ]);
        const captureIndexes = await source.query(
            "SELECT INDEX_NAME AS name, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columnsList FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'capture' AND INDEX_NAME IN ('IDX_capture_inlive_vis_created', 'IDX_capture_vis_status_created', 'IDX_capture_profile_inlive_created') GROUP BY INDEX_NAME ORDER BY INDEX_NAME",
        );
        expect(captureIndexes).toEqual([
            {
                name: "IDX_capture_inlive_vis_created",
                columnsList:
                    "inLivePost,visibility,processingStatus,createdAt,id",
            },
            {
                name: "IDX_capture_profile_inlive_created",
                columnsList:
                    "profileUserId,inLivePost,visibility,processingStatus,createdAt,id",
            },
            {
                name: "IDX_capture_vis_status_created",
                columnsList: "visibility,processingStatus,createdAt,id",
            },
        ]);
        const postIndexes = await source.query(
            "SELECT INDEX_NAME AS name, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columnsList FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'post' AND INDEX_NAME IN ('IDX_post_deleted_created_id', 'IDX_post_profile_deleted_created_id', 'IDX_90306f67caa20fa97023420b1c', 'IDX_d6130a8f8188c7bcbea23d2b8a') GROUP BY INDEX_NAME ORDER BY INDEX_NAME",
        );
        expect(postIndexes).toEqual([
            {
                name: "IDX_post_deleted_created_id",
                columnsList: "deletedAt,createdAt,id",
            },
            {
                name: "IDX_post_profile_deleted_created_id",
                columnsList: "profileUserId,deletedAt,createdAt,id",
            },
        ]);

        await down();
        expect({
            post: await indexNames("post"),
            capture: await indexNames("capture"),
        }).toEqual(before);

        expect(
            await source.query("SHOW TABLES LIKE 'post_capture'"),
        ).toHaveLength(0);
        expect(
            await source.query(
                "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'post' AND COLUMN_NAME = 'playtimeMinutesAtPost'",
            ),
        ).toHaveLength(0);
        expect(
            await source.query(
                "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'capture' AND COLUMN_NAME IN ('inLivePost', 'visibilityOutsidePost') ORDER BY ORDINAL_POSITION",
            ),
        ).toHaveLength(0);
        expect(
            await source.query(
                "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'capture' AND INDEX_NAME IN ('IDX_capture_inlive_vis_created', 'IDX_capture_vis_status_created', 'IDX_capture_profile_inlive_created')",
            ),
        ).toHaveLength(0);
        expect(
            await source.query(
                "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'post' AND INDEX_NAME IN ('IDX_post_deleted_created_id', 'IDX_post_profile_deleted_created_id')",
            ),
        ).toHaveLength(0);
        const restoredPostIndexes = await source.query(
            "SELECT INDEX_NAME AS name, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columnsList FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'post' AND INDEX_NAME IN ('IDX_90306f67caa20fa97023420b1c', 'IDX_d6130a8f8188c7bcbea23d2b8a') GROUP BY INDEX_NAME ORDER BY INDEX_NAME",
        );
        expect(restoredPostIndexes).toEqual([
            {
                name: "IDX_90306f67caa20fa97023420b1c",
                columnsList: "profileUserId,createdAt",
            },
            {
                name: "IDX_d6130a8f8188c7bcbea23d2b8a",
                columnsList: "createdAt,id",
            },
        ]);

        await up();
        expect(
            await source.query(
                "SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'post' AND INDEX_NAME IN ('IDX_90306f67caa20fa97023420b1c', 'IDX_d6130a8f8188c7bcbea23d2b8a')",
            ),
        ).toHaveLength(0);
        expect(
            await source.query("SHOW TABLES LIKE 'post_capture'"),
        ).toHaveLength(1);

        // The entities describe the migrated schema: a sync would change nothing here,
        // except the statistics-target key that InitialSchema already names differently.
        const entitySource = await new DataSource({
            ...source.options,
            migrations: [],
            entities: [resolve(__dirname, "../**/*.entity.ts")],
        } as DataSourceOptions).initialize();
        try {
            const { upQueries } = await entitySource.driver
                .createSchemaBuilder()
                .log();
            expect(
                upQueries
                    .map(({ query }) => query)
                    .filter(
                        (query) =>
                            /(TABLE|INTO|ON|INDEX) `(post|capture|post_capture)`/.test(
                                query,
                            ) &&
                            !/`(FK_post_statistics_target|statisticsTargetId)`/.test(
                                query,
                            ),
                    ),
            ).toEqual([]);
        } finally {
            await entitySource.destroy();
        }
    });
});
