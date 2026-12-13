import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddReviewHistory1799200000000 implements MigrationInterface {
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`CREATE TABLE \`review_history\` (
            \`profileUserId\` varchar(36) NOT NULL,
            \`gameId\` bigint NOT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`profileUserId\`, \`gameId\`),
            CONSTRAINT \`FK_review_history_profile\` FOREIGN KEY (\`profileUserId\`)
                REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
        await runner.query(`INSERT INTO \`review_history\` (\`profileUserId\`, \`gameId\`, \`createdAt\`)
            SELECT \`profileUserId\`, \`gameId\`, MIN(\`createdAt\`)
            FROM \`review\`
            GROUP BY \`profileUserId\`, \`gameId\``);
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE `review_history`");
    }
}
