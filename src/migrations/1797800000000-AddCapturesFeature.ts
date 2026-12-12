import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Captures (player screenshots): the capture row plus likes, saves, comments, spoiler votes,
 * reports, the profile showcase and ordered albums.
 */
export class AddCapturesFeature1797800000000 implements MigrationInterface {
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`CREATE TABLE \`capture\` (
            \`id\` varchar(36) NOT NULL,
            \`profileUserId\` varchar(36) NOT NULL,
            \`gameId\` bigint DEFAULT NULL,
            \`platformId\` int DEFAULT NULL,
            \`platformLabel\` varchar(64) DEFAULT NULL,
            \`storageKey\` varchar(255) NOT NULL,
            \`originalFilename\` varchar(255) DEFAULT NULL,
            \`originalFormat\` varchar(16) NOT NULL,
            \`mimeType\` varchar(64) NOT NULL,
            \`sizeBytes\` bigint UNSIGNED NOT NULL,
            \`width\` int NOT NULL,
            \`height\` int NOT NULL,
            \`capturedAt\` datetime DEFAULT NULL,
            \`playtimeMinutesAtCapture\` int DEFAULT NULL,
            \`playtimeSource\` varchar(64) DEFAULT NULL,
            \`achievementName\` varchar(255) DEFAULT NULL,
            \`achievementUnlockedOffsetMinutes\` int DEFAULT NULL,
            \`caption\` varchar(280) DEFAULT NULL,
            \`moments\` json NOT NULL,
            \`crop\` json DEFAULT NULL,
            \`palette\` json NOT NULL,
            \`isSpoiler\` tinyint(1) NOT NULL DEFAULT 0,
            \`spoilerThresholdMinutes\` int DEFAULT NULL,
            \`communitySpoilerFlags\` int NOT NULL DEFAULT 0,
            \`visibility\` varchar(16) NOT NULL DEFAULT 'public',
            \`source\` varchar(32) NOT NULL DEFAULT 'upload',
            \`detectionNote\` varchar(160) DEFAULT NULL,
            \`likesCount\` int NOT NULL DEFAULT 0,
            \`commentsCount\` int NOT NULL DEFAULT 0,
            \`savesCount\` int NOT NULL DEFAULT 0,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`id\`),
            KEY \`IDX_capture_profile_created\` (\`profileUserId\`,\`createdAt\`),
            KEY \`IDX_capture_game_created\` (\`gameId\`,\`createdAt\`),
            KEY \`IDX_capture_visibility_created\` (\`visibility\`,\`createdAt\`),
            CONSTRAINT \`FK_capture_profile\` FOREIGN KEY (\`profileUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_capture_game\` FOREIGN KEY (\`gameId\`) REFERENCES \`game\` (\`id\`) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        await runner.query(`CREATE TABLE \`capture_like\` (
            \`captureId\` varchar(36) NOT NULL,
            \`profileUserId\` varchar(36) NOT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`captureId\`,\`profileUserId\`),
            CONSTRAINT \`FK_capture_like_capture\` FOREIGN KEY (\`captureId\`) REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_capture_like_profile\` FOREIGN KEY (\`profileUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        await runner.query(`CREATE TABLE \`capture_save\` (
            \`captureId\` varchar(36) NOT NULL,
            \`profileUserId\` varchar(36) NOT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`captureId\`,\`profileUserId\`),
            CONSTRAINT \`FK_capture_save_capture\` FOREIGN KEY (\`captureId\`) REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_capture_save_profile\` FOREIGN KEY (\`profileUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        await runner.query(`CREATE TABLE \`capture_comment\` (
            \`id\` varchar(36) NOT NULL,
            \`captureId\` varchar(36) NOT NULL,
            \`profileUserId\` varchar(36) NOT NULL,
            \`content\` text NOT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`id\`),
            CONSTRAINT \`FK_capture_comment_capture\` FOREIGN KEY (\`captureId\`) REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_capture_comment_profile\` FOREIGN KEY (\`profileUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        await runner.query(`CREATE TABLE \`capture_spoiler_vote\` (
            \`captureId\` varchar(36) NOT NULL,
            \`profileUserId\` varchar(36) NOT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`captureId\`,\`profileUserId\`),
            CONSTRAINT \`FK_capture_spoiler_vote_capture\` FOREIGN KEY (\`captureId\`) REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_capture_spoiler_vote_profile\` FOREIGN KEY (\`profileUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        await runner.query(`CREATE TABLE \`capture_report\` (
            \`id\` varchar(36) NOT NULL,
            \`captureId\` varchar(36) NOT NULL,
            \`reporterUserId\` varchar(36) NOT NULL,
            \`category\` varchar(32) NOT NULL,
            \`reason\` varchar(500) DEFAULT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`id\`),
            CONSTRAINT \`FK_capture_report_capture\` FOREIGN KEY (\`captureId\`) REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_capture_report_profile\` FOREIGN KEY (\`reporterUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        await runner.query(`CREATE TABLE \`capture_showcase\` (
            \`profileUserId\` varchar(36) NOT NULL,
            \`layout\` varchar(24) NOT NULL DEFAULT 'mosaic',
            \`slots\` json NOT NULL,
            \`coverCaptureId\` varchar(36) DEFAULT NULL,
            \`heroUsesAsCover\` tinyint(1) NOT NULL DEFAULT 0,
            \`dailyRotation\` tinyint(1) NOT NULL DEFAULT 0,
            \`heroCaptionOverride\` varchar(280) DEFAULT NULL,
            \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`profileUserId\`),
            KEY \`IDX_capture_showcase_cover\` (\`coverCaptureId\`),
            CONSTRAINT \`FK_capture_showcase_profile\` FOREIGN KEY (\`profileUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_capture_showcase_cover\` FOREIGN KEY (\`coverCaptureId\`) REFERENCES \`capture\` (\`id\`) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        await runner.query(`CREATE TABLE \`capture_album\` (
            \`id\` varchar(36) NOT NULL,
            \`profileUserId\` varchar(36) NOT NULL,
            \`title\` varchar(120) NOT NULL,
            \`intro\` varchar(500) DEFAULT NULL,
            \`visibility\` varchar(16) NOT NULL DEFAULT 'public',
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`id\`),
            CONSTRAINT \`FK_capture_album_profile\` FOREIGN KEY (\`profileUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        await runner.query(`CREATE TABLE \`capture_album_item\` (
            \`id\` varchar(36) NOT NULL,
            \`albumId\` varchar(36) NOT NULL,
            \`captureId\` varchar(36) NOT NULL,
            \`position\` int NOT NULL,
            \`chapterTitle\` varchar(120) DEFAULT NULL,
            \`narrativeText\` varchar(1000) DEFAULT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`id\`),
            UNIQUE KEY \`UQ_capture_album_item_album_capture\` (\`albumId\`,\`captureId\`),
            KEY \`IDX_capture_album_item_album_position\` (\`albumId\`,\`position\`),
            CONSTRAINT \`FK_capture_album_item_album\` FOREIGN KEY (\`albumId\`) REFERENCES \`capture_album\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_capture_album_item_capture\` FOREIGN KEY (\`captureId\`) REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE `capture_album_item`");
        await runner.query("DROP TABLE `capture_album`");
        await runner.query("DROP TABLE `capture_showcase`");
        await runner.query("DROP TABLE `capture_report`");
        await runner.query("DROP TABLE `capture_spoiler_vote`");
        await runner.query("DROP TABLE `capture_comment`");
        await runner.query("DROP TABLE `capture_save`");
        await runner.query("DROP TABLE `capture_like`");
        await runner.query("DROP TABLE `capture`");
    }
}
