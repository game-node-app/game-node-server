import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Daily Word Search: its points column on `daily_ranking_entry` and the chosen difficulty on
 * `daily_result`.
 */
export class AddDailyWordSearch1800900000000 implements MigrationInterface {
    name = "AddDailyWordSearch1800900000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (!(await queryRunner.hasColumn("daily_result", "difficulty"))) {
            await queryRunner.query(
                "ALTER TABLE `daily_result` ADD COLUMN `difficulty` varchar(8) NULL AFTER `attempts`",
            );
        }
        if (
            !(await queryRunner.hasColumn(
                "daily_ranking_entry",
                "wordSearchPoints",
            ))
        ) {
            await queryRunner.query(
                "ALTER TABLE `daily_ranking_entry` ADD COLUMN `wordSearchPoints` int unsigned NOT NULL DEFAULT '0' AFTER `specsPoints`",
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasColumn("daily_result", "difficulty")) {
            await queryRunner.query(
                "ALTER TABLE `daily_result` DROP COLUMN `difficulty`",
            );
        }
        if (
            await queryRunner.hasColumn(
                "daily_ranking_entry",
                "wordSearchPoints",
            )
        ) {
            await queryRunner.query(
                "ALTER TABLE `daily_ranking_entry` DROP COLUMN `wordSearchPoints`",
            );
        }
    }
}
