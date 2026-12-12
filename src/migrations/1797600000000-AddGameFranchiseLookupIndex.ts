import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddGameFranchiseLookupIndex1797600000000
    implements MigrationInterface
{
    name = "AddGameFranchiseLookupIndex1797600000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "ALTER TABLE `game` ADD KEY `IDX_game_id_category_release` (`id`, `category`, `firstReleaseDate`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "ALTER TABLE `game` DROP KEY `IDX_game_id_category_release`",
        );
    }
}
