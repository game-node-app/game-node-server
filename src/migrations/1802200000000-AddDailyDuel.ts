import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddDailyDuel1802200000000 implements MigrationInterface {
    name = "AddDailyDuel1802200000000";

    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "CREATE TABLE IF NOT EXISTS `daily_duel` (`id` varchar(36) NOT NULL, `hostId` varchar(36) NOT NULL, `guestId` varchar(36) NULL, `status` varchar(12) NOT NULL, `mode` varchar(16) NOT NULL, `winnerId` varchar(36) NULL, `reason` varchar(16) NULL, `hostScore` smallint unsigned NULL, `guestScore` smallint unsigned NULL, `finishedAt` datetime(6) NULL, `hostSeenAt` bigint NULL, `guestSeenAt` bigint NULL, `match` json NOT NULL, `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6), `updatedAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6), PRIMARY KEY (`id`), INDEX `IDX_daily_duel_host_status_created` (`hostId`, `status`, `createdAt`), INDEX `IDX_daily_duel_guest_status_created` (`guestId`, `status`, `createdAt`), INDEX `IDX_daily_duel_status_created` (`status`, `createdAt`), INDEX `IDX_daily_duel_created` (`createdAt`), CONSTRAINT `FK_daily_duel_host` FOREIGN KEY (`hostId`) REFERENCES `profile` (`userId`) ON DELETE CASCADE, CONSTRAINT `FK_daily_duel_guest` FOREIGN KEY (`guestId`) REFERENCES `profile` (`userId`) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE `daily_duel`");
    }
}
