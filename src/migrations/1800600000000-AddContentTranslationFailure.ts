import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Records permanent per-locale translation failures on the translation row so
 * the daily sweep skips unchanged source text instead of retrying forever.
 */
export class AddContentTranslationFailure1800600000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`ALTER TABLE \`content_translation\`
            ADD \`failedAt\` datetime(6) DEFAULT NULL,
            ADD \`failureReason\` varchar(255) DEFAULT NULL`);
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(`ALTER TABLE \`content_translation\`
            DROP COLUMN \`failureReason\`,
            DROP COLUMN \`failedAt\``);
    }
}
