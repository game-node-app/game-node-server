import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Covering and sort-aligned composite indexes for capture gallery, summary, quota,
 * following feed, comment threads and album listings.
 */
export class AddCapturesPerformanceIndexes1797900000000
    implements MigrationInterface
{
    name = "AddCapturesPerformanceIndexes1797900000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_profile_vis_created` ON `capture` (`profileUserId`, `visibility`, `createdAt`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_profile_likes` ON `capture` (`profileUserId`, `likesCount`, `createdAt`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_profile_vis_likes` ON `capture` (`profileUserId`, `visibility`, `likesCount`, `createdAt`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_profile_game_created` ON `capture` (`profileUserId`, `gameId`, `createdAt`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_profile_vis_game_created` ON `capture` (`profileUserId`, `visibility`, `gameId`, `createdAt`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_profile_size` ON `capture` (`profileUserId`, `sizeBytes`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_created_id_profile_vis` ON `capture` (`createdAt`, `id`, `profileUserId`, `visibility`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_comment_capture_created` ON `capture_comment` (`captureId`, `createdAt`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_capture_album_profile_created` ON `capture_album` (`profileUserId`, `createdAt`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // InnoDB may adopt a new composite index for a FK; ensure a backing FK index exists before dropping.
        await this.dropIndexPreservingFk(
            queryRunner,
            "capture_album",
            "IDX_capture_album_profile_created",
            "FK_capture_album_profile",
            "profileUserId",
        );
        await this.dropIndexPreservingFk(
            queryRunner,
            "capture_comment",
            "IDX_capture_comment_capture_created",
            "FK_capture_comment_capture",
            "captureId",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_capture_created_id_profile_vis` ON `capture`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_capture_profile_size` ON `capture`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_capture_profile_vis_game_created` ON `capture`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_capture_profile_game_created` ON `capture`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_capture_profile_vis_likes` ON `capture`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_capture_profile_likes` ON `capture`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_capture_profile_vis_created` ON `capture`",
        );
    }

    private async dropIndexPreservingFk(
        queryRunner: QueryRunner,
        table: string,
        indexName: string,
        fkIndexName: string,
        fkColumn: string,
    ): Promise<void> {
        const existing = await queryRunner.query(
            `SHOW INDEX FROM \`${table}\` WHERE Key_name = ?`,
            [fkIndexName],
        );
        if (existing.length > 0) {
            await queryRunner.query(
                `DROP INDEX \`${indexName}\` ON \`${table}\``,
            );
            return;
        }
        await queryRunner.query(
            `ALTER TABLE \`${table}\` ADD INDEX \`${fkIndexName}\` (\`${fkColumn}\`), DROP INDEX \`${indexName}\``,
        );
    }
}
