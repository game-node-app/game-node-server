import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Covers the private saved list: `capture_save` filtered by `profileUserId` and ordered by
 * `(createdAt, captureId)` so the keyset page is index-only until the capture join.
 */
export class AddCaptureSaveProfileCreatedIndex1798200000000
    implements MigrationInterface
{
    name = "AddCaptureSaveProfileCreatedIndex1798200000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_save_profile_created` ON `capture_save` (`profileUserId`, `createdAt`, `captureId`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // InnoDB may adopt the composite index for the FK and drop its auto-created one;
        // recreate that backing index before dropping the composite.
        const existing = await queryRunner.query(
            "SHOW INDEX FROM `capture_save` WHERE Key_name = ?",
            ["FK_capture_save_profile"],
        );
        if (existing.length > 0) {
            await queryRunner.query(
                "DROP INDEX `IDX_capture_save_profile_created` ON `capture_save`",
            );
            return;
        }
        await queryRunner.query(
            "ALTER TABLE `capture_save` ADD INDEX `FK_capture_save_profile` (`profileUserId`), DROP INDEX `IDX_capture_save_profile_created`",
        );
    }
}
