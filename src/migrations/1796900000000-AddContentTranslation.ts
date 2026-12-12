import type { MigrationInterface, QueryRunner } from "typeorm";

/** One nullable, cascading FK per translatable source, and exactly one set per row. */
export class AddContentTranslation1796900000000 implements MigrationInterface {
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`CREATE TABLE \`content_translation\` (
            \`id\` varchar(36) NOT NULL,
            \`sourceType\` varchar(32) NOT NULL,
            \`reviewId\` varchar(36) DEFAULT NULL,
            \`postId\` varchar(36) DEFAULT NULL,
            \`reviewCommentId\` varchar(36) DEFAULT NULL,
            \`activityCommentId\` varchar(36) DEFAULT NULL,
            \`postCommentId\` varchar(36) DEFAULT NULL,
            \`profileUserId\` varchar(36) DEFAULT NULL,
            \`collectionId\` varchar(36) DEFAULT NULL,
            \`targetLocale\` varchar(8) NOT NULL,
            \`sourceLanguage\` varchar(16) NOT NULL,
            \`sourceChecksum\` char(64) NOT NULL,
            \`content\` longtext NOT NULL,
            \`model\` varchar(128) NOT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`id\`),
            UNIQUE KEY \`UQ_content_translation_review_locale\` (\`reviewId\`,\`targetLocale\`),
            UNIQUE KEY \`UQ_content_translation_post_locale\` (\`postId\`,\`targetLocale\`),
            UNIQUE KEY \`UQ_content_translation_review_comment_locale\` (\`reviewCommentId\`,\`targetLocale\`),
            UNIQUE KEY \`UQ_content_translation_activity_comment_locale\` (\`activityCommentId\`,\`targetLocale\`),
            UNIQUE KEY \`UQ_content_translation_post_comment_locale\` (\`postCommentId\`,\`targetLocale\`),
            UNIQUE KEY \`UQ_content_translation_profile_user_locale\` (\`profileUserId\`,\`targetLocale\`),
            UNIQUE KEY \`UQ_content_translation_collection_locale\` (\`collectionId\`,\`targetLocale\`),
            CONSTRAINT \`CHK_content_translation_one_source\` CHECK (
                (\`reviewId\` IS NOT NULL) + (\`postId\` IS NOT NULL) +
                (\`reviewCommentId\` IS NOT NULL) + (\`activityCommentId\` IS NOT NULL) +
                (\`postCommentId\` IS NOT NULL) + (\`profileUserId\` IS NOT NULL) +
                (\`collectionId\` IS NOT NULL) = 1
            ),
            CONSTRAINT \`FK_content_translation_review\` FOREIGN KEY (\`reviewId\`) REFERENCES \`review\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_content_translation_post\` FOREIGN KEY (\`postId\`) REFERENCES \`post\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_content_translation_review_comment\` FOREIGN KEY (\`reviewCommentId\`) REFERENCES \`review_comment\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_content_translation_activity_comment\` FOREIGN KEY (\`activityCommentId\`) REFERENCES \`activity_comment\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_content_translation_post_comment\` FOREIGN KEY (\`postCommentId\`) REFERENCES \`post_comment\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_content_translation_profile\` FOREIGN KEY (\`profileUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_content_translation_collection\` FOREIGN KEY (\`collectionId\`) REFERENCES \`collection\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE `content_translation`");
    }
}
