import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddDailyWordSearchRuns1802000000000 implements MigrationInterface {
    name = "AddDailyWordSearchRuns1802000000000";

    async up(runner: QueryRunner): Promise<void> {
        if (await runner.hasColumn("daily_result", "runs")) return;
        await runner.query("ALTER TABLE `daily_result` ADD `runs` json NULL");
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("ALTER TABLE `daily_result` DROP COLUMN `runs`");
    }
}
