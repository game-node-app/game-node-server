import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";
import { CollectionEntry } from "../../collections/collections-entries/entities/collection-entry.entity";
import { CollectionEntryStatus } from "../../collections/collections-entries/collections-entries.constants";
import { Game } from "../../game/game-repository/entities/game.entity";
import { GameTimeToBeat } from "../../guild/entities/game-time-to-beat.entity";
import { PickerSnooze } from "./entities/picker-snooze.entity";
import {
    PickerFiltersDto,
    PickerMood,
    PickerPlaytime,
    PickerStatus,
} from "./dto/picker-filters.dto";
import {
    PickerDailyItemDto,
    PickerDailyKind,
    PickerDailyResponseDto,
    PickerDrawResponseDto,
    PickerDuelResponseDto,
    PickerItemDto,
    PickerOptionsResponseDto,
    PickerReasonDto,
    PickerReasonType,
    PickerSuggestionDto,
} from "./dto/picker-response.dto";
import {
    createSeededRandom,
    fitsPlaytime,
    hashSeed,
    longestQueuedIndexes,
    PICKER_DAILY_QUEUED_WINDOW,
    PICKER_DAILY_SHORT_SESSION_MAX_SECONDS,
    PICKER_MOOD_IDS,
    PICKER_PLAYTIME_MEDIUM_MAX_SECONDS,
    PICKER_PLAYTIME_SHORT_MAX_SECONDS,
    pickerDrawQuality,
    pickerWeight,
    pickLongestQueuedIndex,
    weightedRandomIndex,
    weightedRandomIndexes,
} from "./picker-selection.util";

/** "Agora não" hides a game from the picker for this long. */
const SNOOZE_DAYS = 30;
const DUEL_SIZE = 8;
const DAILY_SIZE = 3;
/** Below this many planned games the home block is hidden, so the daily endpoint returns no items. */
const MIN_DAILY_PLANNED = 5;

type PickerCandidate = {
    gameId: number;
    plannedAt: Date;
    totalRating: number | null;
    ratingCount: number;
    ownersCount: number;
    ttbMainSeconds: number | null;
    ttbSubmitCount: number;
};

type Affinity = {
    similarGameId: number;
    rating: number;
};

type CandidateRow = {
    gameId: number | string;
    plannedAt: Date | string;
    totalRating: number | string | null;
    ratingCount: number | string | null;
    ownersCount: number | string | null;
    ttbMainSeconds: number | string | null;
    ttbSubmitCount: number | string | null;
};

function toDate(value: Date | string): Date {
    return value instanceof Date ? value : new Date(`${value}Z`);
}

function toNumberOrNull(value: number | string | null): number | null {
    return value === null || value === undefined ? null : Number(value);
}

function toNumber(value: number | string | null): number {
    return value === null || value === undefined ? 0 : Number(value);
}

function toCandidate(row: CandidateRow): PickerCandidate {
    return {
        gameId: Number(row.gameId),
        plannedAt: toDate(row.plannedAt),
        totalRating: toNumberOrNull(row.totalRating),
        ratingCount: toNumber(row.ratingCount),
        ownersCount: toNumber(row.ownersCount),
        ttbMainSeconds: toNumberOrNull(row.ttbMainSeconds),
        ttbSubmitCount: toNumber(row.ttbSubmitCount),
    };
}

/**
 * Popularity/confidence columns every candidate read adds to the row. They feed
 * `pickerQuality`; without them the draw and `longest_queued` let an obscure
 * game outrank a known one just for sitting in the queue. The owners count
 * stops at the score's cap (15), so a game owned by thousands of libraries
 * costs the same as one owned by fifteen.
 */
const QUALITY_COLUMNS = [
    "COALESCE(game.totalRatingCount, game.aggregatedRatingCount) AS ratingCount",
    "(SELECT COUNT(*) FROM (SELECT 1 FROM collection_entry owners WHERE owners.gameId = ce.gameId LIMIT 15) cappedOwners) AS ownersCount",
    "COALESCE(ttb.submitCount, 0) AS ttbSubmitCount",
];

/**
 * "What to play?": filters, weighted draw, duel candidates, the per-day suggestions and the
 * persisted "Agora não". Every query is set-based on the user's own library; no Game entity is
 * hydrated for the candidate set and the cached TTB table is the only time-to-beat source.
 */
@Injectable()
export class RecommendationPickerService {
    constructor(
        @InjectRepository(CollectionEntry)
        private readonly collectionEntriesRepository: Repository<CollectionEntry>,
        @InjectRepository(PickerSnooze)
        private readonly pickerSnoozeRepository: Repository<PickerSnooze>,
        @InjectDataSource()
        private readonly dataSource: DataSource,
    ) {}

    private buildCandidatesQuery(userId: string, dto: PickerFiltersDto) {
        const statuses =
            dto.statuses && dto.statuses.length > 0
                ? dto.statuses
                : [PickerStatus.PLANNED];

        const query = this.collectionEntriesRepository
            .createQueryBuilder("ce")
            .innerJoin(Game, "game", "game.id = ce.gameId")
            .leftJoin(GameTimeToBeat, "ttb", "ttb.gameId = ce.gameId")
            .select("ce.gameId", "gameId")
            .addSelect("COALESCE(ce.plannedAt, ce.createdAt)", "plannedAt")
            .addSelect("game.totalRating", "totalRating")
            .addSelect("ttb.hastilySeconds", "ttbMainSeconds");
        for (const column of QUALITY_COLUMNS) {
            query.addSelect(column);
        }
        query
            .where("ce.libraryUserId = :userId", { userId })
            .andWhere("ce.status IN (:...statuses)", { statuses })
            .andWhere(
                "NOT EXISTS (SELECT 1 FROM picker_snooze snooze WHERE snooze.userId = :userId AND snooze.gameId = ce.gameId AND snooze.snoozedUntil > UTC_TIMESTAMP())",
            );

        if (dto.collectionId) {
            query.andWhere(
                "EXISTS (SELECT 1 FROM collection_entry_collections_collection map WHERE map.collectionEntryId = ce.id AND map.collectionId = :collectionId)",
                { collectionId: dto.collectionId },
            );
        }

        if (dto.platformIds && dto.platformIds.length > 0) {
            query.andWhere(
                "EXISTS (SELECT 1 FROM collection_entry_owned_platforms_game_platform owned WHERE owned.collectionEntryId = ce.id AND owned.gamePlatformId IN (:...platformIds))",
                { platformIds: dto.platformIds },
            );
        }

        if (dto.playtime && dto.playtime !== PickerPlaytime.ANY) {
            if (dto.playtime === PickerPlaytime.SHORT) {
                query.andWhere(
                    `ttb.hastilySeconds <= ${PICKER_PLAYTIME_SHORT_MAX_SECONDS}`,
                );
            } else if (dto.playtime === PickerPlaytime.MEDIUM) {
                query
                    .andWhere(
                        `ttb.hastilySeconds > ${PICKER_PLAYTIME_SHORT_MAX_SECONDS}`,
                    )
                    .andWhere(
                        `ttb.hastilySeconds < ${PICKER_PLAYTIME_MEDIUM_MAX_SECONDS}`,
                    );
            } else {
                query.andWhere(
                    `ttb.hastilySeconds >= ${PICKER_PLAYTIME_MEDIUM_MAX_SECONDS}`,
                );
            }
        }

        if (dto.mood && dto.mood !== PickerMood.ANY) {
            const mood = PICKER_MOOD_IDS[dto.mood];
            const clauses: string[] = [];
            if (mood.genreIds.length > 0) {
                clauses.push(
                    "EXISTS (SELECT 1 FROM game_genres_game_genre genre WHERE genre.gameId = ce.gameId AND genre.gameGenreId IN (:...moodGenreIds))",
                );
                query.setParameter("moodGenreIds", mood.genreIds);
            }
            if (mood.themeIds.length > 0) {
                clauses.push(
                    "EXISTS (SELECT 1 FROM game_themes_game_theme theme WHERE theme.gameId = ce.gameId AND theme.gameThemeId IN (:...moodThemeIds))",
                );
                query.setParameter("moodThemeIds", mood.themeIds);
            }
            query.andWhere(`(${clauses.join(" OR ")})`);
        }

        if (dto.excludeGameIds && dto.excludeGameIds.length > 0) {
            query.andWhere("ce.gameId NOT IN (:...excludeGameIds)", {
                excludeGameIds: dto.excludeGameIds,
            });
        }

        return query;
    }

    private async findCandidates(
        userId: string,
        dto: PickerFiltersDto,
    ): Promise<PickerCandidate[]> {
        const rows = await this.buildCandidatesQuery(
            userId,
            dto,
        ).getRawMany<CandidateRow>();
        return (
            rows
                .map(toCandidate)
                // Stable order: the daily picks must not depend on the row order MySQL returns.
                .sort((a, b) => a.gameId - b.gameId)
        );
    }

    /**
     * One query for every library game that is similar to a game the user rated >= 4. Rows are
     * rating-desc, so the first rating per game is the best one.
     */
    private async findAffinity(
        userId: string,
        onlyGameId?: number,
    ): Promise<Map<number, Affinity>> {
        const rows: Array<{
            gameId: number | string;
            similarGameId: number | string;
            rating: number | string;
        }> = await this.dataSource.query(
            `SELECT similar.gameId_1 AS gameId, similar.gameId_2 AS similarGameId, review.rating AS rating
             FROM review
             JOIN game_similar_games_game similar ON similar.gameId_2 = review.gameId
             JOIN collection_entry entry ON entry.libraryUserId = ? AND entry.gameId = similar.gameId_1
             WHERE review.profileUserId = ? AND review.rating >= 4${onlyGameId === undefined ? "" : " AND similar.gameId_1 = ?"}
             ORDER BY review.rating DESC, similar.gameId_2 ASC`,
            onlyGameId === undefined
                ? [userId, userId]
                : [userId, userId, onlyGameId],
        );

        const affinity = new Map<number, Affinity>();
        for (const row of rows) {
            const gameId = Number(row.gameId);
            if (affinity.has(gameId)) continue;
            affinity.set(gameId, {
                similarGameId: Number(row.similarGameId),
                rating: Number(row.rating),
            });
        }
        return affinity;
    }

    private async findPlatformAbbreviations(
        userId: string,
        gameIds: number[],
    ): Promise<Map<number, string[]>> {
        const platforms = new Map<number, string[]>();
        if (gameIds.length === 0) return platforms;

        const rows: Array<{
            gameId: number | string;
            abbreviation: string | null;
        }> = await this.dataSource.query(
            `SELECT entry.gameId AS gameId, platform.abbreviation AS abbreviation
             FROM collection_entry entry
             JOIN collection_entry_owned_platforms_game_platform owned ON owned.collectionEntryId = entry.id
             JOIN game_platform platform ON platform.id = owned.gamePlatformId
             WHERE entry.libraryUserId = ? AND entry.gameId IN (${gameIds.map(() => "?").join(", ")})
             ORDER BY platform.name ASC`,
            [userId, ...gameIds],
        );

        for (const row of rows) {
            if (!row.abbreviation) continue;
            const gameId = Number(row.gameId);
            const abbreviations = platforms.get(gameId) ?? [];
            abbreviations.push(row.abbreviation);
            platforms.set(gameId, abbreviations);
        }
        return platforms;
    }

    private async findGameName(gameId: number): Promise<string | null> {
        const [row]: Array<{ name: string }> = await this.dataSource.query(
            "SELECT name FROM game WHERE id = ?",
            [gameId],
        );
        return row?.name ?? null;
    }

    private async findEntry(
        userId: string,
        gameId: number,
    ): Promise<PickerCandidate | null> {
        const [row]: CandidateRow[] = await this.dataSource.query(
            `SELECT entry.gameId AS gameId, COALESCE(entry.plannedAt, entry.createdAt) AS plannedAt, game.totalRating AS totalRating,
                    COALESCE(game.totalRatingCount, game.aggregatedRatingCount) AS ratingCount,
                    (SELECT COUNT(*) FROM (SELECT 1 FROM collection_entry owners WHERE owners.gameId = entry.gameId LIMIT 15) cappedOwners) AS ownersCount,
                    ttb.hastilySeconds AS ttbMainSeconds, COALESCE(ttb.submitCount, 0) AS ttbSubmitCount
             FROM collection_entry entry
             JOIN game ON game.id = entry.gameId
             LEFT JOIN game_time_to_beat ttb ON ttb.gameId = entry.gameId
             WHERE entry.libraryUserId = ? AND entry.gameId = ?
             LIMIT 1`,
            [userId, gameId],
        );
        if (!row) return null;
        return toCandidate(row);
    }

    private async findFriendsFinished(
        userId: string,
        gameId: number,
    ): Promise<{ count: number; averageRating: number | null }> {
        const [row]: Array<{
            count: number | string;
            averageRating: number | string | null;
        }> = await this.dataSource.query(
            `SELECT COUNT(*) AS count, AVG(review.rating) AS averageRating
             FROM user_follow follow
             JOIN collection_entry entry ON entry.libraryUserId = follow.followedUserId AND entry.gameId = ?
             LEFT JOIN review ON review.collectionEntryId = entry.id
             WHERE follow.followerUserId = ? AND entry.status = ?`,
            [gameId, userId, CollectionEntryStatus.FINISHED],
        );
        return {
            count: Number(row?.count ?? 0),
            averageRating:
                row?.averageRating === null || row?.averageRating === undefined
                    ? null
                    : Number(row.averageRating),
        };
    }

    private toItem(
        candidate: PickerCandidate,
        platforms: Map<number, string[]>,
    ): PickerItemDto {
        return {
            gameId: candidate.gameId,
            ttbMainSeconds: candidate.ttbMainSeconds,
            platformAbbreviations: platforms.get(candidate.gameId) ?? [],
            plannedAt: candidate.plannedAt.toISOString(),
        };
    }

    private async buildSuggestion(
        userId: string,
        candidate: PickerCandidate,
        affinity: Map<number, Affinity>,
        playtime: PickerPlaytime | undefined,
    ): Promise<PickerSuggestionDto> {
        const similar = affinity.get(candidate.gameId);
        const [platforms, similarName, friends] = await Promise.all([
            this.findPlatformAbbreviations(userId, [candidate.gameId]),
            similar ? this.findGameName(similar.similarGameId) : null,
            this.findFriendsFinished(userId, candidate.gameId),
        ]);

        const reasons: PickerReasonDto[] = [
            {
                type: PickerReasonType.QUEUED,
                since: candidate.plannedAt.toISOString(),
            },
        ];
        if (
            playtime &&
            playtime !== PickerPlaytime.ANY &&
            fitsPlaytime(candidate.ttbMainSeconds, playtime)
        ) {
            reasons.push({ type: PickerReasonType.FITS_PLAYTIME, playtime });
        }
        if (similar && similarName) {
            reasons.push({
                type: PickerReasonType.SIMILAR,
                similarGameId: similar.similarGameId,
                similarGameName: similarName,
                rating: similar.rating,
            });
        }
        if (friends.count > 0) {
            reasons.push({
                type: PickerReasonType.FRIENDS_FINISHED,
                count: friends.count,
                averageRating: friends.averageRating,
            });
        }

        return {
            ...this.toItem(candidate, platforms),
            reasons,
        };
    }

    private weightsFor(
        candidates: PickerCandidate[],
        affinity: Map<number, Affinity>,
        now: Date,
    ): number[] {
        return candidates.map((candidate) =>
            pickerWeight(candidate, affinity.has(candidate.gameId), now),
        );
    }

    /**
     * Quality without the queue-time boost, used by the daily "longest queued"
     * card: the entry still comes from the ten oldest, but the best game inside
     * that window is the most likely one instead of a uniform pick.
     */
    private qualitiesFor(candidates: PickerCandidate[]): number[] {
        return candidates.map((candidate) => pickerDrawQuality(candidate));
    }

    async getOptions(userId: string): Promise<PickerOptionsResponseDto> {
        const [statusRows, collectionRows, platformRows] = await Promise.all([
            this.dataSource.query(
                "SELECT status, COUNT(*) AS count FROM collection_entry WHERE libraryUserId = ? GROUP BY status",
                [userId],
            ),
            this.dataSource.query(
                `SELECT collection.id AS id, collection.name AS name, COUNT(map.collectionEntryId) AS count
                 FROM collection
                 LEFT JOIN collection_entry_collections_collection map ON map.collectionId = collection.id
                 WHERE collection.libraryUserId = ?
                 GROUP BY collection.id, collection.name
                 ORDER BY collection.name ASC`,
                [userId],
            ),
            this.dataSource.query(
                `SELECT platform.id AS id, platform.name AS name, platform.abbreviation AS abbreviation, COUNT(*) AS uses
                 FROM collection_entry entry
                 JOIN collection_entry_owned_platforms_game_platform owned ON owned.collectionEntryId = entry.id
                 JOIN game_platform platform ON platform.id = owned.gamePlatformId
                 WHERE entry.libraryUserId = ?
                 GROUP BY platform.id, platform.name, platform.abbreviation
                 ORDER BY uses DESC, platform.name ASC`,
                [userId],
            ),
        ]);

        const statusCounts = {
            planned: 0,
            playing: 0,
            dropped: 0,
        };
        for (const row of statusRows as Array<{
            status: string;
            count: number | string;
        }>) {
            if (row.status in statusCounts) {
                statusCounts[row.status as keyof typeof statusCounts] = Number(
                    row.count,
                );
            }
        }

        return {
            plannedCount: statusCounts.planned,
            statusCounts,
            collections: (
                collectionRows as Array<{
                    id: string;
                    name: string;
                    count: number | string;
                }>
            ).map((row) => ({
                id: row.id,
                name: row.name,
                count: Number(row.count),
            })),
            platforms: (
                platformRows as Array<{
                    id: number | string;
                    name: string;
                    abbreviation: string | null;
                }>
            ).map((row) => ({
                id: Number(row.id),
                name: row.name,
                abbreviation: row.abbreviation,
            })),
        };
    }

    async count(
        userId: string,
        dto: PickerFiltersDto,
    ): Promise<{ count: number }> {
        return {
            count: await this.buildCandidatesQuery(userId, dto).getCount(),
        };
    }

    async draw(
        userId: string,
        dto: PickerFiltersDto,
    ): Promise<PickerDrawResponseDto> {
        const [candidates, affinity] = await Promise.all([
            this.findCandidates(userId, dto),
            this.findAffinity(userId),
        ]);
        if (candidates.length === 0) return { count: 0, suggestion: null };

        const now = new Date();
        const weights = this.weightsFor(candidates, affinity, now);
        const chosen = candidates[weightedRandomIndex(weights)];

        return {
            count: candidates.length,
            suggestion: await this.buildSuggestion(
                userId,
                chosen,
                affinity,
                dto.playtime,
            ),
        };
    }

    async duel(
        userId: string,
        dto: PickerFiltersDto,
    ): Promise<PickerDuelResponseDto> {
        const [candidates, affinity] = await Promise.all([
            this.findCandidates(userId, dto),
            this.findAffinity(userId),
        ]);
        if (candidates.length === 0) return { items: [] };

        const weights = this.weightsFor(candidates, affinity, new Date());
        const selected = weightedRandomIndexes(
            weights,
            Math.min(DUEL_SIZE, candidates.length),
        ).map((index) => candidates[index]);
        const platforms = await this.findPlatformAbbreviations(
            userId,
            selected.map((candidate) => candidate.gameId),
        );

        return {
            items: selected.map((candidate) =>
                this.toItem(candidate, platforms),
            ),
        };
    }

    async daily(
        userId: string,
        now: Date = new Date(),
    ): Promise<PickerDailyResponseDto> {
        const filters: PickerFiltersDto = {
            statuses: [PickerStatus.PLANNED],
        };
        // plannedCount gates the home block, so it ignores the user's snoozes.
        const [candidates, plannedRows, affinity] = await Promise.all([
            this.findCandidates(userId, filters),
            this.dataSource.query(
                "SELECT COUNT(*) AS count FROM collection_entry WHERE libraryUserId = ? AND status = ?",
                [userId, CollectionEntryStatus.PLANNED],
            ),
            this.findAffinity(userId),
        ]);
        const plannedCount = Number(plannedRows[0]?.count ?? 0);

        if (plannedCount < MIN_DAILY_PLANNED) {
            return { plannedCount, items: [] };
        }

        // The seed and the weights both use the UTC day, so the same picks are
        // returned all day even as queue age keeps moving.
        const day = now.toISOString().slice(0, 10);
        const dayStart = new Date(`${day}T00:00:00.000Z`);
        const random = createSeededRandom(hashSeed(`${userId}:${day}`));
        const weights = this.weightsFor(candidates, affinity, dayStart);
        const qualities = this.qualitiesFor(candidates);
        const remaining = candidates.map((_, index) => index);
        const picked = new Map<number, PickerDailyKind>();

        const pickFrom = (indexes: number[]): number | undefined => {
            if (indexes.length === 0) return undefined;
            const position = weightedRandomIndex(
                indexes.map((index) => weights[index]),
                random,
            );
            return indexes[position];
        };
        const take = (
            indexes: number[],
            kind: (index: number) => PickerDailyKind,
        ) => {
            const index = pickFrom(indexes);
            if (index === undefined) return;
            picked.set(candidates[index].gameId, kind(index));
            remaining.splice(remaining.indexOf(index), 1);
        };

        const shortIndexes = remaining.filter(
            (index) =>
                candidates[index].ttbMainSeconds !== null &&
                candidates[index].ttbMainSeconds! <=
                    PICKER_DAILY_SHORT_SESSION_MAX_SECONDS,
        );
        take(shortIndexes, () => PickerDailyKind.SHORT_SESSION);

        const queuedIndex = pickLongestQueuedIndex(
            remaining.map((index) => candidates[index]),
            remaining.map((index) => qualities[index]),
            random,
        );
        if (queuedIndex !== undefined) {
            const index = remaining[queuedIndex];
            picked.set(
                candidates[index].gameId,
                PickerDailyKind.LONGEST_QUEUED,
            );
            remaining.splice(queuedIndex, 1);
        }

        take(
            remaining.filter((index) => affinity.has(candidates[index].gameId)),
            () => PickerDailyKind.MATCHES_YOU,
        );

        // Filling a kind that had no candidate: affinity only when it really
        // matches, and "longest queued" only from the ten-oldest window, so a
        // fallback pick never carries a label its game does not satisfy.
        while (picked.size < DAILY_SIZE && remaining.length > 0) {
            const affinityIndexes = remaining.filter((index) =>
                affinity.has(candidates[index].gameId),
            );
            if (affinityIndexes.length > 0) {
                take(affinityIndexes, () => PickerDailyKind.MATCHES_YOU);
                continue;
            }
            const windowPositions = longestQueuedIndexes(
                remaining.map((index) => candidates[index]),
                PICKER_DAILY_QUEUED_WINDOW,
                remaining.map((index) => qualities[index]),
            );
            take(
                windowPositions.map((position) => remaining[position]),
                () => PickerDailyKind.LONGEST_QUEUED,
            );
        }

        const items: PickerDailyItemDto[] = [];
        const daily = [...picked.entries()].slice(0, DAILY_SIZE);
        const platforms = await this.findPlatformAbbreviations(
            userId,
            daily.map(([gameId]) => gameId),
        );
        const similarNames = new Map<number, string | null>();
        for (const [gameId, kind] of daily) {
            const similar = affinity.get(gameId);
            if (
                kind === PickerDailyKind.MATCHES_YOU &&
                similar &&
                !similarNames.has(similar.similarGameId)
            ) {
                similarNames.set(
                    similar.similarGameId,
                    await this.findGameName(similar.similarGameId),
                );
            }
        }
        for (const [gameId, kind] of daily) {
            const candidate = candidates.find(
                (item) => item.gameId === gameId,
            )!;
            const similar =
                kind === PickerDailyKind.MATCHES_YOU
                    ? affinity.get(gameId)
                    : undefined;
            const item: PickerDailyItemDto = {
                ...this.toItem(candidate, platforms),
                kind,
            };
            if (similar) {
                item.similarGameId = similar.similarGameId;
                item.rating = similar.rating;
                const name = similarNames.get(similar.similarGameId);
                if (name) item.similarGameName = name;
            }
            items.push(item);
        }

        return { plannedCount, items };
    }

    async suggestion(
        userId: string,
        gameId: number,
        playtime?: PickerPlaytime,
    ): Promise<PickerSuggestionDto> {
        const entry = await this.findEntry(userId, gameId);
        if (!entry) {
            throw new NotFoundException("Game not found in the library.");
        }
        const affinity = await this.findAffinity(userId, gameId);
        return this.buildSuggestion(userId, entry, affinity, playtime);
    }

    async snooze(userId: string, gameId: number): Promise<void> {
        const snoozedUntil = new Date(
            Date.now() + SNOOZE_DAYS * 24 * 60 * 60 * 1_000,
        );
        await this.pickerSnoozeRepository.upsert(
            { userId, gameId, snoozedUntil },
            ["userId", "gameId"],
        );
    }
}
