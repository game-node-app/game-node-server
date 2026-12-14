import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Object key of the capture's link-preview JPEG. NULL for captures uploaded before it existed
 * until `bun run captures:previews` backfills them.
 */
export class AddCapturePreviewStorageKey1798300000000
    implements MigrationInterface
{
    name = "AddCapturePreviewStorageKey1798300000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "ALTER TABLE `capture` ADD `previewStorageKey` varchar(255) DEFAULT NULL",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "ALTER TABLE `capture` DROP COLUMN `previewStorageKey`",
        );
    }
}
