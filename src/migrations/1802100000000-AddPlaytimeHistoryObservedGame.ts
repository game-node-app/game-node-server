import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Keeps the game a history row was recorded for when a desktop series moves to
 * another game, so guild objectives do not credit the same time to the new one.
 */
export class AddPlaytimeHistoryObservedGame1802100000000
    implements MigrationInterface
{
    name = "AddPlaytimeHistoryObservedGame1802100000000";

    async up(runner: QueryRunner): Promise<void> {
        // No index or FK: a removed game must not block, and the value is only compared.
        await runner.query(
            "ALTER TABLE `user_playtime_history` ADD COLUMN `observedGameId` bigint NULL, ALGORITHM=INSTANT",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `user_playtime_history` DROP COLUMN `observedGameId`, ALGORITHM=INSTANT",
        );
    }
}
