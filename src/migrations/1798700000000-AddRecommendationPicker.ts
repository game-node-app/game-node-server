import type { MigrationInterface, QueryRunner } from "typeorm";

/** Persisted "not now" of the "What to play?" picker: hides a library game from it for 30 days. */
export class AddRecommendationPicker1798700000000
    implements MigrationInterface
{
    name = "AddRecommendationPicker1798700000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE TABLE `picker_snooze` (`userId` varchar(36) NOT NULL, `gameId` bigint NOT NULL, `snoozedUntil` datetime NOT NULL, `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6), PRIMARY KEY (`userId`, `gameId`)) ENGINE=InnoDB",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE `picker_snooze`");
    }
}
