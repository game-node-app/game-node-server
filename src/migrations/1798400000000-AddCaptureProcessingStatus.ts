import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Async capture uploads: the API stages the original and the worker fills `storageKey`.
 * Existing rows are already processed, so they default to `ready`.
 */
export class AddCaptureProcessingStatus1798400000000
    implements MigrationInterface
{
    name = "AddCaptureProcessingStatus1798400000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "ALTER TABLE `capture` MODIFY `storageKey` varchar(255) NULL",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` ADD `stagingStorageKey` varchar(255) DEFAULT NULL",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` ADD `processingStatus` varchar(16) NOT NULL DEFAULT 'ready'",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` ADD `processingError` varchar(64) DEFAULT NULL",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` ADD `pinToShowcase` tinyint NOT NULL DEFAULT 0",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_profile_status_created` ON `capture` (`profileUserId`, `processingStatus`, `createdAt`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // MySQL commits each DDL statement on its own, so fail before dropping anything that a
        // processing/failed row still needs to recover its staging object.
        const [row] = await queryRunner.query(
            "SELECT COUNT(*) AS pending FROM `capture` WHERE `storageKey` IS NULL",
        );
        if (Number(row?.pending) > 0) {
            throw new Error(
                `Cannot roll back AddCaptureProcessingStatus: ${row.pending} capture(s) have no storageKey. Stop uploads, let the worker finish, and resolve failed captures before retrying.`,
            );
        }
        await queryRunner.query(
            "DROP INDEX `IDX_capture_profile_status_created` ON `capture`",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` DROP COLUMN `pinToShowcase`",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` DROP COLUMN `processingError`",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` DROP COLUMN `processingStatus`",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` DROP COLUMN `stagingStorageKey`",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` MODIFY `storageKey` varchar(255) NOT NULL",
        );
    }
}
