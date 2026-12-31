/**
 * An in-memory stand-in for the data source of a duel service, for tests and
 * local previews without a database.
 */
import type { DataSource, EntityTarget } from "typeorm";
import type { DuelRow } from "../../src/duel/duel-store";

export const createMemoryDataSource = <Match extends { createdAt: number }>(
    entity: EntityTarget<unknown>,
    others: { find: () => Promise<unknown[]> } = { find: async () => [] },
) => {
    type Row = DuelRow<Match>;
    const rows = new Map<string, Row>();
    const copy = <T>(value: T) => structuredClone(value);
    const findOne = async ({ where }: { where: { id: string } }) => {
        const row = rows.get(where.id);
        return row ? copy(row) : null;
    };
    const duels = {
        findOne,
        findOneBy: (where: { id: string }) => findOne({ where }),
        // "The duels of a player in these states", newest first.
        find: async ({
            where,
            take,
        }: {
            where: {
                hostId?: string;
                guestId?: string;
                status: { value: string[] };
            }[];
            take?: number;
        }) =>
            [...rows.values()]
                .filter((row) =>
                    where.some(
                        (clause) =>
                            clause.status.value.includes(row.status) &&
                            (clause.hostId ?? clause.guestId) ===
                                (clause.hostId ? row.hostId : row.guestId),
                    ),
                )
                .sort((a, b) => b.match.createdAt - a.match.createdAt)
                .slice(0, take)
                .map(copy),
        insert: async (row: Row) => {
            rows.set(row.id, copy(row));
        },
        save: async (row: Row) => {
            rows.set(row.id, copy(row));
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
            const result = queue.then(() => work(manager));
            queue = result.catch(() => {});
            return result;
        },
    };
    return {
        dataSource: dataSource as unknown as DataSource,
        /** The stored match, which no player sees whole. */
        matchOf: (id: string) => rows.get(id)?.match,
    };
};
