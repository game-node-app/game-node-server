import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Public profile addresses (`gamenode.app/:slug`). Existing profiles are backfilled from their
 * username, oldest profile first so it keeps the plain address; duplicates get `-2`, `-3`, ...
 *
 * MySQL commits DDL implicitly, so every step checks information_schema first and a rerun after a
 * failure at any point skips what already succeeded.
 */

const TABLE = "profile";
const INDEX = "IDX_profile_slug";
const BATCH_SIZE = 500;

/**
 * Copied from `profile-slug.ts`: a migration keeps its own copy so it keeps meaning the same thing
 * after the live helper changes.
 */
const RESERVED_SLUGS = new Set([
    "404",
    "500",
    "503",
    "about",
    "achievements",
    "activity",
    "admin",
    "api",
    "auth",
    "awards",
    "blog",
    "captures",
    "company",
    "connections",
    "daily",
    "explore",
    "favicon",
    "feats",
    "font",
    "franchise",
    "game",
    "games",
    "guild",
    "help",
    "home",
    "icons",
    "img",
    "importer",
    "index",
    "invite",
    "library",
    "login",
    "logout",
    "m",
    "mcp",
    "me",
    "notifications",
    "oauth",
    "posts",
    "preferences",
    "premium",
    "privacy",
    "profile",
    "recap",
    "robots",
    "search",
    "settings",
    "signin",
    "signup",
    "sitemap",
    "static",
    "support",
    "supporter",
    "tos",
    "user",
    "users",
    "web",
    "wizard",
    "wrapped",
    "www",
    "_next",
    "en",
    "pt",
    "pt-br",
    "gamenode",
    "null",
    "undefined",
]);

const toSlug = (username: string): string | null => {
    const slug = username
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "");

    return slug.length > 0 ? slug : null;
};

const hasColumn = async (runner: QueryRunner): Promise<boolean> =>
    (
        await runner.query(
            `SELECT 1 FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'slug'
             LIMIT 1`,
            [TABLE],
        )
    ).length > 0;

const hasIndex = async (runner: QueryRunner): Promise<boolean> =>
    (
        await runner.query(
            `SELECT 1 FROM information_schema.STATISTICS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?
             LIMIT 1`,
            [TABLE, INDEX],
        )
    ).length > 0;

const addColumn = async (runner: QueryRunner): Promise<void> => {
    if (await hasColumn(runner)) return;
    // Wider than the username: NFKD expansion and the `-2` suffix can outgrow its 20 characters.
    await runner.query(
        `ALTER TABLE \`${TABLE}\` ADD \`slug\` varchar(255) DEFAULT NULL`,
    );
};

/**
 * Addresses already assigned are kept, so a rerun after a partial backfill only fills the rest.
 * The row set never changes, which keeps the keyset-free pagination stable across the updates.
 */
const backfill = async (runner: QueryRunner): Promise<void> => {
    if (!(await hasColumn(runner))) return;

    const used = new Set<string>(
        (
            await runner.query(
                `SELECT \`slug\` FROM \`${TABLE}\` WHERE \`slug\` IS NOT NULL`,
            )
        ).map((row: { slug: string }) => row.slug),
    );

    let offset = 0;
    while (true) {
        const rows: Array<{ userId: string; username: string; slug: string }> =
            await runner.query(
                `SELECT \`userId\`, \`username\`, \`slug\` FROM \`${TABLE}\`
                 ORDER BY \`createdAt\` ASC, \`userId\` ASC
                 LIMIT ? OFFSET ?`,
                [BATCH_SIZE, offset],
            );
        for (const row of rows) {
            if (row.slug !== null) continue;
            const base = toSlug(row.username);
            if (base === null || RESERVED_SLUGS.has(base)) continue;
            let slug = base;
            for (let suffix = 2; used.has(slug); suffix++) {
                slug = `${base}-${suffix}`;
            }
            used.add(slug);
            await runner.query(
                `UPDATE \`${TABLE}\` SET \`slug\` = ?, \`updatedAt\` = \`updatedAt\`
                 WHERE \`userId\` = ?`,
                [slug, row.userId],
            );
        }
        if (rows.length < BATCH_SIZE) break;
        offset += rows.length;
    }
};

const addIndex = async (runner: QueryRunner): Promise<void> => {
    if (await hasIndex(runner)) return;
    await runner.query(
        `CREATE UNIQUE INDEX \`${INDEX}\` ON \`${TABLE}\` (\`slug\`)`,
    );
};

export class AddProfileSlug1800000000000 implements MigrationInterface {
    name = "AddProfileSlug1800000000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await addColumn(queryRunner);
        await backfill(queryRunner);
        await addIndex(queryRunner);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner)) {
            await queryRunner.query(
                `ALTER TABLE \`${TABLE}\` DROP INDEX \`${INDEX}\``,
            );
        }
        if (await hasColumn(queryRunner)) {
            await queryRunner.query(
                `ALTER TABLE \`${TABLE}\` DROP COLUMN \`slug\``,
            );
        }
    }
}
