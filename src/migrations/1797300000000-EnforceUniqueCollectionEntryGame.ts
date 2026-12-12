import type { MigrationInterface, QueryRunner } from "typeorm";

const INDEX = "IDX_collection_entry_library_game";

/** Undefined when the index does not exist yet. */
const indexIsUnique = async (
    runner: QueryRunner,
): Promise<boolean | undefined> => {
    const rows: Array<{ NON_UNIQUE: number }> = await runner.query(
        `SELECT NON_UNIQUE FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'collection_entry'
             AND INDEX_NAME = ?
         LIMIT 1`,
        [INDEX],
    );
    return rows.length > 0 ? Number(rows[0].NON_UNIQUE) === 0 : undefined;
};

/**
 * `createOrUpdate` looks a game up before inserting it, but a check-then-insert can still race.
 * The unique index makes "one entry per game per library" a database guarantee, so the library
 * summary's playtime join cannot count a game twice. MySQL DDL auto-commits, so a retry after a
 * partial failure skips an index that is already unique.
 */
export class EnforceUniqueCollectionEntryGame1797300000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        const unique = await indexIsUnique(runner);
        if (unique === true) return;

        const [duplicate] = await runner.query(
            `SELECT libraryUserId, gameId FROM collection_entry
             GROUP BY libraryUserId, gameId HAVING COUNT(*) > 1 LIMIT 1`,
        );
        if (duplicate) {
            throw new Error(
                `Cannot make ${INDEX} unique: library ${duplicate.libraryUserId} has more than one entry for game ${duplicate.gameId}. Delete the duplicates before retrying this migration.`,
            );
        }

        // One statement: the unique index replaces the old one under the same name, and the
        // libraryUserId foreign key can use the new index if it was using the old one.
        await runner.query(
            `ALTER TABLE \`collection_entry\` ${
                unique === false ? `DROP INDEX \`${INDEX}\`, ` : ""
            }ADD UNIQUE INDEX \`${INDEX}\` (\`libraryUserId\`, \`gameId\`), ALGORITHM=INPLACE, LOCK=NONE`,
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        if ((await indexIsUnique(runner)) !== true) return;
        await runner.query(
            `ALTER TABLE \`collection_entry\` DROP INDEX \`${INDEX}\`, ADD INDEX \`${INDEX}\` (\`libraryUserId\`, \`gameId\`), ALGORITHM=INPLACE, LOCK=NONE`,
        );
    }
}
