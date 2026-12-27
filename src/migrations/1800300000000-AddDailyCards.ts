import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddDailyCards1800300000000 implements MigrationInterface {
    name = "AddDailyCards1800300000000";

    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "CREATE TABLE IF NOT EXISTS `daily_card_play` (`date` date NOT NULL, `userId` varchar(36) NOT NULL, `cardId` int NOT NULL, `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6), PRIMARY KEY (`date`, `userId`), CONSTRAINT `FK_daily_card_play_profile` FOREIGN KEY (`userId`) REFERENCES `profile` (`userId`) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
        );
        await runner.query(
            "CREATE TABLE IF NOT EXISTS `daily_card_vote` (`date` date NOT NULL, `userId` varchar(36) NOT NULL, `lowCardId` int NOT NULL, `highCardId` int NOT NULL, `winnerCardId` int NOT NULL, PRIMARY KEY (`date`, `userId`, `lowCardId`, `highCardId`), CONSTRAINT `FK_daily_card_vote_profile` FOREIGN KEY (`userId`) REFERENCES `profile` (`userId`) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE `daily_card_vote`");
        await runner.query("DROP TABLE `daily_card_play`");
    }
}
