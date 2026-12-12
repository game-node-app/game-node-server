import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Provider id for import dedupe (e.g. a Steam `publishedfileid`); NULL for normal uploads.
 */
export class AddCaptureExternalId1798000000000 implements MigrationInterface {
    name = "AddCaptureExternalId1798000000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "ALTER TABLE `capture` ADD `externalId` varchar(64) DEFAULT NULL",
        );
        await queryRunner.query(
            "CREATE UNIQUE INDEX `IDX_capture_profile_source_external` ON `capture` (`profileUserId`, `source`, `externalId`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "DROP INDEX `IDX_capture_profile_source_external` ON `capture`",
        );
        await queryRunner.query(
            "ALTER TABLE `capture` DROP COLUMN `externalId`",
        );
    }
}
