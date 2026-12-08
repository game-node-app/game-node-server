import { Logger } from "@nestjs/common";
import { DataSource } from "typeorm";
import type { MysqlDriver } from "typeorm/driver/mysql/MysqlDriver";

/**
 * API-role SELECTs peaked at 2.3s on 2026-11-29 (slow log), and only under a ranking cache stampede.
 * Backups (mysqldump) and the Manticore indexer run SELECTs past 2 minutes, so this is set per API
 * session, never globally.
 */
export const API_MAX_SELECT_MS = 5_000;

/** Parses DB_POOL_SIZE into a positive integer for TypeORM's mysql2 connectionLimit, or undefined for the driver default. */
export function parseDbPoolSize(value: string | undefined): number | undefined {
    const trimmed = value?.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error(
            `Invalid DB_POOL_SIZE "${value}", expected a positive integer`,
        );
    }
    return parsed;
}

const logger = new Logger("LimitSelectTime");

/** MySQL aborts read-only SELECTs on this pool's connections after `ms` (ER_QUERY_TIMEOUT). */
export function limitSelectTime(dataSource: DataSource, ms: number) {
    const pool = (dataSource.driver as MysqlDriver).pool;
    const limited = new WeakSet<object>();
    // "acquire" also reaches the connection TypeORM opened before this listener existed.
    // Commands queue per connection, so the SET runs before the caller's first query.
    pool.on("acquire", (connection: any) => {
        if (limited.has(connection)) return;
        limited.add(connection);
        connection.query(
            `SET SESSION max_execution_time = ${ms}`,
            (error: Error | null) => {
                if (!error) return;
                limited.delete(connection);
                logger.warn(`Could not limit SELECT time: ${error.message}`);
            },
        );
    });
}
