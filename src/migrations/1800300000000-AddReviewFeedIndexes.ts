import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Serves the reviews feed's keyset pagination ordered by `createdAt`, `id`,
 * including the rating-filtered feed (`rating` range then newest first).
 */
export class AddReviewFeedIndexes1800300000000 implements MigrationInterface {
    name = "AddReviewFeedIndexes1800300000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE INDEX `IDX_review_created_id` ON `review` (`createdAt`, `id`)",
        );
        await queryRunner.query(
            "CREATE INDEX `IDX_review_rating_created_id` ON `review` (`rating`, `createdAt`, `id`)",
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "DROP INDEX `IDX_review_rating_created_id` ON `review`",
        );
        await queryRunner.query(
            "DROP INDEX `IDX_review_created_id` ON `review`",
        );
    }
}
