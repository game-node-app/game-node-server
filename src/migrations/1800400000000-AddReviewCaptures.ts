import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Inline captures referenced by review content: ordered links between a review
 * and the owner's captures. Cascades when either row is deleted.
 */
export class AddReviewCaptures1800400000000 implements MigrationInterface {
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`CREATE TABLE \`review_capture\` (
            \`id\` varchar(36) NOT NULL,
            \`reviewId\` varchar(36) NOT NULL,
            \`captureId\` varchar(36) NOT NULL,
            \`position\` int NOT NULL,
            PRIMARY KEY (\`id\`),
            UNIQUE KEY \`UQ_review_capture_review_capture\` (\`reviewId\`,\`captureId\`),
            KEY \`IDX_review_capture_review_position\` (\`reviewId\`,\`position\`),
            KEY \`IDX_review_capture_capture\` (\`captureId\`),
            CONSTRAINT \`FK_review_capture_review\` FOREIGN KEY (\`reviewId\`)
                REFERENCES \`review\` (\`id\`) ON DELETE CASCADE,
            CONSTRAINT \`FK_review_capture_capture\` FOREIGN KEY (\`captureId\`)
                REFERENCES \`capture\` (\`id\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE `review_capture`");
    }
}
