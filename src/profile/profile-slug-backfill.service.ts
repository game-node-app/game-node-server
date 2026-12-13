import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import { isReservedProfileSlug, toProfileSlug } from "./profile-slug";
import { isDuplicateProfileKeyError } from "./profile-errors";

/** Paged by userId in this batch size; rows that can never have an address must not block the rest. */
const BATCH_SIZE = 200;

/**
 * Fills addresses for profiles the API created while old replicas were still serving after the
 * AddProfileSlug migration ran: the same rule as its backfill, applied later.
 */
@Injectable()
export class ProfileSlugBackfillService {
    constructor(private readonly dataSource: DataSource) {}

    /** Idempotent and safe with several replicas at once; returns how many addresses it filled. */
    async fillMissingSlugs(): Promise<number> {
        let filled = 0;
        let after = "";
        for (;;) {
            const rows: Array<{ userId: string; username: string }> =
                await this.dataSource.query(
                    `SELECT \`userId\`, \`username\` FROM \`profile\`
                     WHERE \`slug\` IS NULL AND \`userId\` > ?
                     ORDER BY \`userId\` ASC LIMIT ?`,
                    [after, BATCH_SIZE],
                );
            for (const row of rows) {
                after = row.userId;
                const base = toProfileSlug(row.username);
                if (base === null || isReservedProfileSlug(base)) continue;
                // Same candidate sequence as the migration: base, base-2, base-3, ...
                for (let suffix = 1; ; suffix++) {
                    const slug = suffix === 1 ? base : `${base}-${suffix}`;
                    try {
                        const result = await this.dataSource.query(
                            // Explicitly writing updatedAt to its own value keeps it unchanged.
                            `UPDATE \`profile\` SET \`slug\` = ?, \`updatedAt\` = \`updatedAt\`
                             WHERE \`userId\` = ? AND \`username\` = ? AND \`slug\` IS NULL`,
                            [slug, row.userId, row.username],
                        );
                        // 0 when another replica filled it first.
                        if (result.affectedRows === 1) filled++;
                        break;
                    } catch (error) {
                        // Another profile owns this address: try the next suffix.
                        if (!isDuplicateProfileKeyError(error)) throw error;
                    }
                }
            }
            if (rows.length < BATCH_SIZE) break;
        }
        return filled;
    }
}
