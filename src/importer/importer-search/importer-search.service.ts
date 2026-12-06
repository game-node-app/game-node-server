import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { GameExternalGame } from "../../game/external-game/entity/game-external-game.entity";
import { Game } from "../../game/game-repository/entities/game.entity";
import { normalizeGameSearchQuery } from "../../search/search.service";

/** Keeps the IN list small enough to stay a primary-key range scan. */
const GAME_IDS_PER_QUERY = 1000;

@Injectable()
export class ImporterSearchService {
    constructor(
        @InjectRepository(Game)
        private readonly gameRepository: Repository<Game>,
    ) {}

    /**
     * Matches the catalog title and alternative names, like library search. Provider
     * mappings can have no name (e.g. Epic namespaces), and clients render the game name.
     */
    public async search<T extends GameExternalGame>(
        items: T[],
        query: string,
    ): Promise<T[]> {
        const normalized = normalizeGameSearchQuery(query);
        if (!normalized || items.length === 0) return [];

        const gameIds = [...new Set(items.map((item) => item.gameId))];
        const matched = new Set<number>();
        // shortcut: LIKE scans the user's queue; revisit if a queue passes ~20k games or p95 exceeds 150 ms.
        for (
            let offset = 0;
            offset < gameIds.length;
            offset += GAME_IDS_PER_QUERY
        ) {
            const rows = await this.gameRepository
                .createQueryBuilder("game")
                .select("game.id", "id")
                .leftJoin("game.alternativeNames", "alias")
                .where("game.id IN (:...gameIds)", {
                    gameIds: gameIds.slice(offset, offset + GAME_IDS_PER_QUERY),
                })
                .andWhere(
                    "(game.searchName LIKE :needle OR alias.searchName LIKE :needle)",
                    { needle: `%${normalized}%` },
                )
                .distinct(true)
                .getRawMany<{ id: number | string }>();
            for (const row of rows) matched.add(Number(row.id));
        }

        return items.filter((item) => matched.has(item.gameId));
    }
}
