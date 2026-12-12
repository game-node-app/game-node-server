import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Covers `deletedAt` in `IDX_obtained_game_achievement_profile_obtained` so soft-delete-filtered
 * user achievement counts run as index-only scans and ordered pages avoid table lookups on deleted rows.
 */
export class CoverDeletedAtInObtainedAchievementIndex1797400000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `obtained_game_achievement` DROP INDEX `IDX_obtained_game_achievement_profile_obtained`, ADD INDEX `IDX_obtained_game_achievement_profile_obtained` (`profileUserId`, `deletedAt`, `obtainedAt`)",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `obtained_game_achievement` DROP INDEX `IDX_obtained_game_achievement_profile_obtained`, ADD INDEX `IDX_obtained_game_achievement_profile_obtained` (`profileUserId`, `obtainedAt`)",
        );
    }
}
