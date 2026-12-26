import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Covers `game_involved_company` lookups by `companyId` with developer/publisher
 * role filters used by public company catalog pages (details, franchises, games).
 */
export class AddGameInvolvedCompanyRolesIndex1800800000000
    implements MigrationInterface
{
    name = "AddGameInvolvedCompanyRolesIndex1800800000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE INDEX `IDX_game_involved_company_company_roles` ON `game_involved_company` (`companyId`, `developer`, `publisher`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "DROP INDEX `IDX_game_involved_company_company_roles` ON `game_involved_company`",
        );
    }
}
