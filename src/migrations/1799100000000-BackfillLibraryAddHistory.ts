import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Adding a game earns XP only when the status history has no row for it. Entries created before
 * the history existed have none, so give them one; guild quests only read `finished` rows, and
 * every finished entry already has one.
 */
export class BackfillLibraryAddHistory1799100000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(`INSERT INTO \`collection_entry_status_history\`
            (\`libraryUserId\`, \`gameId\`, \`collectionEntryId\`, \`fromStatus\`, \`toStatus\`, \`source\`, \`occurredAt\`)
            SELECT e.\`libraryUserId\`, e.\`gameId\`, e.\`id\`, NULL, e.\`status\`, 'backfill', e.\`createdAt\`
            FROM \`collection_entry\` e
            WHERE NOT EXISTS (
                SELECT 1 FROM \`collection_entry_status_history\` h
                WHERE h.\`libraryUserId\` = e.\`libraryUserId\` AND h.\`gameId\` = e.\`gameId\`
            )`);
    }

    // The rows are indistinguishable from the original backfill and harmless to keep.
    async down(): Promise<void> {}
}
