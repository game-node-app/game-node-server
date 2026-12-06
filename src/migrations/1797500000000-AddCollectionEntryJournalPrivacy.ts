import { MigrationInterface, QueryRunner } from "typeorm";

/** Hides one game's journal from visitors while the library entry itself stays visible. */
export class AddCollectionEntryJournalPrivacy1797500000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `collection_entry` ADD `isJournalPrivate` tinyint NOT NULL DEFAULT '0' AFTER `isFavorite`",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `collection_entry` DROP COLUMN `isJournalPrivate`",
        );
    }
}
