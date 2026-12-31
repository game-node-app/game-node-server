import type { MigrationInterface, QueryRunner } from "typeorm";

export class OptimizeWordSearchDuel1802300000000 implements MigrationInterface {
    name = "OptimizeWordSearchDuel1802300000000";

    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `word_search_duel` ADD COLUMN `theme` varchar(128) NULL, ADD COLUMN `winnerId` varchar(36) NULL, ADD COLUMN `reason` varchar(16) NULL, ADD COLUMN `hostScore` smallint unsigned NULL, ADD COLUMN `guestScore` smallint unsigned NULL, ADD COLUMN `finishedAt` datetime(6) NULL, ADD COLUMN `hostSeenAt` bigint NULL, ADD COLUMN `guestSeenAt` bigint NULL, ADD INDEX `IDX_word_search_duel_host_status_created` (`hostId`, `status`, `createdAt`), ADD INDEX `IDX_word_search_duel_guest_status_created` (`guestId`, `status`, `createdAt`), ADD INDEX `IDX_word_search_duel_status_created` (`status`, `createdAt`), ADD INDEX `IDX_word_search_duel_created` (`createdAt`)",
        );
        // Drop redundant single-column indexes after composite leftmost-prefix indexes exist for the FKs.
        await runner.query(
            "ALTER TABLE `word_search_duel` DROP INDEX `IDX_word_search_duel_host`, DROP INDEX `IDX_word_search_duel_guest`",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `word_search_duel` ADD INDEX `IDX_word_search_duel_host` (`hostId`), ADD INDEX `IDX_word_search_duel_guest` (`guestId`)",
        );
        await runner.query(
            "ALTER TABLE `word_search_duel` DROP INDEX `IDX_word_search_duel_host_status_created`, DROP INDEX `IDX_word_search_duel_guest_status_created`, DROP INDEX `IDX_word_search_duel_status_created`, DROP INDEX `IDX_word_search_duel_created`, DROP COLUMN `guestSeenAt`, DROP COLUMN `hostSeenAt`, DROP COLUMN `finishedAt`, DROP COLUMN `guestScore`, DROP COLUMN `hostScore`, DROP COLUMN `reason`, DROP COLUMN `winnerId`, DROP COLUMN `theme`",
        );
    }
}
