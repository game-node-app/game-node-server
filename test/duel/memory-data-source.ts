/**
 * An in-memory stand-in for the data source of a duel service, for tests and
 * local previews without a database.
 */
import type { DataSource, EntityTarget } from "typeorm";
import type { DuelRow } from "../../src/duel/duel-store";

type WhereValue = string | { _type?: string; value?: unknown };

const matchesValue = (actual: unknown, expected: WhereValue): boolean => {
    if (expected && typeof expected === "object" && "value" in expected) {
        if (expected._type === "in" && Array.isArray(expected.value))
            return expected.value.includes(actual);
        if (expected._type === "lessThan" && expected.value instanceof Date)
            return actual instanceof Date && actual < expected.value;
        if (Array.isArray(expected.value))
            return expected.value.includes(actual);
    }
    return actual === expected;
};

const matchesClause = (
    row: Record<string, unknown>,
    clause: Record<string, WhereValue>,
) =>
    Object.entries(clause).every(([key, value]) =>
        matchesValue(row[key], value),
    );

export const createMemoryDataSource = <Match extends { createdAt: number }>(
    entity: EntityTarget<unknown>,
    others: { find: () => Promise<unknown[]> } = { find: async () => [] },
) => {
    type Row = DuelRow<Match> & Record<string, unknown>;
    const rows = new Map<string, Row>();
    const stats = {
        transactions: 0,
        saves: 0,
        seenUpdates: 0,
        historyMatchReads: 0,
    };
    const copy = <T>(value: T) => structuredClone(value);
    const project = (row: Row, select?: Record<string, boolean>) => {
        if (!select) return copy(row);
        const picked: Record<string, unknown> = {};
        for (const [key, include] of Object.entries(select))
            if (include) picked[key] = copy(row[key]);
        return picked as Row;
    };
    const findOne = async ({ where }: { where: { id: string } }) => {
        const row = rows.get(where.id);
        return row ? copy(row) : null;
    };
    const duels = {
        findOne,
        findOneBy: (where: { id: string }) => findOne({ where }),
        find: async ({
            where,
            select,
            take,
        }: {
            where:
                | Record<string, WhereValue>
                | Record<string, WhereValue>[];
            select?: Record<string, boolean>;
            take?: number;
        }) => {
            const clauses = Array.isArray(where) ? where : [where];
            const matched = [...rows.values()]
                .filter((row) =>
                    clauses.some((clause) => matchesClause(row, clause)),
                )
                .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
                .slice(0, take);
            if (!select || select.match) stats.historyMatchReads += matched.length;
            return matched.map((row) => project(row, select));
        },
        insert: async (row: Row) => {
            rows.set(row.id, {
                ...copy(row),
                createdAt: row.createdAt ?? new Date(row.match.createdAt),
            });
        },
        save: async (row: Row) => {
            stats.saves += 1;
            const existing = rows.get(row.id);
            rows.set(row.id, {
                ...copy(row),
                createdAt:
                    row.createdAt ??
                    existing?.createdAt ??
                    new Date(row.match.createdAt),
            });
        },
        delete: async (ids: string[]) => {
            for (const id of ids) rows.delete(id);
        },
        createQueryBuilder: () => {
            let patch: Record<string, number> = {};
            let id = "";
            let statuses: string[] = [];
            let now = 0;
            const builder = {
                update: () => builder,
                set: (values: Record<string, number>) => {
                    patch = values;
                    return builder;
                },
                where: (_sql: string, params: { id: string }) => {
                    id = params.id;
                    return builder;
                },
                andWhere: (
                    _sql: string,
                    params: { statuses?: string[]; now?: number },
                ) => {
                    if (params.statuses) statuses = params.statuses;
                    if (params.now !== undefined) now = params.now;
                    return builder;
                },
                execute: async () => {
                    const row = rows.get(id);
                    if (!row || !statuses.includes(row.status)) return;
                    for (const [col, val] of Object.entries(patch)) {
                        const prev = row[col] as number | null | undefined;
                        if (prev === null || prev === undefined || prev < now) {
                            row[col] = val;
                            stats.seenUpdates += 1;
                        }
                    }
                },
            };
            return builder;
        },
    };
    const manager = {
        query: async () => [],
        getRepository: (target: unknown) =>
            target === entity ? duels : others,
    };
    // One transaction at a time stands in for the row locks.
    let queue: Promise<unknown> = Promise.resolve();
    const dataSource = {
        ...manager,
        transaction: <T>(work: (m: typeof manager) => Promise<T>) => {
            stats.transactions += 1;
            const result = queue.then(() => work(manager));
            queue = result.catch(() => {});
            return result;
        },
    };
    return {
        dataSource: dataSource as unknown as DataSource,
        /** The stored match, which no player sees whole. */
        matchOf: (id: string) => rows.get(id)?.match,
        rowOf: (id: string) => rows.get(id),
        stats,
    };
};
