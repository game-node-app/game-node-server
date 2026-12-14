import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Provider-reported platform names of an unmapped entry (e.g. `Game Boy Advance`, `PS4, PS5`).
 * Kept as one comma-separated value because it is evidence for curators, not a lookup key.
 */
export class AddUnmappedExternalGamePlatforms1800200000000
    implements MigrationInterface
{
    name = "AddUnmappedExternalGamePlatforms1800200000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasColumn("unmapped_external_game", "platforms"))
            return;
        await queryRunner.query(
            "ALTER TABLE `unmapped_external_game` ADD `platforms` varchar(255) DEFAULT NULL",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (
            !(await queryRunner.hasColumn(
                "unmapped_external_game",
                "platforms",
            ))
        )
            return;
        await queryRunner.query(
            "ALTER TABLE `unmapped_external_game` DROP COLUMN `platforms`",
        );
    }
}
