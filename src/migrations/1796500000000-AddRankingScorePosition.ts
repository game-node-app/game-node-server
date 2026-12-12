import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Stores each prepared game's final ranking position so reads walk `(rankingKey, position)` in
 * order instead of joining and sorting every prepared game. Replaces the score index, which only
 * game reads used.
 */
export class AddRankingScorePosition1796500000000
    implements MigrationInterface
{
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `ranking_score` ADD `position` int unsigned NULL, ADD KEY `IDX_ranking_score_position` (`rankingKey`, `position`), DROP KEY `IDX_ranking_score_order`",
        );
        // Positions for the keys already published, so reads stay ordered until the next refresh.
        await runner.query(
            `UPDATE ranking_score rs JOIN (
                SELECT prepared.rankingKey, prepared.targetId, ROW_NUMBER() OVER (
                    PARTITION BY prepared.rankingKey
                    ORDER BY prepared.score DESC, COALESCE(g.aggregatedRatingCount, 0) DESC, g.firstReleaseDate DESC, g.id ASC
                ) AS position
                FROM ranking_score prepared JOIN game g ON g.statisticsTargetId = prepared.targetId
                WHERE prepared.rankingKey LIKE 'game:%'
            ) ranked ON ranked.rankingKey = rs.rankingKey AND ranked.targetId = rs.targetId
            SET rs.position = ranked.position`,
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query(
            "ALTER TABLE `ranking_score` ADD KEY `IDX_ranking_score_order` (`rankingKey`, `score`, `targetId`), DROP KEY `IDX_ranking_score_position`, DROP COLUMN `position`",
        );
    }
}
