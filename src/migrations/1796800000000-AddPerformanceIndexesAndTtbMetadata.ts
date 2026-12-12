import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * - Persists IGDB TTB metadata on `game_time_to_beat` so `/v1/playtime/ttb` serves positive and negative hits from MySQL.
 * - Indexes `activity(type, createdAt, id)` for filtered activity feeds (e.g. `?type=REVIEW`).
 * - Indexes `obtained_game_achievement(profileUserId, obtainedAt)` for profile achievement history and journal builds.
 */
export class AddPerformanceIndexesAndTtbMetadata1796800000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `game_time_to_beat` ADD COLUMN `igdbId` bigint NULL DEFAULT NULL, ADD COLUMN `igdbCreatedAt` datetime NULL DEFAULT NULL, ADD COLUMN `igdbUpdatedAt` datetime NULL DEFAULT NULL",
        );
        await runner.query(
            "CREATE INDEX `IDX_activity_type_created_id` ON `activity` (`type`, `createdAt`, `id`)",
        );
        await runner.query(
            "CREATE INDEX `IDX_obtained_game_achievement_profile_obtained` ON `obtained_game_achievement` (`profileUserId`, `obtainedAt`)",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "DROP INDEX `IDX_obtained_game_achievement_profile_obtained` ON `obtained_game_achievement`",
        );
        await runner.query(
            "DROP INDEX `IDX_activity_type_created_id` ON `activity`",
        );
        await runner.query(
            "ALTER TABLE `game_time_to_beat` DROP COLUMN `igdbUpdatedAt`, DROP COLUMN `igdbCreatedAt`, DROP COLUMN `igdbId`",
        );
    }
}
