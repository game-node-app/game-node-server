import type { MigrationInterface, QueryRunner } from "typeorm";

const LIBRARY_VIEW_COLUMNS = [
    "id",
    "libraryUserId",
    "name",
    "query",
    "showInSidebar",
    "isDefault",
    "position",
    "createdAt",
    "updatedAt",
];

const hasIndex = async (
    runner: QueryRunner,
    table: string,
    index: string,
): Promise<boolean> =>
    (
        await runner.query(
            `SELECT 1 FROM information_schema.STATISTICS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?
             LIMIT 1`,
            [table, index],
        )
    ).length > 0;

/**
 * Saved library views (design 7) plus the index for the default "recently added" listing sort
 * (design 8). Adding a secondary index is an online operation on `collection_entry`.
 * MySQL DDL auto-commits, so every step checks its own state and a retry after a partial failure
 * skips the steps that already succeeded.
 */
export class AddLibraryViewsAndEntryCreatedIndex1797200000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        if (!(await runner.hasTable("library_view"))) {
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
        } else {
            const table = await runner.getTable("library_view");
            const existingColumns = new Set(
                table?.columns.map((column) => column.name) ?? [],
            );
            const missingColumns = LIBRARY_VIEW_COLUMNS.filter(
                (column) => !existingColumns.has(column),
            );
            if (missingColumns.length > 0) {
                throw new Error(
                    `library_view already exists but is missing column(s) ${missingColumns.join(", ")}. ` +
                        "Fix the table definition before retrying this migration.",
                );
            }
        }

        if (
            !(await hasIndex(
                runner,
                "collection_entry",
                "IDX_collection_entry_library_created",
            ))
        ) {
            await runner.query(
                "ALTER TABLE `collection_entry` ADD INDEX `IDX_collection_entry_library_created` (`libraryUserId`, `createdAt`), ALGORITHM=INPLACE, LOCK=NONE",
            );
        }
    }

    async down(runner: QueryRunner): Promise<void> {
        if (
            await hasIndex(
                runner,
                "collection_entry",
                "IDX_collection_entry_library_created",
            )
        ) {
            await runner.query(
                "ALTER TABLE `collection_entry` DROP INDEX `IDX_collection_entry_library_created`",
            );
        }
        await runner.query("DROP TABLE IF EXISTS `library_view`");
    }
}
