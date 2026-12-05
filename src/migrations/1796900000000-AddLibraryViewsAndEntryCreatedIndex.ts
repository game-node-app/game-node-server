import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Saved library views (design 7) plus the index for the default "recently added" listing sort
 * (design 8). Adding a secondary index is an online operation on `collection_entry`.
 */
export class AddLibraryViewsAndEntryCreatedIndex1796900000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`CREATE TABLE \`library_view\` (
            \`id\` varchar(36) NOT NULL,
            \`libraryUserId\` varchar(36) NOT NULL,
            \`name\` varchar(80) NOT NULL,
            \`query\` varchar(2048) NOT NULL,
            \`showInSidebar\` tinyint NOT NULL DEFAULT '0',
            \`isDefault\` tinyint NOT NULL DEFAULT '0',
            \`position\` int NOT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`id\`),
            KEY \`IDX_library_view_library_position\` (\`libraryUserId\`, \`position\`),
            CONSTRAINT \`FK_library_view_library\` FOREIGN KEY (\`libraryUserId\`) REFERENCES \`library\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
        await runner.query(
            "ALTER TABLE `collection_entry` ADD INDEX `IDX_collection_entry_library_created` (`libraryUserId`, `createdAt`), ALGORITHM=INPLACE, LOCK=NONE",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `collection_entry` DROP INDEX `IDX_collection_entry_library_created`",
        );
        await runner.query("DROP TABLE IF EXISTS `library_view`");
    }
}
