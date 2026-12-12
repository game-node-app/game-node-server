import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Deferred upload pin, persisted so the sweeper can rebuild a lost job with the same intent.
 * Kept separate from AddCaptureProcessingStatus because that migration may already have run.
 */
export class AddCapturePinToShowcase1798500000000
    implements MigrationInterface
{
    name = "AddCapturePinToShowcase1798500000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasColumn("capture", "pinToShowcase")) return;
        await queryRunner.query(
            "ALTER TABLE `capture` ADD `pinToShowcase` tinyint NOT NULL DEFAULT 0",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (!(await queryRunner.hasColumn("capture", "pinToShowcase"))) return;
        await queryRunner.query(
            "ALTER TABLE `capture` DROP COLUMN `pinToShowcase`",
        );
    }
}
