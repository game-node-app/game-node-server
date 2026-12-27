import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Stores how exact `firstReleaseDate` is. IGDB dates year-only and quarter-only
 * releases on the last day of the period and month-only ones on the 1st, so existing
 * rows start from that guess and the next catalog sweep corrects them. The 1st is only
 * suspicious for upcoming games: most past ones really came out that day.
 */
export class AddGameReleaseDatePrecision1800900000000
    implements MigrationInterface
{
    name = "AddGameReleaseDatePrecision1800900000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "ALTER TABLE `game` ADD `firstReleaseDatePrecision` varchar(16) NULL",
        );
        // `updatedAt` is assigned to itself so ON UPDATE does not mark the whole catalog as changed.
        await queryRunner.query(
            `UPDATE \`game\` SET
                \`firstReleaseDatePrecision\` = CASE
                    WHEN DATE_FORMAT(\`firstReleaseDate\`, '%m-%d') = '12-31' THEN 'year'
                    WHEN DATE_FORMAT(\`firstReleaseDate\`, '%m-%d') IN ('03-31', '06-30', '09-30') THEN 'quarter'
                    WHEN DAY(\`firstReleaseDate\`) = 1 AND \`firstReleaseDate\` > NOW() THEN 'month'
                    ELSE 'day'
                END,
                \`updatedAt\` = \`updatedAt\`
            WHERE \`firstReleaseDate\` IS NOT NULL`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "ALTER TABLE `game` DROP COLUMN `firstReleaseDatePrecision`",
        );
    }
}
