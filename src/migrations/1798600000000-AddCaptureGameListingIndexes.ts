import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Covers the game page community gallery: public captures of one game ordered by newest or by
 * likes. `IDX_capture_game_created` already serves the unfiltered game listing.
 */
export class AddCaptureGameListingIndexes1798600000000
    implements MigrationInterface
{
    name = "AddCaptureGameListingIndexes1798600000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_game_vis_created` ON `capture` (`gameId`, `visibility`, `createdAt`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_game_vis_likes` ON `capture` (`gameId`, `visibility`, `likesCount`, `createdAt`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "DROP INDEX `IDX_capture_game_vis_likes` ON `capture`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_capture_game_vis_created` ON `capture`",
        );
    }
}
