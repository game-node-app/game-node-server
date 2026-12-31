import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { UserPlaytimeHistory } from "./entity/user-playtime-history.entity";
import { Repository, SelectQueryBuilder } from "typeorm";
import { CreateUserPlaytimeDto } from "./dto/create-user-playtime.dto";
import { UserPlaytimeSource } from "./playtime.constants";
import { GetTotalPlaytimePeriodDto } from "./dto/get-total-playtime-period.dto";
import { Cache } from "@nestjs/cache-manager";
import type { PlaytimeInPeriod } from "./playtime.types";

const STEAM_RECENT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const nonNegativeSeconds = (value: unknown) => {
    const seconds = Math.floor(Number(value));
    return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
};

type FirstObservation = {
    gameId: number;
    source: UserPlaytimeSource;
    platformId: number;
    observedAt: Date;
    recentPlaytimeSeconds: number;
    totalPlaytimeSeconds: number;
    firstPlayedDate: Date | null;
    lastPlayedDate: Date | null;
    /** Dates of the current row, which can arrive after the first observation. */
    seriesFirstPlayedDate?: Date | null;
    seriesLastPlayedDate?: Date | null;
};

/**
 * Time of a game's first observation that was certainly played in (startDate, endDate]:
 * all of it when the whole played interval is inside, otherwise nothing.
 */
export function provenFirstObservationSeconds(
    observation: FirstObservation,
    startDate: Date,
    endDate: Date,
) {
    const { source, observedAt, firstPlayedDate, lastPlayedDate } = observation;
    const total = nonNegativeSeconds(observation.totalPlaytimeSeconds);
    const recent =
        source === UserPlaytimeSource.STEAM
            ? nonNegativeSeconds(observation.recentPlaytimeSeconds)
            : 0;
    const isInside = (from: number, to: number) =>
        Math.min(from, to) >= startDate.getTime() &&
        to > startDate.getTime() &&
        Math.max(from, to) <= endDate.getTime();

    const observed = observedAt.getTime();
    const first = firstPlayedDate ?? observation.seriesFirstPlayedDate;
    // Old Steam rows with recent time can hold an invented last played date, so only the observation ends them.
    const last =
        recent > 0
            ? observed
            : Math.min(
                  lastPlayedDate?.getTime() ?? observed,
                  observation.seriesLastPlayedDate?.getTime() ?? observed,
                  observed,
              );
    if (first && isInside(first.getTime(), last)) return total;
    // Steam's recent total covers the 14 days before the observation.
    return isInside(observed - STEAM_RECENT_WINDOW_MS, observed)
        ? Math.min(recent, total)
        : 0;
}

export interface DailyPlaytime {
    day: string;
    gameId: number;
    platformId: number;
    seconds: number;
}

export interface PlaytimePeriodOptions {
    /**
     * Sum only observations with an earlier baseline (`previous IS NOT NULL`),
     * so a first lifetime import from Steam/PSN/Xbox contributes zero.
     */
    excludeInitialObservations?: boolean;
    /** Group increments by the game each row was recorded for, not its present `gameId`. */
    byObservedGame?: boolean;
    /** Group daily deltas by America/Sao_Paulo dates instead of UTC ones. */
    saoPauloDays?: boolean;
}

@Injectable()
export class PlaytimeHistoryService {
    constructor(
        @InjectRepository(UserPlaytimeHistory)
        private readonly playtimeHistoryRepository: Repository<UserPlaytimeHistory>,
        private readonly cacheManager: Cache,
    ) {}

    public async findAllByUserId(
        userId: string,
        source?: UserPlaytimeSource,
        platformId?: number,
    ) {
        return await this.playtimeHistoryRepository.find({
            where: {
                profileUserId: userId,
                ...(source !== undefined && { source }),
                ...(platformId !== undefined && { platformId }),
            },
        });
    }

    public async findAllByUserIdAndGameId(
        userId: string,
        gameId: number,
        source?: UserPlaytimeSource,
        platformId?: number,
    ) {
        return await this.playtimeHistoryRepository.find({
            where: {
                profileUserId: userId,
                gameId: gameId,
                ...(source !== undefined && { source }),
                ...(platformId !== undefined && { platformId }),
            },
        });
    }

    /**
     * Play sessions of one game: its first observation if it already had time, plus every
     * later observation whose total grew.
     */
    public async countSessionsForUserAndGame(
        userId: string,
        gameId: number,
    ): Promise<number> {
        const rows = await this.playtimeHistoryRepository.query(
            `SELECT COUNT(*) AS total
             FROM (
                 SELECT
                     totalPlaytimeSeconds,
                     LAG(totalPlaytimeSeconds) OVER (
                         PARTITION BY source, platformId ORDER BY createdAt, id
                     ) AS previous
                 FROM user_playtime_history USE INDEX (IDX_playtime_observation_previous)
                 WHERE profileUserId = ? AND gameId = ?
             ) observations
             WHERE (previous IS NULL AND totalPlaytimeSeconds > 0)
                 OR totalPlaytimeSeconds > previous`,
            [userId, gameId],
        );
        return Number(rows[0]?.total ?? 0);
    }

    private previousPlaytimeSubQuery(
        qb: SelectQueryBuilder<any>,
        gameColumn: string,
    ) {
        return qb
            .subQuery()
            .select("previous.totalPlaytimeSeconds")
            .from(UserPlaytimeHistory, "previous")
            .useIndex("IDX_playtime_observation_previous")
            .where("previous.profileUserId = ph.profileUserId")
            .andWhere(`previous.gameId = ${gameColumn}`)
            .andWhere("previous.source = ph.source")
            .andWhere("previous.platformId = ph.platformId")
            .andWhere("previous.createdAt <= ph.createdAt")
            .andWhere(
                "(previous.createdAt < ph.createdAt OR previous.id < ph.id)",
            )
            .orderBy("previous.createdAt", "DESC")
            .addOrderBy("previous.id", "DESC")
            .limit(1)
            .getQuery();
    }

    /**
     * Query over the profile's observations in (startDate, endDate] as `ph`,
     * plus `previous`: the total of the observation before each one.
     */
    private periodObservations(
        userId: string,
        startDate: Date,
        endDate: Date,
        filters: { source?: UserPlaytimeSource; platformId?: number } = {},
        byObservedGame = false,
    ) {
        const qb = this.playtimeHistoryRepository.manager.createQueryBuilder();
        const gameSelect = byObservedGame
            ? [
                  "COALESCE(observation.observedGameId, observation.gameId) AS gameId",
                  "observation.gameId AS seriesGameId",
              ]
            : ["observation.gameId AS gameId"];
        // One window pass inside the period; the per-row subquery then runs only for each key's
        // first observation (~450 ms -> ~75 ms for a profile with 5.5k observations in a year).
        const observations = qb
            .subQuery()
            .select([
                "observation.id AS id",
                "observation.profileUserId AS profileUserId",
                ...gameSelect,
                "observation.source AS source",
                "observation.platformId AS platformId",
                "observation.createdAt AS createdAt",
                "observation.totalPlaytimeSeconds AS totalPlaytimeSeconds",
                "LAG(observation.totalPlaytimeSeconds) OVER (PARTITION BY observation.gameId, observation.source, observation.platformId ORDER BY observation.createdAt, observation.id) AS windowPrevious",
            ])
            .from(UserPlaytimeHistory, "observation")
            .where(
                "observation.createdAt > :startDate AND observation.createdAt <= :endDate",
                { startDate, endDate },
            )
            .andWhere("observation.profileUserId = :userId", { userId });
        if (filters.source) {
            observations.andWhere("observation.source = :source", {
                source: filters.source,
            });
        }
        if (filters.platformId) {
            observations.andWhere("observation.platformId = :platformId", {
                platformId: filters.platformId,
            });
        }
        qb.from(observations.getQuery(), "ph");
        const previous = `COALESCE(ph.windowPrevious, ${this.previousPlaytimeSubQuery(
            qb,
            byObservedGame ? "ph.seriesGameId" : "ph.gameId",
        )})`;
        return { qb, previous };
    }

    public async getTotalPlaytimeForPeriod(
        dto: GetTotalPlaytimePeriodDto,
        options: PlaytimePeriodOptions = {},
    ) {
        const { userId, source, platformId, startDate, endDate } = dto;
        const { qb, previous } = this.periodObservations(
            userId,
            startDate,
            endDate,
            { source, platformId },
            options.byObservedGame,
        );

        qb.select("ph.gameId", "gameId")
            .addSelect("ph.source", "source")
            .addSelect("ph.platformId", "platformId")
            .addSelect(
                // Unknown first samples contribute zero; corrections establish the next baseline.
                `COALESCE(SUM(GREATEST(ph.totalPlaytimeSeconds - ${previous}, 0)), 0)`,
                "totalPlaytimeInPeriodSeconds",
            )
            .groupBy("ph.gameId, ph.source, ph.platformId");
        if (options.excludeInitialObservations) {
            qb.where(`${previous} IS NOT NULL`);
        }

        const [totals, firstObservations] = await Promise.all([
            qb.getRawMany<PlaytimeInPeriod>(),
            // First observations are initial lifetime imports, which this mode never counts.
            options.excludeInitialObservations
                ? Promise.resolve<FirstObservation[]>([])
                : this.getFirstObservations(dto, options.byObservedGame),
        ]);
        const merged = new Map<string, PlaytimeInPeriod>();
        for (const total of totals) {
            const gameId = Number(total.gameId);
            const platformId = Number(total.platformId);
            merged.set(`${gameId}:${platformId}:${total.source}`, {
                ...total,
                gameId,
                platformId,
                // MySQL returns SUM as a decimal string, while callers add numeric seconds.
                totalPlaytimeInPeriodSeconds: Number(
                    total.totalPlaytimeInPeriodSeconds,
                ),
            });
        }
        for (const observation of firstObservations) {
            const seconds = provenFirstObservationSeconds(
                observation,
                startDate,
                endDate,
            );
            if (seconds <= 0) continue;
            const gameId = Number(observation.gameId);
            const platformId = Number(observation.platformId);
            const key = `${gameId}:${platformId}:${observation.source}`;
            const current = merged.get(key);
            if (current) {
                current.totalPlaytimeInPeriodSeconds += seconds;
            } else {
                merged.set(key, {
                    gameId,
                    source: observation.source,
                    platformId,
                    totalPlaytimeInPeriodSeconds: seconds,
                } as PlaytimeInPeriod);
            }
        }
        return [...merged.values()];
    }

    /**
     * First observations of each (game, source, platform) that may be inside the
     * period; `provenFirstObservationSeconds` decides whether they count.
     */
    private async getFirstObservations(
        dto: GetTotalPlaytimePeriodDto,
        byObservedGame = false,
    ): Promise<FirstObservation[]> {
        const { userId, source, platformId, startDate, endDate } = dto;
        const seriesParams: unknown[] = [userId];
        const sourceFilter = source ? "AND source = ?" : "";
        if (source) seriesParams.push(source);

        const outerFilters: string[] = ["firstObs.firstAt > ?"];
        const outerParams: unknown[] = [startDate];
        if (platformId) {
            outerFilters.push("firstObs.platformId = ?");
            outerParams.push(platformId);
        }

        // Covering-index GROUP BY picks one first row per series instead of probing each raw row.
        return await this.playtimeHistoryRepository.query<FirstObservation[]>(
            `SELECT
                ${
                    byObservedGame
                        ? "COALESCE(ph.observedGameId, ph.gameId)"
                        : "ph.gameId"
                } AS gameId,
                ph.source AS source,
                ph.platformId AS platformId,
                ph.createdAt AS observedAt,
                ph.recentPlaytimeSeconds AS recentPlaytimeSeconds,
                ph.totalPlaytimeSeconds AS totalPlaytimeSeconds,
                ph.firstPlayedDate AS firstPlayedDate,
                ph.lastPlayedDate AS lastPlayedDate,
                dated.firstPlayedDate AS seriesFirstPlayedDate,
                dated.lastPlayedDate AS seriesLastPlayedDate
             FROM (
                 SELECT
                     gameId,
                     source,
                     platformId,
                     MIN(createdAt) AS firstAt
                 FROM user_playtime_history USE INDEX (IDX_playtime_observation_previous)
                 WHERE profileUserId = ?
                     ${sourceFilter}
                 GROUP BY gameId, source, platformId
             ) firstObs
             STRAIGHT_JOIN user_playtime_history ph USE INDEX (IDX_playtime_observation_previous)
                 ON ph.profileUserId = ?
                 AND ph.gameId = firstObs.gameId
                 AND ph.source = firstObs.source
                 AND ph.platformId = firstObs.platformId
                 AND ph.createdAt = firstObs.firstAt
                 AND ph.id = (
                     SELECT MIN(tie.id)
                     FROM user_playtime_history tie USE INDEX (IDX_playtime_observation_previous)
                     WHERE tie.profileUserId = ?
                         AND tie.gameId = firstObs.gameId
                         AND tie.source = firstObs.source
                         AND tie.platformId = firstObs.platformId
                         AND tie.createdAt = firstObs.firstAt
                 )
             LEFT JOIN user_playtime dated
                 ON dated.profileUserId = ph.profileUserId
                 AND dated.gameId = ph.gameId
                 AND dated.source = ph.source
                 AND dated.platformId = ph.platformId
             WHERE ${outerFilters.join(" AND ")}
                 AND (
                     (ph.source = ? AND ph.recentPlaytimeSeconds > 0 AND ph.createdAt <= ?)
                     OR COALESCE(ph.firstPlayedDate, dated.firstPlayedDate) BETWEEN ? AND ?
                 )`,
            [
                ...seriesParams,
                userId,
                userId,
                ...outerParams,
                UserPlaytimeSource.STEAM,
                endDate,
                startDate,
                endDate,
            ],
        );
    }

    /** Latest attributed cumulative total of each local series, for delta rows. */
    public async getLatestTotalsForSeries(
        userId: string,
        source: UserPlaytimeSource,
        keys: Array<{ gameId: number; platformId: number }>,
    ) {
        const totals = new Map<string, number>();
        const gameIds = [...new Set(keys.map((key) => Number(key.gameId)))];
        for (let offset = 0; offset < gameIds.length; offset += 500) {
            const chunk = gameIds.slice(offset, offset + 500);
            if (chunk.length === 0) continue;
            const placeholders = chunk.map(() => "?").join(",");
            const rows: Array<{
                gameId: number | string;
                platformId: number | string;
                totalPlaytimeSeconds: number | string;
            }> = await this.playtimeHistoryRepository.query(
                `SELECT latest.gameId AS gameId, latest.platformId AS platformId,
                        latest.totalPlaytimeSeconds AS totalPlaytimeSeconds
                 FROM (
                     SELECT gameId, platformId, totalPlaytimeSeconds,
                            ROW_NUMBER() OVER (
                                PARTITION BY gameId, platformId
                                ORDER BY createdAt DESC, id DESC
                            ) AS rowNumber
                     FROM user_playtime_history
                     WHERE profileUserId = ? AND source = ? AND gameId IN (${placeholders})
                 ) latest
                 WHERE latest.rowNumber = 1`,
                [userId, source, ...chunk],
            );
            for (const row of rows) {
                totals.set(
                    `${Number(row.gameId)}:${Number(row.platformId)}`,
                    Number(row.totalPlaytimeSeconds),
                );
            }
        }
        return totals;
    }

    public async getDailyPlaytimeForPeriod(
        userId: string,
        start: Date,
        end: Date,
        options: PlaytimePeriodOptions = {},
    ): Promise<DailyPlaytime[]> {
        const { qb, previous } = this.periodObservations(
            userId,
            start,
            end,
            {},
            options.byObservedGame,
        );
        // Fixed UTC-3 offset, matching DAILY_TIME_ZONE's shortcut.
        const dayExpression = options.saoPauloDays
            ? "DATE_FORMAT(CONVERT_TZ(ph.createdAt, '+00:00', '-03:00'), '%Y-%m-%d')"
            : "DATE_FORMAT(ph.createdAt, '%Y-%m-%d')";

        qb.select(dayExpression, "day")
            .addSelect("ph.gameId", "gameId")
            .addSelect("ph.platformId", "platformId")
            .addSelect(
                // Same attribution rule as getTotalPlaytimeForPeriod, split per observed day.
                `COALESCE(SUM(GREATEST(ph.totalPlaytimeSeconds - ${previous}, 0)), 0)`,
                "seconds",
            )
            .groupBy(`${dayExpression}, ph.gameId, ph.platformId`);
        if (options.excludeInitialObservations) {
            qb.where(`${previous} IS NOT NULL`);
        }

        const rows = await qb.getRawMany<DailyPlaytime>();
        // MySQL returns SUM as a decimal string, while callers add numeric seconds.
        return rows.map((row) => ({
            ...row,
            gameId: Number(row.gameId),
            platformId: Number(row.platformId),
            seconds: Number(row.seconds),
        }));
    }

    /** Whether a local series of this source already has observations. */
    public async hasSeries(
        userId: string,
        source: UserPlaytimeSource,
        key: { gameId: number; platformId: number },
    ) {
        return await this.playtimeHistoryRepository.existsBy({
            profileUserId: userId,
            source,
            gameId: key.gameId,
            platformId: key.platformId,
        });
    }

    /** Rewrites the observations of one local series to another local key. */
    public async moveSeries(
        userId: string,
        source: UserPlaytimeSource,
        from: { gameId: number; platformId: number },
        to: { gameId: number; platformId: number },
    ) {
        await this.playtimeHistoryRepository.update(
            {
                profileUserId: userId,
                source,
                gameId: from.gameId,
                platformId: from.platformId,
            },
            {
                gameId: to.gameId,
                platformId: to.platformId,
                observedGameId: () =>
                    `COALESCE(observedGameId, ${Number(from.gameId)})`,
            },
        );
    }

    public async save(playtime: CreateUserPlaytimeDto, observedAt: Date) {
        await this.playtimeHistoryRepository.insert({
            ...playtime,
            id: undefined,
            createdAt: observedAt,
        });
    }
}
