import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Inline captures referenced by a post: ordered links between a post and the
 * author's captures, the author's playtime snapshot at post creation, and the
 * feed indexes that skip hidden/attached rows before walking createdAt/id.
 */
export class AddPostCaptures1800700000000 implements MigrationInterface {
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`CREATE TABLE \`post_capture\` (
            \`id\` varchar(36) NOT NULL,
            \`postId\` varchar(36) NOT NULL,
            \`captureId\` varchar(36) NOT NULL,
            \`position\` int NOT NULL,
            PRIMARY KEY (\`id\`),
            UNIQUE KEY \`UQ_post_capture_post_capture\` (\`postId\`,\`captureId\`),
            UNIQUE KEY \`UQ_post_capture_post_position\` (\`postId\`,\`position\`),
            KEY \`IDX_post_capture_capture\` (\`captureId\`),
            CONSTRAINT \`FK_post_capture_post\` FOREIGN KEY (\`postId\`)
                REFERENCES \`post\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_post_capture_capture\` FOREIGN KEY (\`captureId\`)
                REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
        await runner.query(
            "ALTER TABLE `post` ADD COLUMN `playtimeMinutesAtPost` int NULL, ALGORITHM=INSTANT",
        );
        await runner.query(
            "ALTER TABLE `capture` ADD COLUMN `inLivePost` tinyint(1) NOT NULL DEFAULT 0, ALGORITHM=INSTANT",
        );
        await runner.query(
            "ALTER TABLE `capture` ADD COLUMN `visibilityOutsidePost` varchar(16) NULL, ALGORITHM=INSTANT",
        );
        await runner.query(`ALTER TABLE \`post\`
            ADD KEY \`IDX_post_deleted_created_id\` (\`deletedAt\`,\`createdAt\`,\`id\`),
            ADD KEY \`IDX_post_profile_deleted_created_id\` (\`profileUserId\`,\`deletedAt\`,\`createdAt\`,\`id\`),
            ALGORITHM=INPLACE, LOCK=NONE`);
        // Replaced by the two indexes above, which also skip soft-deleted posts.
        await runner.query(`ALTER TABLE \`post\`
            DROP KEY \`IDX_d6130a8f8188c7bcbea23d2b8a\`,
            DROP KEY \`IDX_90306f67caa20fa97023420b1c\`,
            ALGORITHM=INPLACE, LOCK=NONE`);
        await runner.query(`ALTER TABLE \`capture\`
            ADD KEY \`IDX_capture_inlive_vis_created\` (\`inLivePost\`,\`visibility\`,\`processingStatus\`,\`createdAt\`,\`id\`),
            ADD KEY \`IDX_capture_vis_status_created\` (\`visibility\`,\`processingStatus\`,\`createdAt\`,\`id\`),
            ADD KEY \`IDX_capture_profile_inlive_created\` (\`profileUserId\`,\`inLivePost\`,\`visibility\`,\`processingStatus\`,\`createdAt\`,\`id\`),
            ALGORITHM=INPLACE, LOCK=NONE`);
        // Replaced by IDX_capture_vis_status_created; its only query also filters processingStatus.
        await runner.query(`ALTER TABLE \`capture\`
            DROP KEY \`IDX_capture_visibility_created\`,
            ALGORITHM=INPLACE, LOCK=NONE`);
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(`ALTER TABLE \`capture\`
            ADD KEY \`IDX_capture_visibility_created\` (\`visibility\`,\`createdAt\`),
            ALGORITHM=INPLACE, LOCK=NONE`);
        await runner.query(`ALTER TABLE \`capture\`
            DROP KEY \`IDX_capture_profile_inlive_created\`,
            DROP KEY \`IDX_capture_vis_status_created\`,
            DROP KEY \`IDX_capture_inlive_vis_created\`,
            ALGORITHM=INPLACE, LOCK=NONE`);
        await runner.query(
            "ALTER TABLE `capture` DROP COLUMN `visibilityOutsidePost`, ALGORITHM=INSTANT",
        );
        await runner.query(
            "ALTER TABLE `capture` DROP COLUMN `inLivePost`, ALGORITHM=INSTANT",
        );
        await runner.query(`ALTER TABLE \`post\`
            ADD KEY \`IDX_90306f67caa20fa97023420b1c\` (\`profileUserId\`,\`createdAt\`),
            ADD KEY \`IDX_d6130a8f8188c7bcbea23d2b8a\` (\`createdAt\`,\`id\`),
            ALGORITHM=INPLACE, LOCK=NONE`);
        await runner.query(`ALTER TABLE \`post\`
            DROP KEY \`IDX_post_profile_deleted_created_id\`,
            DROP KEY \`IDX_post_deleted_created_id\`,
            ALGORITHM=INPLACE, LOCK=NONE`);
        await runner.query(
            "ALTER TABLE `post` DROP COLUMN `playtimeMinutesAtPost`, ALGORITHM=INSTANT",
        );
        await runner.query("DROP TABLE `post_capture`");
    }
}
