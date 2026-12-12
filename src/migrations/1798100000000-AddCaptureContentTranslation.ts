import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Extends content translations to captures: the caption, comments, album intro and album item
 * narrative get one nullable cascading FK each, like every other translatable source.
 */
export class AddCaptureContentTranslation1798100000000
    implements MigrationInterface
{
    name = "AddCaptureContentTranslation1798100000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE \`content_translation\`
            ADD \`captureId\` varchar(36) DEFAULT NULL,
            ADD \`captureCommentId\` varchar(36) DEFAULT NULL,
            ADD \`captureAlbumId\` varchar(36) DEFAULT NULL,
            ADD \`captureAlbumItemId\` varchar(36) DEFAULT NULL`);

        await queryRunner.query(
            "CREATE UNIQUE INDEX `UQ_content_translation_capture_locale` ON `content_translation` (`captureId`, `targetLocale`)",
        );
        await queryRunner.query(
            "CREATE UNIQUE INDEX `UQ_content_translation_capture_comment_locale` ON `content_translation` (`captureCommentId`, `targetLocale`)",
        );
        await queryRunner.query(
            "CREATE UNIQUE INDEX `UQ_content_translation_capture_album_locale` ON `content_translation` (`captureAlbumId`, `targetLocale`)",
        );
        await queryRunner.query(
            "CREATE UNIQUE INDEX `UQ_content_translation_capture_album_item_locale` ON `content_translation` (`captureAlbumItemId`, `targetLocale`)",
        );

        await queryRunner.query(
            "ALTER TABLE `content_translation` ADD CONSTRAINT `FK_content_translation_capture` FOREIGN KEY (`captureId`) REFERENCES `capture` (`id`) ON DELETE CASCADE",
        );
        await queryRunner.query(
            "ALTER TABLE `content_translation` ADD CONSTRAINT `FK_content_translation_capture_comment` FOREIGN KEY (`captureCommentId`) REFERENCES `capture_comment` (`id`) ON DELETE CASCADE",
        );
        await queryRunner.query(
            "ALTER TABLE `content_translation` ADD CONSTRAINT `FK_content_translation_capture_album` FOREIGN KEY (`captureAlbumId`) REFERENCES `capture_album` (`id`) ON DELETE CASCADE",
        );
        await queryRunner.query(
            "ALTER TABLE `content_translation` ADD CONSTRAINT `FK_content_translation_capture_album_item` FOREIGN KEY (`captureAlbumItemId`) REFERENCES `capture_album_item` (`id`) ON DELETE CASCADE",
        );

        await queryRunner.query(
            "ALTER TABLE `content_translation` DROP CHECK `CHK_content_translation_one_source`",
        );
        await queryRunner.query(`ALTER TABLE \`content_translation\`
            ADD CONSTRAINT \`CHK_content_translation_one_source\` CHECK (
                (\`reviewId\` IS NOT NULL) + (\`postId\` IS NOT NULL) +
                (\`reviewCommentId\` IS NOT NULL) + (\`activityCommentId\` IS NOT NULL) +
                (\`postCommentId\` IS NOT NULL) + (\`profileUserId\` IS NOT NULL) +
                (\`collectionId\` IS NOT NULL) + (\`captureId\` IS NOT NULL) +
                (\`captureCommentId\` IS NOT NULL) + (\`captureAlbumId\` IS NOT NULL) +
                (\`captureAlbumItemId\` IS NOT NULL) = 1
            )`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Capture translations cannot exist without their columns; rollback drops them.
        await queryRunner.query(`DELETE FROM \`content_translation\`
            WHERE \`captureId\` IS NOT NULL
               OR \`captureCommentId\` IS NOT NULL
               OR \`captureAlbumId\` IS NOT NULL
               OR \`captureAlbumItemId\` IS NOT NULL`);

        await queryRunner.query(
            "ALTER TABLE `content_translation` DROP CHECK `CHK_content_translation_one_source`",
        );

        await queryRunner.query(
            "ALTER TABLE `content_translation` DROP FOREIGN KEY `FK_content_translation_capture_album_item`",
        );
        await queryRunner.query(
            "ALTER TABLE `content_translation` DROP FOREIGN KEY `FK_content_translation_capture_album`",
        );
        await queryRunner.query(
            "ALTER TABLE `content_translation` DROP FOREIGN KEY `FK_content_translation_capture_comment`",
        );
        await queryRunner.query(
            "ALTER TABLE `content_translation` DROP FOREIGN KEY `FK_content_translation_capture`",
        );

        await queryRunner.query(
            "DROP INDEX `UQ_content_translation_capture_album_item_locale` ON `content_translation`",
        );
        await queryRunner.query(
            "DROP INDEX `UQ_content_translation_capture_album_locale` ON `content_translation`",
        );
        await queryRunner.query(
            "DROP INDEX `UQ_content_translation_capture_comment_locale` ON `content_translation`",
        );
        await queryRunner.query(
            "DROP INDEX `UQ_content_translation_capture_locale` ON `content_translation`",
        );

        await queryRunner.query(`ALTER TABLE \`content_translation\`
            DROP COLUMN \`captureAlbumItemId\`,
            DROP COLUMN \`captureAlbumId\`,
            DROP COLUMN \`captureCommentId\`,
            DROP COLUMN \`captureId\``);

        await queryRunner.query(`ALTER TABLE \`content_translation\`
            ADD CONSTRAINT \`CHK_content_translation_one_source\` CHECK (
                (\`reviewId\` IS NOT NULL) + (\`postId\` IS NOT NULL) +
                (\`reviewCommentId\` IS NOT NULL) + (\`activityCommentId\` IS NOT NULL) +
                (\`postCommentId\` IS NOT NULL) + (\`profileUserId\` IS NOT NULL) +
                (\`collectionId\` IS NOT NULL) = 1
            )`);
    }
}
