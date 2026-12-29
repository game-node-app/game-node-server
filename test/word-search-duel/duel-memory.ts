/**
 * The duel service over an in-memory store, for tests and local previews
 * without a database.
 */
import type { DataSource } from "typeorm";
import type { DailyPoolService } from "../../src/daily/daily-pool.service";
import { WordSearchDuel } from "../../src/word-search-duel/entity/word-search-duel.entity";
import { WordSearchDuelService } from "../../src/word-search-duel/word-search-duel.service";

export const createMemoryDuelService = (
    titles: { gameId: number; name: string; genre: string | null }[],
    covers: { url: string; game: { id: number } }[] = [],
) => {
    const rows = new Map<string, WordSearchDuel>();
    const copy = <T>(value: T) => structuredClone(value);
    const duels = {
        findOne: async ({ where }: { where: { id: string } }) => {
            const row = rows.get(where.id);
            return row ? copy(row) : null;
        },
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
        insert: async (row: WordSearchDuel) => {
            rows.set(row.id, copy(row));
        },
        save: async (row: WordSearchDuel) => {
            rows.set(row.id, copy(row));
        },
    };
    const manager = {
        query: async () => [],
        getRepository: (entity: unknown) =>
            entity === WordSearchDuel ? duels : { find: async () => covers },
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
    const service = new WordSearchDuelService(
        dataSource as unknown as DataSource,
        {
            wordSearchCandidates: async () => titles,
        } as unknown as DailyPoolService,
    );
    /** The stored match, which no player sees whole. */
    const matchOf = (id: string) => rows.get(id)?.match;
    return Object.assign(service, { matchOf });
};
