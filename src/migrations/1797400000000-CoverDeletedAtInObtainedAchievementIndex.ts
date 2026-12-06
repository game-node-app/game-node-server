import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Covers `deletedAt` in `IDX_obtained_game_achievement_profile_obtained` so soft-delete-filtered
 * user achievement counts run as index-only scans and ordered pages avoid table lookups on deleted rows.
 */
export class CoverDeletedAtInObtainedAchievementIndex1797400000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "DROP INDEX `IDX_obtained_game_achievement_profile_obtained` ON `obtained_game_achievement`",
        );
        await runner.query(
            "CREATE INDEX `IDX_obtained_game_achievement_profile_obtained` ON `obtained_game_achievement` (`profileUserId`, `deletedAt`, `obtainedAt`)",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "DROP INDEX `IDX_obtained_game_achievement_profile_obtained` ON `obtained_game_achievement`",
        );
        await runner.query(
            "CREATE INDEX `IDX_obtained_game_achievement_profile_obtained` ON `obtained_game_achievement` (`profileUserId`, `obtainedAt`)",
        );
    }
}
