import type { MigrationInterface, QueryRunner } from "typeorm";

/** One row per profile that changed a preference; a missing row means the defaults. */
export class AddContentTranslationPreference1797100000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`CREATE TABLE \`content_translation_preference\` (
            \`userId\` varchar(36) NOT NULL,
            \`autoTranslate\` boolean NOT NULL DEFAULT true,
            \`keepOriginal\` json NOT NULL,
            PRIMARY KEY (\`userId\`),
            CONSTRAINT \`FK_content_translation_preference_profile\` FOREIGN KEY (\`userId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE `content_translation_preference`");
    }
}
