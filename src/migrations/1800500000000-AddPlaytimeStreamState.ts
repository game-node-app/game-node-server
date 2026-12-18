import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddPlaytimeStreamState1800500000000 implements MigrationInterface {
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "CREATE TABLE `user_playtime_stream_state` (`id` int NOT NULL AUTO_INCREMENT, `profileUserId` varchar(255) NOT NULL, `source` varchar(255) NOT NULL, `streamKey` varchar(255) NOT NULL, `gameId` bigint NOT NULL, `platformId` bigint NOT NULL, `totalPlaytimeSeconds` int NOT NULL DEFAULT '0', `firstPlayedDate` datetime DEFAULT NULL, `lastPlayedDate` datetime DEFAULT NULL, `updatedAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6), PRIMARY KEY (`id`), UNIQUE KEY `UQ_playtime_stream_identity` (`profileUserId`, `source`, `streamKey`), KEY `IDX_playtime_stream_user_source` (`profileUserId`, `source`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
        );
        await runner.query(
            "CREATE TABLE `user_playtime_stream_alias` (`id` int NOT NULL AUTO_INCREMENT, `streamId` int NOT NULL, `platformId` bigint NOT NULL, `aliasKey` varchar(255) NOT NULL, `totalPlaytimeSeconds` int NOT NULL DEFAULT '0', `checkpointPlaytimeSeconds` int NOT NULL DEFAULT '0', `firstPlayedDate` datetime DEFAULT NULL, `lastPlayedDate` datetime DEFAULT NULL, `updatedAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6), PRIMARY KEY (`id`), UNIQUE KEY `UQ_playtime_stream_alias_identity` (`streamId`, `aliasKey`), KEY `IDX_playtime_stream_alias_stream_platform` (`streamId`, `platformId`), CONSTRAINT `FK_playtime_stream_alias_stream` FOREIGN KEY (`streamId`) REFERENCES `user_playtime_stream_state` (`id`) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE `user_playtime_stream_alias`");
        await runner.query("DROP TABLE `user_playtime_stream_state`");
    }
}
