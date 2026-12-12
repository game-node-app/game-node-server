import type { MigrationInterface, QueryRunner } from "typeorm";

/** Lets the pending-delivery retry seek its (usually zero) rows instead of scanning the table every 5 minutes. */
export class AddAchievementActivityPendingIndex1796700000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "CREATE INDEX `IDX_obtained_game_achievement_activity_pending` ON `obtained_game_achievement_activity` (`pendingDelivery`, `id`)",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "DROP INDEX `IDX_obtained_game_achievement_activity_pending` ON `obtained_game_achievement_activity`",
        );
    }
}
