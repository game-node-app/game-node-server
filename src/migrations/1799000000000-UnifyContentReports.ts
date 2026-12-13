import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Folds `capture_report` into `report` and replaces the five per-type target columns with
 * `targetId` plus a snapshot. Decision 1 of `unify-content-reports`.
 *
 * MySQL commits DDL implicitly, so every step checks information_schema first and a rerun after
 * a failure at any point skips what already succeeded.
 */

const TABLE = "report";

const OLD_SOURCE_TYPE_INDEX = "IDX_3a7070162985d5f495871230b4";
const SOURCE_TARGET_INDEX = "IDX_report_source_target";
const OLD_CLOSE_PROFILE_FK = "FK_bffe504d681d385fae133a723fa";
const CLOSE_PROFILE_FK = "FK_report_close_profile";

/** The per-type target columns of the old schema, with the FK name InnoDB gave each. */
const OLD_TARGET_COLUMNS = [
    {
        column: "targetReviewId",
        sourceType: "review",
        table: "review",
        foreignKey: "FK_2ef60d618242c59891e4312b068",
    },
    {
        column: "targetReviewCommentId",
        sourceType: "review_comment",
        table: "review_comment",
        foreignKey: "FK_8932bdfc6fe41240153b61a85d1",
    },
    {
        column: "targetActivityCommentId",
        sourceType: "activity_comment",
        table: "activity_comment",
        foreignKey: "FK_aab6ff0a8ff5755f1f93fb10a0e",
    },
    {
        column: "targetPostId",
        sourceType: "post",
        table: "post",
        foreignKey: "FK_0a0a8791539e46907b63b75e831",
    },
    {
        column: "targetPostCommentId",
        sourceType: "post_comment",
        table: "post_comment",
        foreignKey: "FK_db75a3b6ceddaf33a2fa661865e",
    },
] as const;

const hasColumn = async (
    runner: QueryRunner,
    table: string,
    column: string,
): Promise<boolean> =>
    (
        await runner.query(
            `SELECT 1 FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
             LIMIT 1`,
            [table, column],
        )
    ).length > 0;

/** Undefined when the column does not exist. */
const columnIsNullable = async (
    runner: QueryRunner,
    table: string,
    column: string,
): Promise<boolean | undefined> => {
    const rows: Array<{ IS_NULLABLE: string }> = await runner.query(
        `SELECT IS_NULLABLE FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
         LIMIT 1`,
        [table, column],
    );
    return rows.length > 0 ? rows[0].IS_NULLABLE === "YES" : undefined;
};

const hasIndex = async (
    runner: QueryRunner,
    table: string,
    index: string,
): Promise<boolean> =>
    (
        await runner.query(
            `SELECT 1 FROM information_schema.STATISTICS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?
             LIMIT 1`,
            [table, index],
        )
    ).length > 0;

const hasConstraint = async (
    runner: QueryRunner,
    table: string,
    constraint: string,
): Promise<boolean> =>
    (
        await runner.query(
            `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
             WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?
             LIMIT 1`,
            [table, constraint],
        )
    ).length > 0;

const addColumns = async (runner: QueryRunner): Promise<void> => {
    const columns: Array<[string, string]> = [
        // Nullable until backfilled, then NOT NULL.
        ["targetId", "varchar(36) DEFAULT NULL"],
        ["targetSnapshot", "json DEFAULT NULL"],
        ["contentAction", "varchar(16) DEFAULT NULL"],
        ["userAction", "varchar(16) DEFAULT NULL"],
    ];
    for (const [column, definition] of columns) {
        if (await hasColumn(runner, TABLE, column)) continue;
        await runner.query(
            `ALTER TABLE \`report\` ADD \`${column}\` ${definition}`,
        );
    }
};

/** `updatedAt` has ON UPDATE CURRENT_TIMESTAMP; setting it to itself keeps the original date. */
const backfillTargetId = async (runner: QueryRunner): Promise<void> => {
    if (!(await hasColumn(runner, TABLE, "targetId"))) return;

    const present: string[] = [];
    for (const { column } of OLD_TARGET_COLUMNS) {
        if (await hasColumn(runner, TABLE, column)) present.push(column);
    }
    // Once the old columns are gone there is nothing left to read; a null targetId then is a bug.
    if (present.length === 0) return;

    await runner.query(
        `UPDATE \`report\` SET
             \`targetId\` = COALESCE(${present.map((column) => `\`${column}\``).join(", ")},
                 IF(\`sourceType\` = 'profile', \`targetProfileUserId\`, CONCAT('lost-', \`id\`))),
             \`updatedAt\` = \`updatedAt\`
         WHERE \`targetId\` IS NULL`,
    );
};

const backfillDecisions = async (runner: QueryRunner): Promise<void> => {
    if (!(await hasColumn(runner, TABLE, "closeHandleAction"))) return;

    // `discard` was the dismissal. The old table did not record what happened to the content.
    await runner.query(
        `UPDATE \`report\` SET
             \`contentAction\` = 'keep', \`userAction\` = 'none', \`updatedAt\` = \`updatedAt\`
         WHERE \`isClosed\` = 1 AND \`closeHandleAction\` = 'discard'
             AND \`contentAction\` IS NULL AND \`userAction\` IS NULL`,
    );
    await runner.query(
        `UPDATE \`report\` SET \`userAction\` = \`closeHandleAction\`, \`updatedAt\` = \`updatedAt\`
         WHERE \`isClosed\` = 1 AND \`closeHandleAction\` IN ('alert', 'suspend', 'ban')
             AND \`userAction\` IS NULL`,
    );
};

const moveCaptureReports = async (runner: QueryRunner): Promise<void> => {
    if (!(await runner.hasTable("capture_report"))) return;

    // The copy and the emptying must be atomic. MySQL has already committed the migration
    // transaction at the first DDL above, so TypeORM's nested transaction would only create a
    // savepoint. Begin a real one: a crash can neither lose nor duplicate rows.
    await runner.query("START TRANSACTION");
    try {
        await runner.query(
            `INSERT INTO \`report\`
                 (\`sourceType\`, \`category\`, \`targetId\`, \`targetSnapshot\`, \`reason\`,
                  \`targetProfileUserId\`, \`profileUserId\`, \`isClosed\`, \`createdAt\`, \`updatedAt\`)
             SELECT 'capture', r.\`category\`, c.\`id\`,
                 JSON_OBJECT(
                     'text', c.\`caption\`,
                     'images', IF(c.\`storageKey\` IS NULL, JSON_ARRAY(), JSON_ARRAY(c.\`storageKey\`)),
                     'gameId', c.\`gameId\`
                 ),
                 r.\`reason\`, c.\`profileUserId\`, r.\`reporterUserId\`, 0,
                 r.\`createdAt\`, r.\`createdAt\`
             FROM \`capture_report\` r
             JOIN \`capture\` c ON c.\`id\` = r.\`captureId\`
             -- A retry that finds a copy already committed must not copy it again.
             WHERE NOT EXISTS (
                 SELECT 1 FROM \`report\` existing
                 WHERE existing.\`sourceType\` = 'capture'
                     AND existing.\`targetId\` = r.\`captureId\`
                     AND existing.\`profileUserId\` = r.\`reporterUserId\`
                     AND existing.\`category\` = r.\`category\`
                     AND existing.\`createdAt\` = r.\`createdAt\`
             )`,
        );
        await runner.query("DELETE FROM `capture_report`");
        await runner.query("COMMIT");
    } catch (error) {
        await runner.query("ROLLBACK");
        throw error;
    }
};

const finalizeSchema = async (runner: QueryRunner): Promise<void> => {
    // A report filed by the old code after step 2 may have arrived with a null targetId.
    await backfillTargetId(runner);

    if ((await columnIsNullable(runner, TABLE, "targetId")) === true) {
        await runner.query(
            "ALTER TABLE `report` MODIFY `targetId` varchar(36) NOT NULL",
        );
    }

    if (await hasIndex(runner, TABLE, OLD_SOURCE_TYPE_INDEX)) {
        await runner.query(
            `ALTER TABLE \`report\` DROP INDEX \`${OLD_SOURCE_TYPE_INDEX}\``,
        );
    }
    if (!(await hasIndex(runner, TABLE, SOURCE_TARGET_INDEX))) {
        await runner.query(
            `ALTER TABLE \`report\` ADD INDEX \`${SOURCE_TARGET_INDEX}\` (\`sourceType\`, \`targetId\`)`,
        );
    }

    // Decision 7: deleting a moderator's account must not delete the reports they closed.
    if (await hasConstraint(runner, TABLE, OLD_CLOSE_PROFILE_FK)) {
        await runner.query(
            `ALTER TABLE \`report\` DROP FOREIGN KEY \`${OLD_CLOSE_PROFILE_FK}\``,
        );
        if (await hasIndex(runner, TABLE, OLD_CLOSE_PROFILE_FK)) {
            await runner.query(
                `ALTER TABLE \`report\` DROP INDEX \`${OLD_CLOSE_PROFILE_FK}\``,
            );
        }
    }
    if (!(await hasConstraint(runner, TABLE, CLOSE_PROFILE_FK))) {
        await runner.query(
            `ALTER TABLE \`report\` ADD CONSTRAINT \`${CLOSE_PROFILE_FK}\`
             FOREIGN KEY (\`closeProfileUserId\`) REFERENCES \`profile\` (\`userId\`)
             ON DELETE SET NULL`,
        );
    }

    for (const { column, foreignKey } of OLD_TARGET_COLUMNS) {
        if (!(await hasColumn(runner, TABLE, column))) continue;
        if (await hasConstraint(runner, TABLE, foreignKey)) {
            await runner.query(
                `ALTER TABLE \`report\` DROP FOREIGN KEY \`${foreignKey}\``,
            );
        }
        // InnoDB created the index under the constraint's name.
        if (await hasIndex(runner, TABLE, foreignKey)) {
            await runner.query(
                `ALTER TABLE \`report\` DROP INDEX \`${foreignKey}\``,
            );
        }
        await runner.query(`ALTER TABLE \`report\` DROP COLUMN \`${column}\``);
    }

    // Replaced by contentAction and userAction.
    if (await hasColumn(runner, TABLE, "closeHandleAction")) {
        await runner.query(
            "ALTER TABLE `report` DROP COLUMN `closeHandleAction`",
        );
    }

    await runner.query("DROP TABLE IF EXISTS `capture_report`");
};

/** Rollback: capture comments and snapshots are lost, as the design accepts. */
const restoreCaptureReports = async (runner: QueryRunner): Promise<void> => {
    if (!(await runner.hasTable("capture_report"))) {
        await runner.query(`CREATE TABLE \`capture_report\` (
            \`id\` varchar(36) NOT NULL,
            \`captureId\` varchar(36) NOT NULL,
            \`reporterUserId\` varchar(36) NOT NULL,
            \`category\` varchar(32) NOT NULL,
            \`reason\` varchar(500) DEFAULT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`id\`),
            CONSTRAINT \`FK_capture_report_capture\` FOREIGN KEY (\`captureId\`) REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_capture_report_profile\` FOREIGN KEY (\`reporterUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    }

    // LEFT keeps a reason longer than the old column instead of failing the whole rollback.
    await runner.query(
        `INSERT INTO \`capture_report\`
             (\`id\`, \`captureId\`, \`reporterUserId\`, \`category\`, \`reason\`, \`createdAt\`)
         SELECT UUID(), r.\`targetId\`, r.\`profileUserId\`, r.\`category\`, LEFT(r.\`reason\`, 500),
             r.\`createdAt\`
         FROM \`report\` r
         JOIN \`capture\` c ON c.\`id\` = r.\`targetId\`
         WHERE r.\`sourceType\` = 'capture'
             AND NOT EXISTS (
                 SELECT 1 FROM \`capture_report\` existing
                 WHERE existing.\`captureId\` = r.\`targetId\`
                     AND existing.\`reporterUserId\` = r.\`profileUserId\`
                     AND existing.\`category\` = r.\`category\`
                     AND existing.\`createdAt\` = r.\`createdAt\`
             )`,
    );
    await runner.query(
        "DELETE FROM `report` WHERE `sourceType` IN ('capture', 'capture_comment')",
    );
};

const restoreDecisions = async (runner: QueryRunner): Promise<void> => {
    if (!(await hasColumn(runner, TABLE, "closeHandleAction"))) {
        await runner.query(
            "ALTER TABLE `report` ADD `closeHandleAction` varchar(255) DEFAULT NULL",
        );
    }
    if (!(await hasColumn(runner, TABLE, "userAction"))) return;

    // The old table had one action: `none` was a dismissal, the rest map one to one.
    await runner.query(
        `UPDATE \`report\` SET
             \`closeHandleAction\` = CASE \`userAction\`
                 WHEN 'alert' THEN 'alert'
                 WHEN 'suspend' THEN 'suspend'
                 WHEN 'ban' THEN 'ban'
                 WHEN 'none' THEN 'discard'
             END,
             \`updatedAt\` = \`updatedAt\``,
    );
};

const restoreTargetIds = async (runner: QueryRunner): Promise<void> => {
    if (!(await hasColumn(runner, TABLE, "targetId"))) return;

    for (const {
        column,
        sourceType,
        table,
        foreignKey,
    } of OLD_TARGET_COLUMNS) {
        if (!(await hasColumn(runner, TABLE, column))) {
            await runner.query(
                `ALTER TABLE \`report\` ADD \`${column}\` varchar(255) DEFAULT NULL`,
            );
        }
        // Ids whose content still exists come back; deleted ones stay null, as ON DELETE SET NULL
        // left them.
        await runner.query(
            `UPDATE \`report\` r JOIN \`${table}\` t ON t.\`id\` = r.\`targetId\`
             SET r.\`${column}\` = r.\`targetId\`, r.\`updatedAt\` = r.\`updatedAt\`
             WHERE r.\`sourceType\` = '${sourceType}'`,
        );
        if (!(await hasConstraint(runner, TABLE, foreignKey))) {
            await runner.query(
                `ALTER TABLE \`report\` ADD CONSTRAINT \`${foreignKey}\`
                 FOREIGN KEY (\`${column}\`) REFERENCES \`${table}\` (\`id\`)
                 ON DELETE SET NULL`,
            );
        }
    }
};

const restoreOldSchema = async (runner: QueryRunner): Promise<void> => {
    if (await hasConstraint(runner, TABLE, CLOSE_PROFILE_FK)) {
        await runner.query(
            `ALTER TABLE \`report\` DROP FOREIGN KEY \`${CLOSE_PROFILE_FK}\``,
        );
        if (await hasIndex(runner, TABLE, CLOSE_PROFILE_FK)) {
            await runner.query(
                `ALTER TABLE \`report\` DROP INDEX \`${CLOSE_PROFILE_FK}\``,
            );
        }
    }
    if (!(await hasConstraint(runner, TABLE, OLD_CLOSE_PROFILE_FK))) {
        await runner.query(
            `ALTER TABLE \`report\` ADD CONSTRAINT \`${OLD_CLOSE_PROFILE_FK}\`
             FOREIGN KEY (\`closeProfileUserId\`) REFERENCES \`profile\` (\`userId\`)
             ON DELETE CASCADE`,
        );
    }

    if (await hasIndex(runner, TABLE, SOURCE_TARGET_INDEX)) {
        await runner.query(
            `ALTER TABLE \`report\` DROP INDEX \`${SOURCE_TARGET_INDEX}\``,
        );
    }
    if (!(await hasIndex(runner, TABLE, OLD_SOURCE_TYPE_INDEX))) {
        await runner.query(
            `ALTER TABLE \`report\` ADD INDEX \`${OLD_SOURCE_TYPE_INDEX}\` (\`sourceType\`)`,
        );
    }

    for (const column of [
        "targetId",
        "targetSnapshot",
        "contentAction",
        "userAction",
    ]) {
        if (!(await hasColumn(runner, TABLE, column))) continue;
        await runner.query(`ALTER TABLE \`report\` DROP COLUMN \`${column}\``);
    }
};

export class UnifyContentReports1799000000000 implements MigrationInterface {
    name = "UnifyContentReports1799000000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await addColumns(queryRunner);
        await backfillTargetId(queryRunner);
        await backfillDecisions(queryRunner);
        await moveCaptureReports(queryRunner);
        await finalizeSchema(queryRunner);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await restoreCaptureReports(queryRunner);
        await restoreDecisions(queryRunner);
        await restoreTargetIds(queryRunner);
        await restoreOldSchema(queryRunner);
    }
}
