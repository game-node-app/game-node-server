import { Injectable, Logger } from "@nestjs/common";
import { DataSource, In } from "typeorm";
import {
    normalizeGameSearchQuery,
    SearchService,
} from "../../search/search.service";
import type { SearchGameDto } from "../../search/dto/game-search-response.dto";
import { EGameExternalGameCategory } from "../game-repository/game-repository.constants";
import { getGameCategoryName } from "../game-repository/game-repository.utils";
import { Game } from "../game-repository/entities/game.entity";
import { GameExternalGame } from "./entity/game-external-game.entity";
import { UnmappedExternalGameDto } from "./dto/find-unmapped-external-games.dto";
import { storeUrl } from "./external-game.utils";

export type UnmappedCandidateMatch =
    | "title"
    | "alternative_title"
    | "fuzzy_title"
    | "library_overlap";

export interface UnmappedCandidateMapping {
    category: string;
    sourceId: string;
    storeUrl: string | null;
    origin: string;
}

export interface UnmappedSuggestedGame {
    id: number;
    name: string;
    firstReleaseYear: number | null;
    category: string | null;
    match: UnmappedCandidateMatch;
    ownersOwning: number;
    ownerCount: number;
    platforms: string[];
    externalMappings: UnmappedCandidateMapping[];
}

export interface UnmappedEntryRef {
    id: number;
    sourceUid: string;
    category: string;
    name: string | null;
    platforms: string | null;
}

export interface UnmappedEntryContext {
    suggestedGames: UnmappedSuggestedGame[];
    siblingEntries: UnmappedEntryRef[];
    dismissedEntries: UnmappedEntryRef[];
}

/** A candidate before the catalog fields and mappings are attached. */
export interface UnmappedCandidateDraft {
    gameId: number;
    match: UnmappedCandidateMatch;
    ownersOwning: number;
}

const CANDIDATE_SEARCH_LIMIT = 10;
const MAX_SUGGESTED_GAMES = 5;
const MIN_OWNER_OVERLAP = 2;
// Owners are counted per entry; huge entries would make the grouped join scan the whole library.
const MAX_OVERLAP_OWNERS = 200;

const MATCH_RANK: Record<UnmappedCandidateMatch, number> = {
    title: 0,
    alternative_title: 1,
    library_overlap: 2,
    fuzzy_title: 3,
};

// Same expression as Game.searchName (migration 1795800000000); the queue has no normalized column.
const NORMALIZED_NAME_EXPRESSION =
    "TRIM(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(name, '[\\'‘’＇]', ''), '[\\\\p{P}\\\\p{S}]+', ' '), '\\\\s+', ' '))";

/**
 * Mirrors the SQL expression and adds case folding, so JS grouping matches the
 * utf8mb4_0900_ai_ci comparison. Edition suffixes stay part of the title on purpose.
 */
export function normalizeTitle(name: string | null | undefined): string {
    return normalizeGameSearchQuery(name ?? "").toLowerCase();
}

export function classifyTitleMatch(
    entryName: string,
    hitName: string,
    alternativeNames: readonly string[],
): UnmappedCandidateMatch {
    const target = normalizeTitle(entryName);
    if (normalizeTitle(hitName) === target) return "title";
    if (alternativeNames.some((name) => normalizeTitle(name) === target))
        return "alternative_title";
    return "fuzzy_title";
}

export function compareCandidates(
    a: UnmappedCandidateDraft,
    b: UnmappedCandidateDraft,
    ratingCounts: ReadonlyMap<number, number>,
): number {
    return (
        MATCH_RANK[a.match] - MATCH_RANK[b.match] ||
        b.ownersOwning - a.ownersOwning ||
        (ratingCounts.get(b.gameId) ?? 0) - (ratingCounts.get(a.gameId) ?? 0) ||
        a.gameId - b.gameId
    );
}

/** Merges drafts by game id, keeping the strongest match and the largest owner count. */
export function mergeCandidates(
    drafts: readonly UnmappedCandidateDraft[],
    ratingCounts: ReadonlyMap<number, number>,
): UnmappedCandidateDraft[] {
    const merged = new Map<number, UnmappedCandidateDraft>();
    for (const draft of drafts) {
        const existing = merged.get(draft.gameId);
        if (!existing) {
            merged.set(draft.gameId, { ...draft });
            continue;
        }
        existing.ownersOwning = Math.max(
            existing.ownersOwning,
            draft.ownersOwning,
        );
        if (MATCH_RANK[draft.match] < MATCH_RANK[existing.match])
            existing.match = draft.match;
    }
    return [...merged.values()].sort((a, b) =>
        compareCandidates(a, b, ratingCounts),
    );
}

interface OwnerOverlapRow {
    entryId: number;
    gameId: string;
    ownersOwning: string;
}

interface RelativeRow {
    id: number;
    sourceUid: string;
    category: number;
    name: string;
    platforms: string | null;
    isActive: number | boolean;
}

/** Read-only evidence that helps an admin agent map or dismiss an unmapped entry. */
@Injectable()
export class UnmappedMatchingService {
    private readonly logger = new Logger(UnmappedMatchingService.name);

    constructor(
        private readonly dataSource: DataSource,
        private readonly searchService: SearchService,
    ) {}

    /** One key for every given entry; empty lists when there is no name or evidence. */
    public async getEntryContexts(
        entries: readonly UnmappedExternalGameDto[],
    ): Promise<Map<number, UnmappedEntryContext>> {
        const contexts = new Map<number, UnmappedEntryContext>();
        for (const entry of entries)
            contexts.set(entry.id, {
                suggestedGames: [],
                siblingEntries: [],
                dismissedEntries: [],
            });

        const named = entries.filter(
            (entry) => normalizeTitle(entry.name) !== "",
        );
        const overlapping = entries.filter(
            (entry) =>
                entry.ownerCount >= MIN_OWNER_OVERLAP &&
                entry.ownerCount <= MAX_OVERLAP_OWNERS,
        );
        if (named.length === 0 && overlapping.length === 0) return contexts;

        const [hits, overlaps, relatives] = await Promise.all([
            Promise.all(
                named.map(
                    async (entry) =>
                        [entry.id, await this.searchTitles(entry)] as const,
                ),
            ),
            this.findOwnerOverlaps(overlapping),
            this.findRelatives(entries),
        ]);
        const hitsByEntry = new Map(hits);
        const alternativeNames = await this.findAlternativeNames(
            hits.flatMap(([, items]) => items.map((item) => item.id)),
        );

        const draftsByEntry = new Map<number, UnmappedCandidateDraft[]>();
        const addDraft = (entryId: number, draft: UnmappedCandidateDraft) => {
            const drafts = draftsByEntry.get(entryId) ?? [];
            drafts.push(draft);
            draftsByEntry.set(entryId, drafts);
        };
        for (const entry of named) {
            for (const hit of hitsByEntry.get(entry.id) ?? [])
                addDraft(entry.id, {
                    gameId: hit.id,
                    match: classifyTitleMatch(
                        entry.name ?? "",
                        hit.name,
                        alternativeNames.get(hit.id) ?? [],
                    ),
                    ownersOwning: 0,
                });
        }
        for (const [entryId, rows] of overlaps)
            for (const row of rows)
                addDraft(entryId, {
                    gameId: row.gameId,
                    match: "library_overlap",
                    ownersOwning: row.ownersOwning,
                });

        const gameIds = [
            ...new Set(
                [...draftsByEntry.values()].flat().map((draft) => draft.gameId),
            ),
        ];
        const [games, mappings, platforms] = await Promise.all([
            this.findGames(gameIds),
            this.findMappings(gameIds),
            this.findPlatforms(gameIds),
        ]);
        const ratingCounts = new Map(
            [...games].map(([id, game]) => [
                id,
                game.totalRatingCount ?? game.aggregatedRatingCount ?? 0,
            ]),
        );

        for (const entry of entries) {
            const context = contexts.get(entry.id)!;
            context.suggestedGames = mergeCandidates(
                draftsByEntry.get(entry.id) ?? [],
                ratingCounts,
            )
                .slice(0, MAX_SUGGESTED_GAMES)
                .flatMap((draft) => {
                    const game = games.get(draft.gameId);
                    // The search index can lag the catalog; skip ids without a row.
                    if (!game) return [];
                    return [
                        {
                            id: draft.gameId,
                            name: game.name,
                            firstReleaseYear: game.firstReleaseDate
                                ? new Date(
                                      game.firstReleaseDate,
                                  ).getUTCFullYear()
                                : null,
                            category:
                                getGameCategoryName(game.category) ?? null,
                            match: draft.match,
                            ownersOwning: draft.ownersOwning,
                            ownerCount: entry.ownerCount,
                            platforms: platforms.get(draft.gameId) ?? [],
                            externalMappings: mappings.get(draft.gameId) ?? [],
                        },
                    ];
                });
            const related = relatives.get(entry.id);
            if (related) {
                context.siblingEntries = related.siblingEntries;
                context.dismissedEntries = related.dismissedEntries;
            }
        }
        return contexts;
    }

    private async searchTitles(
        entry: UnmappedExternalGameDto,
    ): Promise<SearchGameDto[]> {
        try {
            const { data } = await this.searchService.searchGames({
                query: entry.name ?? "",
                limit: CANDIDATE_SEARCH_LIMIT,
            });
            return data.items;
        } catch (error) {
            // An unavailable search engine must not take the whole list down.
            this.logger.warn(
                `Catalog search failed for unmapped entry ${entry.id}: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
            return [];
        }
    }

    private async findAlternativeNames(gameIds: number[]) {
        const names = new Map<number, string[]>();
        if (gameIds.length === 0) return names;
        const rows: { gameId: string; name: string }[] =
            await this.dataSource.query(
                "SELECT gameId, name FROM game_alternative_name WHERE gameId IN (?) AND name IS NOT NULL",
                [gameIds],
            );
        for (const row of rows) {
            const gameId = Number(row.gameId);
            names.set(gameId, [...(names.get(gameId) ?? []), row.name]);
        }
        return names;
    }

    private async findGames(gameIds: number[]) {
        const games = new Map<number, Game>();
        if (gameIds.length === 0) return games;
        const rows = await this.dataSource.getRepository(Game).find({
            select: {
                id: true,
                name: true,
                category: true,
                firstReleaseDate: true,
                totalRatingCount: true,
                aggregatedRatingCount: true,
            },
            where: { id: In(gameIds) },
        });
        for (const row of rows) games.set(Number(row.id), row);
        return games;
    }

    /** One grouped query for the catalog platform names of every candidate on the page. */
    private async findPlatforms(gameIds: number[]) {
        const platforms = new Map<number, string[]>();
        if (gameIds.length === 0) return platforms;
        const rows: { gameId: number | string; name: string }[] =
            await this.dataSource.query(
                `SELECT link.gameId AS gameId, platform.name AS name
                FROM game_platform_games_game link
                INNER JOIN game_platform platform ON platform.id = link.gamePlatformId
                WHERE link.gameId IN (?)
                ORDER BY link.gameId, platform.name`,
                [gameIds],
            );
        for (const row of rows) {
            const gameId = Number(row.gameId);
            platforms.set(gameId, [...(platforms.get(gameId) ?? []), row.name]);
        }
        return platforms;
    }

    private async findMappings(gameIds: number[]) {
        const mappings = new Map<number, UnmappedCandidateMapping[]>();
        if (gameIds.length === 0) return mappings;
        const rows = await this.dataSource
            .getRepository(GameExternalGame)
            .find({
                select: {
                    gameId: true,
                    category: true,
                    uid: true,
                    url: true,
                    origin: true,
                },
                where: { gameId: In(gameIds) },
                order: { category: "ASC", uid: "ASC" },
            });
        for (const row of rows) {
            if (!row.category) continue;
            const gameId = Number(row.gameId);
            const list = mappings.get(gameId) ?? [];
            list.push({
                category: EGameExternalGameCategory[row.category],
                sourceId: row.uid,
                storeUrl: row.url || storeUrl(row.category, row.uid),
                origin: row.origin,
            });
            mappings.set(gameId, list);
        }
        return mappings;
    }

    /** One grouped query for the page: users owning both the entry and a catalog game. */
    private async findOwnerOverlaps(
        entries: readonly UnmappedExternalGameDto[],
    ) {
        const overlaps = new Map<
            number,
            { gameId: number; ownersOwning: number }[]
        >();
        if (entries.length === 0) return overlaps;
        const rows: OwnerOverlapRow[] = await this.dataSource.query(
            `SELECT owner.unmappedExternalGameId AS entryId, entry.gameId AS gameId,
                COUNT(DISTINCT entry.libraryUserId) AS ownersOwning
            FROM unmapped_external_game_owner owner
            INNER JOIN collection_entry entry ON entry.libraryUserId = owner.userId
            WHERE owner.unmappedExternalGameId IN (?)
            GROUP BY owner.unmappedExternalGameId, entry.gameId
            HAVING COUNT(DISTINCT entry.libraryUserId) >= ${MIN_OWNER_OVERLAP}`,
            [entries.map((entry) => entry.id)],
        );
        for (const row of rows) {
            const list = overlaps.get(row.entryId) ?? [];
            list.push({
                gameId: Number(row.gameId),
                ownersOwning: Number(row.ownersOwning),
            });
            overlaps.set(row.entryId, list);
        }
        return overlaps;
    }

    /** One normalized-name query for the page, split into active siblings and dismissed entries. */
    private async findRelatives(entries: readonly UnmappedExternalGameDto[]) {
        const relatives = new Map<
            number,
            {
                siblingEntries: UnmappedEntryRef[];
                dismissedEntries: UnmappedEntryRef[];
            }
        >();
        const entriesByName = new Map<string, UnmappedExternalGameDto[]>();
        for (const entry of entries) {
            const name = normalizeTitle(entry.name);
            if (!name) continue;
            relatives.set(entry.id, {
                siblingEntries: [],
                dismissedEntries: [],
            });
            entriesByName.set(name, [
                ...(entriesByName.get(name) ?? []),
                entry,
            ]);
        }
        if (entriesByName.size === 0) return relatives;

        const rows: RelativeRow[] = await this.dataSource.query(
            `SELECT id, sourceUid, category, name, platforms, isActive
            FROM unmapped_external_game
            WHERE name IS NOT NULL
                AND ${NORMALIZED_NAME_EXPRESSION} IN (?)
                AND id NOT IN (?)
            ORDER BY id`,
            [[...entriesByName.keys()], entries.map((entry) => entry.id)],
        );
        for (const row of rows) {
            const ref: UnmappedEntryRef = {
                id: row.id,
                sourceUid: row.sourceUid,
                category: EGameExternalGameCategory[row.category],
                name: row.name,
                platforms: row.platforms ?? null,
            };
            // The SQL comparison is case/accent-insensitive; regroup under the JS normalization.
            for (const entry of entriesByName.get(normalizeTitle(row.name)) ??
                []) {
                const target = relatives.get(entry.id)!;
                if (!row.isActive) target.dismissedEntries.push(ref);
                else if (row.category !== entry.category)
                    target.siblingEntries.push(ref);
            }
        }
        return relatives;
    }
}
