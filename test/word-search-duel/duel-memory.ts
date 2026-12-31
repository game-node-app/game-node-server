/**
 * The duel service over an in-memory store, for tests and local previews
 * without a database.
 */
import type { DailyPoolService } from "../../src/daily/daily-pool.service";
import type { DuelMatch } from "../../src/word-search-duel/duel-rules";
import { WordSearchDuel } from "../../src/word-search-duel/entity/word-search-duel.entity";
import { WordSearchDuelService } from "../../src/word-search-duel/word-search-duel.service";
import { createMemoryDataSource } from "../duel/memory-data-source";

export const createMemoryDuelService = (
    titles: { gameId: number; name: string; genre: string | null }[],
    covers: { url: string; game: { id: number } }[] = [],
) => {
    const { dataSource, matchOf, rowOf, stats } = createMemoryDataSource<DuelMatch>(
        WordSearchDuel,
        { find: async () => covers },
    );
    const service = new WordSearchDuelService(dataSource, {
        wordSearchCandidates: async () => titles,
    } as unknown as DailyPoolService);
    return Object.assign(service, { matchOf, rowOf, stats });
};
