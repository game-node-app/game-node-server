import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Account-level onboarding state (web + mobile) and its inaugural milestone.
 *
 * The achievement uses the `manual` metric on purpose: the progress evaluator never computes it, so a
 * backfill can never hand it to existing users. Only POST /v1/onboarding/complete grants tier 1.
 */
const MILESTONE_ID = "first-shelf";
/** AchievementCategory.COLLECTIONS. */
const COLLECTIONS_CATEGORY = 0;

export class AddUserOnboarding1800100000000 implements MigrationInterface {
    name = "AddUserOnboarding1800100000000";

    public async up(runner: QueryRunner): Promise<void> {
        await runner.query(`CREATE TABLE IF NOT EXISTS \`user_onboarding\` (
            \`profileUserId\` varchar(36) NOT NULL,
            \`status\` varchar(16) NOT NULL DEFAULT 'not_started',
            \`step\` varchar(16) NOT NULL DEFAULT 'welcome',
            \`focusModes\` json NOT NULL,
            \`completedAt\` datetime NULL DEFAULT NULL,
            \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
            PRIMARY KEY (\`profileUserId\`),
            CONSTRAINT \`FK_user_onboarding_profile\` FOREIGN KEY (\`profileUserId\`) REFERENCES \`profile\` (\`userId\`) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

        const seededAt = new Date();
        // CREATE TABLE above committed implicitly, so TypeORM's transaction is already gone and
        // runner.startTransaction() here would only issue a SAVEPOINT. Explicit statements make
        // the definition and its tier all-or-nothing: a failed tier insert leaves no definition
        // for a rerun to mistake for one an editor owns. The COMMIT TypeORM sends later is a no-op.
        await runner.query("START TRANSACTION");
        try {
            // IGNORE: an editor may already own this id, and a failure here would block the deploy.
            const inserted = await runner.query(
                "INSERT IGNORE INTO achievement_definition (id, name, description, category, metric, criteria, icon, isHidden, status, publishedAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'manual', '{}', ?, 0, 'published', ?, ?, ?)",
                [
                    MILESTONE_ID,
                    "First Shelf",
                    "Start your shelf with 5 games.",
                    COLLECTIONS_CATEGORY,
                    JSON.stringify({ kind: "glyph", name: "book" }),
                    seededAt,
                    seededAt,
                    seededAt,
                ],
            );
            // INSERT IGNORE keeps a retry idempotent; the unique (definitionId, level) key does the work.
            if (inserted.affectedRows === 1) {
                await runner.query(
                    "INSERT IGNORE INTO achievement_tier (definitionId, level, threshold, expReward) VALUES (?, 1, 1, 150)",
                    [MILESTONE_ID],
                );
            }
            await runner.query("COMMIT");
        } catch (error) {
            await runner.query("ROLLBACK");
            throw error;
        }
    }

    public async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE IF EXISTS `user_onboarding`");
        // Keep the achievement when someone already earned it: obtained_achievement cascades.
        await runner.query(
            "DELETE FROM achievement_definition WHERE id = ? AND NOT EXISTS (SELECT 1 FROM obtained_achievement WHERE achievementId = ?)",
            [MILESTONE_ID, MILESTONE_ID],
        );
    }
}
