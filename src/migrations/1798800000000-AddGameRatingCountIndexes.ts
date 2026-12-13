import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Serves DailyPoolService candidate selection and backfill checks by narrowing
 * `game` on `(category, ratingCount, firstReleaseDate)` instead of scanning the
 * full catalog table.
 */
export class AddGameRatingCountIndexes1798800000000
    implements MigrationInterface
{
    name = "AddGameRatingCountIndexes1798800000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE INDEX `IDX_game_category_aggregated_rating_count` ON `game` (`category`, `aggregatedRatingCount`, `firstReleaseDate`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_game_category_total_rating_count` ON `game` (`category`, `totalRatingCount`, `firstReleaseDate`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "DROP INDEX `IDX_game_category_total_rating_count` ON `game`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_game_category_aggregated_rating_count` ON `game`",
        );
    }
}
