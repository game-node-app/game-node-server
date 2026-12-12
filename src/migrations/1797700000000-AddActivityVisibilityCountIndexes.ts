import type { MigrationInterface, QueryRunner } from "typeorm";

/** Lets activity feed counts subtract only non-public entries and libraries instead of scanning all activities. */
export class AddActivityVisibilityCountIndexes1797700000000
    implements MigrationInterface
{
    name = "AddActivityVisibilityCountIndexes1797700000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE INDEX `IDX_collection_entry_visibility` ON `collection_entry` (`visibility`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_profile_library_visibility` ON `profile` (`libraryVisibility`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "DROP INDEX `IDX_profile_library_visibility` ON `profile`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_collection_entry_visibility` ON `collection_entry`",
        );
    }
}
