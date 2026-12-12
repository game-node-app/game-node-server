import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Adds IGDB combined rating columns (`total_rating`, `total_rating_count`) to `game`
 * so catalog sync and sweeps can store and backfill them.
 */
export class AddGameTotalRating1796600000000 implements MigrationInterface {
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `game` ADD `totalRating` double NULL, ADD `totalRatingCount` int NULL",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `game` DROP COLUMN `totalRating`, DROP COLUMN `totalRatingCount`",
        );
    }
}
