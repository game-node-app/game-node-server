import {
    PlayerSyncWrite,
    recordPlayerSyncStats,
} from "../sync/player-sync-attempt";
import { Injectable, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository, SelectQueryBuilder } from "typeorm";
import { UserPlaytime } from "./entity/user-playtime.entity";
import type { TPaginationData } from "../utils/pagination/pagination-response.dto";
import { FindPlaytimeOptionsDto } from "./dto/find-all-playtime.dto";
import { buildBaseFindOptions } from "../utils/buildBaseFindOptions";
import { UserCumulativePlaytimeDto } from "./dto/user-cumulative-playtime.dto";
import {
    CreateUserPlaytimeDto,
    SubmitUserPlaytimeDto,
} from "./dto/create-user-playtime.dto";
import {
    PlaytimeFilterPeriodToMinusDays,
    TWIN_PLAYTIME_SOURCES,
    UserPlaytimeSource,
} from "./playtime.constants";
import { FindAllPlaytimeFiltersDto } from "./dto/find-all-playtime-filters.dto";
import { getPreviousDate } from "../statistics/statistics.utils";
import { PlaytimeHistoryService } from "./playtime-history.service";
import { toCumulativePlaytime } from "./playtime.util";
import { UserPlaytimeDto } from "./dto/user-playtime.dto";
import { generateChecksum } from "../utils/checksum";
import dayjs from "dayjs";
import { currentPlayerSyncObservationAt } from "../sync/player-sync-attempt";
import { runOnTransactionCommit, Transactional } from "typeorm-transactional";
import type { LibraryAccess } from "../libraries/library-visibility.constants";
import { GuildQueueService } from "../guild/guild-queue/guild-queue.service";
import type { FindOptionsRelations, OrderByCondition } from "typeorm";
import { Profile } from "../profile/entities/profile.entity";
import { UserPlaytimeStreamState } from "./entity/user-playtime-stream-state.entity";
import { UserPlaytimeStreamAlias } from "./entity/user-playtime-stream-alias.entity";
import {
    type ImportedUserPlaytime,
    type PlaytimeStreamAliasObservation,
    type PlaytimeStreamObservation,
} from "./playtime-streams";

/** What the other source of an emulated game measured. */
interface TwinPlaytime {
    totalPlaytimeSeconds: number;
    firstPlayedDate: Date | null;
    lastPlayedDate: Date | null;
    /** Its current row, when it is the one that counts now. */
    row?: UserPlaytime;
}

const PLAYTIME_ORDER_COLUMNS: string[] = [
    "lastPlayedDate",
    "totalPlayCount",
    "recentPlaytimeSeconds",
    "totalPlaytimeSeconds",
];

// Matches MySQL DATETIME(0) half-up rounding so sub-second provider timestamps don't mismatch on re-sync.
const persistedSecond = (date: Date) => Math.round(date.getTime() / 1000);
const persistedDate = (date: Date | null | undefined) =>
    date == null ? null : new Date(persistedSecond(date) * 1000).toISOString();
const persistedInteger = (value: number | undefined) =>
    Math.round(Number(value ?? 0));

const validDate = (date: Date | null | undefined) =>
    date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;
const minDateValue = (...dates: Array<Date | null | undefined>) => {
    const valid = dates
        .map(validDate)
        .filter((date): date is Date => date != null);
    return valid.length
        ? new Date(Math.min(...valid.map((date) => date.getTime())))
        : null;
};
const maxDateValue = (...dates: Array<Date | null | undefined>) => {
    const valid = dates
        .map(validDate)
        .filter((date): date is Date => date != null);
    return valid.length
        ? new Date(Math.max(...valid.map((date) => date.getTime())))
        : null;
};
const sameDateValue = (
    a: Date | null | undefined,
    b: Date | null | undefined,
) => {
    const aDate = validDate(a);
    const bDate = validDate(b);
    return (
        (aDate ? persistedSecond(aDate) : null) ===
        (bDate ? persistedSecond(bDate) : null)
    );
};
const withoutImportMetadata = (
    playtime: CreateUserPlaytimeDto | ImportedUserPlaytime,
) => {
    const {
        streams: _streams,
        noStreamObservation: _noStream,
        ...clean
    } = playtime as ImportedUserPlaytime;
    return clean as CreateUserPlaytimeDto;
};

const PROVIDER_DATED_SOURCES = new Set<UserPlaytimeSource>([
    UserPlaytimeSource.PSN,
    UserPlaytimeSource.XBOX,
    UserPlaytimeSource.NSWITCH,
    UserPlaytimeSource.NWII,
    UserPlaytimeSource.NWIIU,
    UserPlaytimeSource.RETROACHIEVEMENTS,
    UserPlaytimeSource.DESKTOP,
]);

const createChecksum = (
    dto: CreateUserPlaytimeDto,
    includeRecentPlaytime = dto.source === UserPlaytimeSource.STEAM &&
        dto.recentPlaytimeSeconds != null,
) => {
    // PSN/Xbox recent totals are derived from history; only provider-supplied Steam recent time belongs here.
    const relevantData = {
        profileUserId: dto.profileUserId,
        gameId: Number(dto.gameId),
        source: dto.source,
        platformId: Number(dto.platformId),
        totalPlaytimeSeconds: persistedInteger(dto.totalPlaytimeSeconds),
        ...(includeRecentPlaytime
            ? {
                  recentPlaytimeSeconds: persistedInteger(
                      dto.recentPlaytimeSeconds,
                  ),
              }
            : {}),
        lastPlayedDate: persistedDate(dto.lastPlayedDate),
        totalPlayCount: persistedInteger(dto.totalPlayCount),
        firstPlayedDate: persistedDate(dto.firstPlayedDate),
    };

    return generateChecksum(relevantData);
};

@Injectable()
export class PlaytimeService {
    private readonly relations: FindOptionsRelations<UserPlaytime> = {
        platform: true,
    };

    constructor(
        @InjectRepository(UserPlaytime)
        private readonly userPlaytimeRepository: Repository<UserPlaytime>,
        private readonly playtimeHistoryService: PlaytimeHistoryService,
        @Optional()
        private readonly guildQueueService?: GuildQueueService,
    ) {}

    public async findOne(
        userId: string,
        gameId: number,
        source: UserPlaytimeSource,
        platformId: number,
    ) {
        return await this.userPlaytimeRepository.findOne({
            where: {
                profileUserId: userId,
                gameId,
                source,
                platformId,
            },
            relations: this.relations,
        });
    }

    public async getTotalPlaytimeByUserId(
        userId: string,
        criteria: "totalPlaytimeSeconds" | "recentPlaytimeSeconds",
        source?: UserPlaytimeSource,
        platformId?: number,
        access?: LibraryAccess,
    ): Promise<number> {
        const qb = this.userPlaytimeRepository.createQueryBuilder("up");
        qb.select(`SUM(up.${criteria})`, "total").where(
            "up.profileUserId = :userId",
            { userId },
        );
        if (source) {
            qb.andWhere("up.source = :source", { source });
        }
        if (platformId) {
            qb.andWhere("up.platformId = :platformId", { platformId });
        }

        if (!this.applyLibraryVisibility(qb, userId, access)) return 0;

        // SUM is a DECIMAL, which mysql2 returns as a string.
        const result = await qb.getRawOne<{ total: number | string }>();

        return Number(result?.total ?? 0);
    }

    /**
     * Since a user may have the same game imported from more than one source, this method is preferred.
     * @param userId
     * @param gameId
     * @param access Resolved viewer access; omitted for owner-only/internal callers.
     */
    public async findAllByUserIdAndGameId(
        userId: string,
        gameId: number,
        access?: LibraryAccess,
    ) {
        const qb = this.userPlaytimeRepository
            .createQueryBuilder("up")
            .leftJoinAndSelect("up.platform", "platform")
            .where("up.profileUserId = :userId", { userId })
            .andWhere("up.gameId = :gameId", { gameId });

        if (!this.applyLibraryVisibility(qb, userId, access)) return [];

        return await qb.getMany();
    }

    public async findAccumulatedForUserIdAndGameId(
        userId: string,
        gameId: number,
        access?: LibraryAccess,
    ) {
        const playtimes = await this.findAllByUserIdAndGameId(
            userId,
            gameId,
            access,
        );
        const cumulative = toCumulativePlaytime(userId, gameId, playtimes);
        if (playtimes.length > 0) {
            // Providers' play counts are often absent; history deltas recover the real count.
            cumulative.sessionCount = Math.max(
                cumulative.totalPlayCount,
                await this.playtimeHistoryService.countSessionsForUserAndGame(
                    userId,
                    gameId,
                ),
            );
        }
        return cumulative;
    }

    public async findAllByUserId(
        userId: string,
        dto?: FindPlaytimeOptionsDto,
        access?: LibraryAccess,
    ): Promise<TPaginationData<UserPlaytimeDto>> {
        const baseFindOptions = buildBaseFindOptions(dto);

        const qb = this.userPlaytimeRepository
            .createQueryBuilder("up")
            .leftJoinAndSelect("up.platform", "platform")
            .where("up.profileUserId = :userId", { userId })
            .orderBy("up.lastPlayedDate", "DESC")
            .skip(baseFindOptions.skip)
            .take(baseFindOptions.take);

        if (!this.applyLibraryVisibility(qb, userId, access)) return [[], 0];

        return await qb.getManyAndCount();
    }

    public async findAllByUserIdWithFilters(
        userId: string,
        options: FindAllPlaytimeFiltersDto,
        access?: LibraryAccess,
    ): Promise<TPaginationData<UserPlaytimeDto>> {
        const baseFindOptions = buildBaseFindOptions<UserPlaytime>(options);

        const periodToMinusDay =
            PlaytimeFilterPeriodToMinusDays[options.period];

        const periodDate = getPreviousDate(periodToMinusDay);

        const qb = this.userPlaytimeRepository
            .createQueryBuilder("up")
            .where("up.profileUserId = :profileUserId")
            // Recent time without a date covers up to 14 days, too long for a week.
            .andWhere(
                periodToMinusDay < 14
                    ? "up.lastPlayedDate >= :lastPlayedDate"
                    : "(up.lastPlayedDate >= :lastPlayedDate OR (up.lastPlayedDate IS NULL AND up.recentPlaytimeSeconds > 0))",
            )
            .leftJoinAndSelect("up.platform", "platform")
            .skip(baseFindOptions.skip)
            .limit(baseFindOptions.take);

        if (!this.applyLibraryVisibility(qb, userId, access)) return [[], 0];

        if (options.orderBy) {
            const orderObj: OrderByCondition = {};

            // QueryBuilder writes orderBy keys and values into SQL as is, so only known columns and directions pass.
            for (const [key, direction] of Object.entries(options.orderBy)) {
                if (direction && PLAYTIME_ORDER_COLUMNS.includes(key)) {
                    orderObj[`up.${key}`] =
                        String(direction).toUpperCase() === "ASC"
                            ? "ASC"
                            : "DESC";
                }
            }

            qb.orderBy(orderObj);
        }

        qb.setParameters({
            profileUserId: userId,
            lastPlayedDate: periodDate,
        });

        return await qb.getManyAndCount();
    }

    /**
     * Restricts a playtime query to the games the viewer may see. An entry hides its game when its
     * level is not in the viewer's levels; playtime without an entry stays visible. Returns false
     * when the whole library is hidden.
     */
    private applyLibraryVisibility(
        qb: SelectQueryBuilder<UserPlaytime>,
        ownerId: string,
        access?: LibraryAccess,
    ): boolean {
        if (!access) return true;
        if (!access.canViewLibrary) return false;

        qb.andWhere(
            `NOT EXISTS (
                SELECT 1
                FROM collection_entry entry
                WHERE entry.libraryUserId = :libraryOwnerId
                AND entry.gameId = up.gameId
                AND entry.visibility NOT IN (:...visibleEntryLevels)
            )`,
            {
                libraryOwnerId: ownerId,
                visibleEntryLevels: access.visibleEntryLevels,
            },
        );

        return true;
    }

    /**
     * Returns a Map of accumulated playtime info for each game in 'gameIds' associated with a
     * 'userId'.
     * @param userId
     * @param gameIds
     */
    public async getPlaytimesMap(userId: string, gameIds: number[]) {
        const playtimeMap = new Map<number, UserCumulativePlaytimeDto>();
        for (const gameId of gameIds) {
            const entriesInGameId = await this.findAllByUserIdAndGameId(
                userId,
                gameId,
            );
            const cumulative = toCumulativePlaytime(
                userId,
                gameId,
                entriesInGameId,
            );
            // Batch callers skip the history query: the stored count is the cheap answer.
            cumulative.sessionCount = cumulative.totalPlayCount;
            playtimeMap.set(gameId, cumulative);
        }

        return playtimeMap;
    }

    public async findForImport(
        userId: string,
        source: UserPlaytimeSource,
        gameIds: number[],
    ) {
        const existing = new Map<string, UserPlaytime>();
        const ids = [...new Set(gameIds)];
        for (let offset = 0; offset < ids.length; offset += 500) {
            const rows = await this.userPlaytimeRepository.findBy({
                profileUserId: userId,
                source,
                gameId: In(ids.slice(offset, offset + 500)),
            });
            for (const row of rows)
                existing.set(`${row.gameId}:${row.platformId}`, row);
        }
        return existing;
    }

    async save(playtime: CreateUserPlaytimeDto) {
        const existing = await this.findOne(
            playtime.profileUserId,
            playtime.gameId,
            playtime.source,
            playtime.platformId,
        );
        // One total without streams: the larger of the two sources stays.
        const twinSource = TWIN_PLAYTIME_SOURCES[playtime.source];
        const twin = twinSource
            ? await this.findOne(
                  playtime.profileUserId,
                  playtime.gameId,
                  twinSource,
                  playtime.platformId,
              )
            : null;
        if (twin && twin.totalPlaytimeSeconds > playtime.totalPlaytimeSeconds)
            return twin;
        const { saved } = await this.persistImportedLegacy(
            [playtime],
            new Map(
                existing
                    ? [[`${existing.gameId}:${existing.platformId}`, existing]]
                    : [],
            ),
        );
        if (twin) await this.userPlaytimeRepository.delete({ id: twin.id });
        return saved[0];
    }

    async saveImported(
        playtimes: ImportedUserPlaytime[],
        existing: Map<string, UserPlaytime>,
    ) {
        const repositories = this.getStreamRepositories();
        const result = repositories
            ? await this.persistImportedStreams(
                  playtimes,
                  existing,
                  repositories,
              )
            : await this.persistImportedLegacy(playtimes, existing);
        recordPlayerSyncStats({ gamesChanged: result.changed });
        return result.saved;
    }

    private getStreamRepositories() {
        const manager = (this.userPlaytimeRepository as any)?.manager;
        if (!manager?.getRepository) return null;
        try {
            const stateRepository: Repository<UserPlaytimeStreamState> =
                manager.getRepository(UserPlaytimeStreamState);
            const aliasRepository: Repository<UserPlaytimeStreamAlias> =
                manager.getRepository(UserPlaytimeStreamAlias);
            if (!stateRepository || !aliasRepository) return null;
            return { stateRepository, aliasRepository };
        } catch {
            return null;
        }
    }

    @PlayerSyncWrite()
    @Transactional()
    private async persistImportedStreams(
        playtimes: ImportedUserPlaytime[],
        existing: Map<string, UserPlaytime>,
        repositories: {
            stateRepository: Repository<UserPlaytimeStreamState>;
            aliasRepository: Repository<UserPlaytimeStreamAlias>;
        },
    ) {
        if (playtimes.length === 0) return { saved: [], changed: 0 };
        if (
            playtimes.some(
                (playtime) =>
                    playtime.profileUserId !== playtimes[0].profileUserId ||
                    playtime.source !== playtimes[0].source,
            )
        )
            throw new Error(
                "Imported playtime must belong to one user and source",
            );
        const userId = playtimes[0].profileUserId;
        const source = playtimes[0].source;
        const observedAt = currentPlayerSyncObservationAt() ?? new Date();
        const window = {
            startDate: dayjs(observedAt).subtract(14, "day").toDate(),
            endDate: observedAt,
        };
        const { stateRepository, aliasRepository } = repositories;
        const twinSource = TWIN_PLAYTIME_SOURCES[source];
        if (twinSource) {
            // Both sources write the same total: one after the other.
            await this.userPlaytimeRepository.manager
                .getRepository(Profile)
                .findOne({
                    select: { userId: true },
                    where: { userId },
                    lock: { mode: "pessimistic_write" },
                });
            existing = await this.findForImport(
                userId,
                source,
                playtimes.map((playtime) => Number(playtime.gameId)),
            );
        }

        const localInputs = new Map<string, ImportedUserPlaytime>();
        const localOrder: string[] = [];
        for (const input of playtimes) {
            const key = `${Number(input.gameId)}:${Number(input.platformId)}`;
            if (!localInputs.has(key)) localOrder.push(key);
            const previousInput = localInputs.get(key);
            localInputs.set(
                key,
                previousInput
                    ? {
                          ...previousInput,
                          ...input,
                          streams: [
                              ...(previousInput.streams ?? []),
                              ...(input.streams ?? []),
                          ],
                      }
                    : { ...input },
            );
        }
        for (const [key, input] of localInputs) {
            const previous = existing.get(key);
            if (
                previous &&
                (previous.profileUserId !== input.profileUserId ||
                    previous.source !== input.source)
            )
                throw new Error("Mismatched imported playtime identity");
        }

        const mergeObservedStream = (
            target: PlaytimeStreamObservation,
            incoming: PlaytimeStreamObservation,
        ) => {
            for (const alias of incoming.aliases) {
                const current = target.aliases.find(
                    (candidate) =>
                        candidate.aliasKey === alias.aliasKey &&
                        Number(candidate.platformId) ===
                            Number(alias.platformId),
                );
                if (!current) {
                    target.aliases.push({ ...alias });
                    continue;
                }
                current.totalPlaytimeSeconds = Math.max(
                    current.totalPlaytimeSeconds,
                    alias.totalPlaytimeSeconds,
                );
                current.firstPlayedDate = minDateValue(
                    current.firstPlayedDate,
                    alias.firstPlayedDate,
                );
                current.lastPlayedDate = maxDateValue(
                    current.lastPlayedDate,
                    alias.lastPlayedDate,
                );
            }
            target.totalPlaytimeSeconds = Math.max(
                ...target.aliases.map((alias) => alias.totalPlaytimeSeconds),
            );
            target.firstPlayedDate = minDateValue(
                target.firstPlayedDate,
                incoming.firstPlayedDate,
            );
            target.lastPlayedDate = maxDateValue(
                target.lastPlayedDate,
                incoming.lastPlayedDate,
            );
            if (incoming.recentPlaytimeSeconds != null)
                target.recentPlaytimeSeconds = Math.max(
                    target.recentPlaytimeSeconds ?? 0,
                    incoming.recentPlaytimeSeconds,
                );
            if (incoming.totalPlayCount != null)
                target.totalPlayCount = Math.max(
                    target.totalPlayCount ?? 0,
                    incoming.totalPlayCount,
                );
        };

        const streamMap = new Map<string, PlaytimeStreamObservation>();
        const legacySeeds = new Map<string, number>();
        for (const input of localInputs.values()) {
            if (input.noStreamObservation) continue;
            const key = `${Number(input.gameId)}:${Number(input.platformId)}`;
            const previousRow = existing.get(key);
            if (Array.isArray(input.streams)) {
                for (const stream of input.streams) {
                    const current = streamMap.get(stream.streamKey);
                    if (!current) {
                        streamMap.set(stream.streamKey, {
                            ...stream,
                            aliases: stream.aliases.map((alias) => ({
                                ...alias,
                            })),
                        });
                    } else {
                        mergeObservedStream(current, stream);
                    }
                }
                continue;
            }
            // Direct callers from older imports have no provider counter identity:
            // the local series itself is the stream, bootstrapping from its legacy row.
            const totalPlaytimeSeconds = Math.max(
                0,
                Math.floor(Number(input.totalPlaytimeSeconds) || 0),
            );
            const streamKey = `legacy:${key}`;
            const seedFromLegacy =
                existing.size === 1 &&
                previousRow != null &&
                previousRow.totalPlaytimeSeconds > 0 &&
                totalPlaytimeSeconds >= previousRow.totalPlaytimeSeconds;
            if (seedFromLegacy)
                legacySeeds.set(
                    streamKey,
                    Number(previousRow.totalPlaytimeSeconds),
                );
            const alias: PlaytimeStreamAliasObservation = {
                aliasKey: String(input.platformId),
                platformId: Number(input.platformId),
                totalPlaytimeSeconds,
                firstPlayedDate: input.firstPlayedDate ?? null,
                lastPlayedDate: input.lastPlayedDate ?? null,
            };
            streamMap.set(streamKey, {
                streamKey,
                gameId: Number(input.gameId),
                platformId: Number(input.platformId),
                totalPlaytimeSeconds: totalPlaytimeSeconds,
                firstPlayedDate: input.firstPlayedDate ?? null,
                lastPlayedDate: input.lastPlayedDate ?? null,
                recentPlaytimeSeconds: input.recentPlaytimeSeconds,
                totalPlayCount: input.totalPlayCount,
                aliases: [alias],
            });
        }

        const states = await stateRepository.find({
            where: { profileUserId: userId, source },
        });
        const stateByKey = new Map(
            states.map((state) => [state.streamKey, state]),
        );
        const stateIds = states.map((state) => state.id);
        const existingAliases: UserPlaytimeStreamAlias[] = [];
        for (let offset = 0; offset < stateIds.length; offset += 1000) {
            existingAliases.push(
                ...(await aliasRepository.findBy({
                    streamId: In(stateIds.slice(offset, offset + 1000)),
                })),
            );
        }
        const aliasesByStream = Map.groupBy(
            existingAliases,
            (alias) => alias.streamId,
        );

        type AliasPlan = {
            aliasKey: string;
            platformId: number;
            totalPlaytimeSeconds: number;
            checkpointPlaytimeSeconds: number;
            firstPlayedDate: Date | null;
            lastPlayedDate: Date | null;
            previous?: UserPlaytimeStreamAlias;
            changed: boolean;
        };
        type StreamPlan = {
            observation: PlaytimeStreamObservation;
            existingState?: UserPlaytimeStreamState;
            stateValues: {
                gameId: number;
                platformId: number;
                totalPlaytimeSeconds: number;
                firstPlayedDate: Date | null;
                lastPlayedDate: Date | null;
            };
            stateChanged: boolean;
            aliases: AliasPlan[];
            logicalDelta: number;
            oldCanonicalKey?: string;
            newCanonicalKey: string;
        };
        const plans: StreamPlan[] = [];

        for (const observation of streamMap.values()) {
            const existingState = stateByKey.get(observation.streamKey);
            const previousAliases = existingState
                ? (aliasesByStream.get(existingState.id) ?? [])
                : [];
            const previousAliasMap = new Map(
                previousAliases.map((alias) => [alias.aliasKey, alias]),
            );
            const previousHigh = existingState
                ? previousAliases.length
                    ? Math.max(
                          ...previousAliases.map(
                              (alias) => alias.totalPlaytimeSeconds,
                          ),
                      )
                    : existingState.totalPlaytimeSeconds
                : 0;
            const legacySeed = existingState
                ? undefined
                : legacySeeds.get(observation.streamKey);
            const observed = observation.aliases.map((alias) => {
                const previous = previousAliasMap.get(alias.aliasKey);
                const totalPlaytimeSeconds = Math.max(
                    0,
                    Math.floor(Number(alias.totalPlaytimeSeconds) || 0),
                );
                const baseline = previous
                    ? Number(
                          previous.checkpointPlaytimeSeconds ??
                              previous.totalPlaytimeSeconds,
                      )
                    : existingState
                      ? previousHigh
                      : (legacySeed ?? totalPlaytimeSeconds);
                return {
                    alias,
                    previous,
                    totalPlaytimeSeconds,
                    baseline,
                };
            });
            const groupsByTotal = Map.groupBy(observed, (item) =>
                String(item.totalPlaytimeSeconds),
            );
            let logicalDelta = 0;
            if (existingState || legacySeed != null) {
                for (const group of groupsByTotal.values()) {
                    const newTotal = group[0].totalPlaytimeSeconds;
                    const baseline = Math.max(
                        ...group.map((item) => item.baseline),
                    );
                    logicalDelta += Math.max(newTotal - baseline, 0);
                }
            }
            const highestObservedRaw = Math.max(
                ...observed.map((item) => item.totalPlaytimeSeconds),
            );
            const newAliasJoined =
                !!existingState && observed.some((item) => !item.previous);
            const aliasCount = new Set([
                ...previousAliases.map((alias) => alias.aliasKey),
                ...observed.map((item) => item.alias.aliasKey),
            ]).size;
            const newTotalPlaytimeSeconds = !existingState
                ? Math.max(...observed.map((item) => item.totalPlaytimeSeconds))
                : aliasCount === 1
                  ? observed[0].totalPlaytimeSeconds
                  : existingState.totalPlaytimeSeconds + logicalDelta;
            const newGameId = Number(observation.gameId);
            const newPlatformId = Number(observation.platformId);
            const newCanonicalKey = `${newGameId}:${newPlatformId}`;
            const localInput = localInputs.get(newCanonicalKey);
            const previousLocalRow = existing.get(newCanonicalKey);
            const firstPlayedDate = minDateValue(
                existingState?.firstPlayedDate,
                observation.firstPlayedDate,
                ...observation.aliases.map((alias) => alias.firstPlayedDate),
            );
            let lastPlayedDate: Date | null;
            if (PROVIDER_DATED_SOURCES.has(source)) {
                lastPlayedDate = maxDateValue(
                    existingState?.lastPlayedDate,
                    observation.lastPlayedDate,
                    ...observation.aliases.map((alias) => alias.lastPlayedDate),
                );
            } else if (existingState) {
                lastPlayedDate =
                    logicalDelta > 0
                        ? observedAt
                        : existingState.lastPlayedDate;
            } else if (previousLocalRow) {
                lastPlayedDate = previousLocalRow.lastPlayedDate ?? null;
            } else {
                lastPlayedDate = maxDateValue(
                    observation.lastPlayedDate,
                    localInput?.lastPlayedDate,
                );
            }

            const aliases: AliasPlan[] = observed.map((item) => {
                const previous = item.previous;
                const totalPlaytimeSeconds = item.totalPlaytimeSeconds;
                let checkpointPlaytimeSeconds = item.totalPlaytimeSeconds;
                if (!existingState) {
                    checkpointPlaytimeSeconds = highestObservedRaw;
                } else if (!previous) {
                    checkpointPlaytimeSeconds = Math.max(
                        item.totalPlaytimeSeconds,
                        previousHigh,
                    );
                }
                if (existingState && newAliasJoined) {
                    checkpointPlaytimeSeconds = Math.max(
                        checkpointPlaytimeSeconds,
                        highestObservedRaw,
                    );
                    if (!previous)
                        checkpointPlaytimeSeconds = Math.max(
                            checkpointPlaytimeSeconds,
                            previousHigh,
                        );
                }
                if (!previous && existingState) {
                    checkpointPlaytimeSeconds = Math.max(
                        checkpointPlaytimeSeconds,
                        previousHigh,
                    );
                }
                const firstPlayedDate = minDateValue(
                    previous?.firstPlayedDate,
                    item.alias.firstPlayedDate,
                );
                const lastPlayedDate = maxDateValue(
                    previous?.lastPlayedDate,
                    item.alias.lastPlayedDate,
                );
                const changed =
                    !previous ||
                    Number(previous.platformId) !==
                        Number(item.alias.platformId) ||
                    Number(previous.totalPlaytimeSeconds) !==
                        totalPlaytimeSeconds ||
                    Number(
                        previous.checkpointPlaytimeSeconds ??
                            previous.totalPlaytimeSeconds,
                    ) !== checkpointPlaytimeSeconds ||
                    !sameDateValue(previous.firstPlayedDate, firstPlayedDate) ||
                    !sameDateValue(previous.lastPlayedDate, lastPlayedDate);
                return {
                    aliasKey: item.alias.aliasKey,
                    platformId: Number(item.alias.platformId),
                    totalPlaytimeSeconds,
                    checkpointPlaytimeSeconds,
                    firstPlayedDate,
                    lastPlayedDate,
                    previous,
                    changed,
                };
            });
            const stateValues = {
                gameId: newGameId,
                platformId: newPlatformId,
                totalPlaytimeSeconds: newTotalPlaytimeSeconds,
                firstPlayedDate,
                lastPlayedDate,
            };
            const stateChanged =
                !existingState ||
                Number(existingState.gameId) !== newGameId ||
                Number(existingState.platformId) !== newPlatformId ||
                Number(existingState.totalPlaytimeSeconds) !==
                    newTotalPlaytimeSeconds ||
                !sameDateValue(
                    existingState.firstPlayedDate,
                    firstPlayedDate,
                ) ||
                !sameDateValue(existingState.lastPlayedDate, lastPlayedDate);
            plans.push({
                observation,
                existingState,
                stateValues,
                stateChanged,
                aliases,
                logicalDelta,
                oldCanonicalKey: existingState
                    ? `${Number(existingState.gameId)}:${Number(existingState.platformId)}`
                    : undefined,
                newCanonicalKey,
            });
        }

        const newStates = plans
            .filter((plan) => !plan.existingState)
            .map(
                (plan) =>
                    ({
                        profileUserId: userId,
                        source,
                        streamKey: plan.observation.streamKey,
                        ...plan.stateValues,
                    }) as UserPlaytimeStreamState,
            );
        for (let offset = 0; offset < newStates.length; offset += 500) {
            await stateRepository.insert(newStates.slice(offset, offset + 500));
        }
        const changedStates = plans
            .filter((plan) => plan.existingState && plan.stateChanged)
            .map((plan) => {
                const state = plan.existingState!;
                Object.assign(state, plan.stateValues);
                return state;
            });
        if (changedStates.length > 0) await stateRepository.save(changedStates);

        let newStateIds = new Map<string, number>();
        if (newStates.length > 0) {
            const persistedStates = await stateRepository.find({
                where: { profileUserId: userId, source },
            });
            newStateIds = new Map(
                persistedStates.map((state) => [state.streamKey, state.id]),
            );
        }
        const newAliases: UserPlaytimeStreamAlias[] = [];
        const changedAliases: UserPlaytimeStreamAlias[] = [];
        for (const plan of plans) {
            const streamId =
                plan.existingState?.id ??
                newStateIds.get(plan.observation.streamKey)!;
            for (const alias of plan.aliases) {
                if (!alias.changed) continue;
                if (alias.previous) {
                    Object.assign(alias.previous, {
                        platformId: alias.platformId,
                        totalPlaytimeSeconds: alias.totalPlaytimeSeconds,
                        checkpointPlaytimeSeconds:
                            alias.checkpointPlaytimeSeconds,
                        firstPlayedDate: alias.firstPlayedDate,
                        lastPlayedDate: alias.lastPlayedDate,
                    });
                    changedAliases.push(alias.previous);
                } else {
                    newAliases.push({
                        streamId,
                        platformId: alias.platformId,
                        aliasKey: alias.aliasKey,
                        totalPlaytimeSeconds: alias.totalPlaytimeSeconds,
                        checkpointPlaytimeSeconds:
                            alias.checkpointPlaytimeSeconds,
                        firstPlayedDate: alias.firstPlayedDate,
                        lastPlayedDate: alias.lastPlayedDate,
                    } as UserPlaytimeStreamAlias);
                }
            }
        }
        for (let offset = 0; offset < newAliases.length; offset += 500) {
            await aliasRepository.insert(
                newAliases.slice(offset, offset + 500),
            );
        }
        if (changedAliases.length > 0)
            await aliasRepository.save(changedAliases);

        const activeStreamsByKey = new Map<
            string,
            Array<{
                totalPlaytimeSeconds: number;
                firstPlayedDate: Date | null;
                lastPlayedDate: Date | null;
                totalPlayCount?: number;
                recentPlaytimeSeconds?: number;
                existed: boolean;
            }>
        >();
        const deltaByKey = new Map<string, number>();
        const activeCanonicalKeys = new Set<string>();
        const transferredOldKeys = new Set<string>();
        const finalStateByKey = new Map(stateByKey);
        for (const plan of plans) {
            activeCanonicalKeys.add(plan.newCanonicalKey);
            const list = activeStreamsByKey.get(plan.newCanonicalKey) ?? [];
            list.push({
                totalPlaytimeSeconds: plan.stateValues.totalPlaytimeSeconds,
                firstPlayedDate: plan.stateValues.firstPlayedDate,
                lastPlayedDate: plan.stateValues.lastPlayedDate,
                totalPlayCount: plan.observation.totalPlayCount,
                recentPlaytimeSeconds: plan.observation.recentPlaytimeSeconds,
                existed: !!plan.existingState,
            });
            activeStreamsByKey.set(plan.newCanonicalKey, list);
            deltaByKey.set(
                plan.newCanonicalKey,
                (deltaByKey.get(plan.newCanonicalKey) ?? 0) + plan.logicalDelta,
            );
            if (
                plan.oldCanonicalKey &&
                plan.oldCanonicalKey !== plan.newCanonicalKey
            )
                transferredOldKeys.add(plan.oldCanonicalKey);
            finalStateByKey.set(plan.observation.streamKey, {
                ...(plan.existingState ?? {}),
                ...plan.stateValues,
            } as UserPlaytimeStreamState);
        }
        for (const state of states) {
            if (!finalStateByKey.has(state.streamKey))
                finalStateByKey.set(state.streamKey, state);
        }
        const statePointsToKey = (key: string) => {
            const [gameId, platformId] = key.split(":").map(Number);
            for (const state of finalStateByKey.values()) {
                if (
                    Number(state.gameId) === gameId &&
                    Number(state.platformId) === platformId
                )
                    return true;
            }
            return false;
        };
        const deletedKeys = new Set<string>();
        for (const oldKey of transferredOldKeys) {
            if (activeCanonicalKeys.has(oldKey) || statePointsToKey(oldKey))
                continue;
            const [gameId, platformId] = oldKey.split(":").map(Number);
            await this.userPlaytimeRepository.delete({
                profileUserId: userId,
                source,
                gameId,
                platformId,
            });
            deletedKeys.add(oldKey);
        }

        const ownTotal = (key: string) =>
            (activeStreamsByKey.get(key) ?? []).reduce(
                (total, stream) => total + stream.totalPlaytimeSeconds,
                0,
            );
        const twins = twinSource
            ? await this.findTwins(userId, twinSource, [
                  ...activeCanonicalKeys,
                  ...deletedKeys,
              ])
            : new Map<string, TwinPlaytime>();
        // The twin has the larger total, so this source only keeps its streams.
        const outranked = new Set(
            [...activeCanonicalKeys].filter((key) => {
                const twin = twins.get(key)?.totalPlaytimeSeconds ?? 0;
                return source === UserPlaytimeSource.RETROACHIEVEMENTS
                    ? twin > ownTotal(key)
                    : twin > 0 && twin >= ownTotal(key);
            }),
        );

        if (source === UserPlaytimeSource.DESKTOP) {
            const movingToByOldKey = new Map<string, Set<string>>();
            for (const plan of plans) {
                const oldKey = plan.oldCanonicalKey;
                if (!oldKey || oldKey === plan.newCanonicalKey) continue;
                const to = movingToByOldKey.get(oldKey) ?? new Set<string>();
                to.add(plan.newCanonicalKey);
                movingToByOldKey.set(oldKey, to);
            }
            for (const [oldKey, newKeys] of movingToByOldKey) {
                if (!deletedKeys.has(oldKey) || newKeys.size !== 1) continue;
                const newKey = [...newKeys][0];
                const twinHasTime = (key: string) =>
                    (twins.get(key)?.totalPlaytimeSeconds ?? 0) > 0;
                if (twinHasTime(oldKey) || twinHasTime(newKey)) continue;
                const [fromGameId, fromPlatformId] = oldKey
                    .split(":")
                    .map(Number);
                const [gameId, platformId] = newKey.split(":").map(Number);
                if (
                    await this.playtimeHistoryService.hasSeries(
                        userId,
                        source,
                        {
                            gameId,
                            platformId,
                        },
                    )
                )
                    continue;
                // shortcut: history has no stream id, so if an earlier stream left the old game while another stayed, the last one to leave takes the whole series; upgrade by storing a stream id on history rows.
                await this.playtimeHistoryService.moveSeries(
                    userId,
                    source,
                    { gameId: fromGameId, platformId: fromPlatformId },
                    { gameId, platformId },
                );
            }
        }

        const latestHistoryTotals =
            typeof (this.playtimeHistoryService as any)
                .getLatestTotalsForSeries === "function"
                ? await this.playtimeHistoryService.getLatestTotalsForSeries(
                      userId,
                      source,
                      [...activeCanonicalKeys].map((key) => {
                          const [gameId, platformId] = key
                              .split(":")
                              .map(Number);
                          return { gameId, platformId };
                      }),
                  )
                : new Map<string, number>();

        const historyMetaFor = (key: string) => {
            const [gameId, platformId] = key.split(":").map(Number);
            const localInput = localInputs.get(key);
            const previous = existing.get(key);
            const streams = activeStreamsByKey.get(key) ?? [];
            return {
                profileUserId: userId,
                gameId,
                platformId,
                source,
                firstPlayedDate:
                    minDateValue(
                        ...streams.map((stream) => stream.firstPlayedDate),
                        localInput?.firstPlayedDate,
                        previous?.firstPlayedDate,
                    ) ?? null,
                lastPlayedDate:
                    maxDateValue(
                        ...streams.map((stream) => stream.lastPlayedDate),
                        localInput?.lastPlayedDate,
                        previous?.lastPlayedDate,
                    ) ?? null,
                totalPlayCount:
                    localInput?.totalPlayCount ?? previous?.totalPlayCount ?? 0,
                recentPlaytimeSeconds: localInput?.recentPlaytimeSeconds,
            };
        };

        for (const key of activeCanonicalKeys) {
            if (outranked.has(key)) continue;
            const streams = activeStreamsByKey.get(key) ?? [];
            // Taking over from the twin adds only what the twin did not count yet.
            const taken = twins.get(key)?.row;
            const deltaTotal = Math.min(
                deltaByKey.get(key) ?? 0,
                taken
                    ? Math.max(ownTotal(key) - taken.totalPlaytimeSeconds, 0)
                    : Infinity,
            );
            const previousHistoryTotal = latestHistoryTotals.get(key);
            const hasExistingStream = streams.some((stream) => stream.existed);
            const meta = historyMetaFor(key);
            if (previousHistoryTotal === undefined) {
                if (hasExistingStream) {
                    if (deltaTotal > 0) {
                        await this.playtimeHistoryService.save(
                            {
                                ...meta,
                                totalPlaytimeSeconds: 0,
                                recentPlaytimeSeconds: 0,
                            },
                            observedAt,
                        );
                        await this.playtimeHistoryService.save(
                            {
                                ...meta,
                                totalPlaytimeSeconds: deltaTotal,
                            },
                            observedAt,
                        );
                    }
                } else if (!taken) {
                    await this.playtimeHistoryService.save(
                        {
                            ...meta,
                            totalPlaytimeSeconds: ownTotal(key),
                        },
                        observedAt,
                    );
                }
            } else if (deltaTotal > 0) {
                await this.playtimeHistoryService.save(
                    {
                        ...meta,
                        totalPlaytimeSeconds: previousHistoryTotal + deltaTotal,
                    },
                    observedAt,
                );
            }
        }

        const recentWindowKey = (platformId: number) =>
            JSON.stringify([userId, source, platformId]);
        const recentQueryPlatforms = new Map<string, number>();
        const addRecentQuery = (key: string) => {
            const localInput = localInputs.get(key);
            if (localInput?.recentPlaytimeSeconds != null) return;
            const [, platformId] = key.split(":").map(Number);
            recentQueryPlatforms.set(recentWindowKey(platformId), platformId);
        };
        for (const key of activeCanonicalKeys) addRecentQuery(key);
        for (const [key, input] of localInputs) {
            if (
                input.noStreamObservation &&
                !deletedKeys.has(key) &&
                !activeCanonicalKeys.has(key)
            )
                addRecentQuery(key);
        }
        const recentByWindow = new Map<string, Map<number, number>>();
        for (const [groupKey, platformId] of recentQueryPlatforms) {
            const recent = new Map<number, number>();
            // The history of a game goes on under the twin when that one takes over.
            for (const measured of twinSource
                ? [source, twinSource]
                : [source]) {
                const totals =
                    await this.playtimeHistoryService.getTotalPlaytimeForPeriod(
                        {
                            userId,
                            source: measured,
                            platformId,
                            ...window,
                        },
                    );
                for (const total of totals)
                    recent.set(
                        total.gameId,
                        (recent.get(total.gameId) ?? 0) +
                            total.totalPlaytimeInPeriodSeconds,
                    );
            }
            recentByWindow.set(groupKey, recent);
        }

        const rowsByKey = new Map<string, UserPlaytime>();
        let changedCount = 0;
        for (const key of activeCanonicalKeys) {
            const [gameId, platformId] = key.split(":").map(Number);
            const localInput = localInputs.get(key);
            const previous = existing.get(key);
            const meta = historyMetaFor(key);
            const twin = twins.get(key);
            const recentPlaytimeSeconds =
                localInput?.recentPlaytimeSeconds ??
                recentByWindow.get(recentWindowKey(platformId))?.get(gameId) ??
                0;
            const projected: CreateUserPlaytimeDto = {
                profileUserId: userId,
                gameId,
                platformId,
                source,
                totalPlaytimeSeconds: ownTotal(key),
                recentPlaytimeSeconds,
                firstPlayedDate: minDateValue(
                    meta.firstPlayedDate,
                    twin?.firstPlayedDate,
                ),
                lastPlayedDate: maxDateValue(
                    meta.lastPlayedDate,
                    twin?.lastPlayedDate,
                ),
                totalPlayCount: meta.totalPlayCount,
            };
            if (outranked.has(key)) {
                if (previous) {
                    await this.userPlaytimeRepository.delete({
                        id: previous.id,
                    });
                    changedCount++;
                }
                await this.projectTwin(projected, twinSource!, twin!);
                continue;
            }
            if (twin?.row)
                await this.userPlaytimeRepository.delete({ id: twin.row.id });
            const checksum = createChecksum(projected);
            const changed =
                previous == null ||
                createChecksum(
                    previous,
                    source === UserPlaytimeSource.STEAM &&
                        projected.recentPlaytimeSeconds != null,
                ) !== checksum;
            if (
                changed ||
                previous == null ||
                Number(previous.recentPlaytimeSeconds) !==
                    Number(recentPlaytimeSeconds)
            ) {
                const saved = await this.userPlaytimeRepository.save({
                    ...previous,
                    ...projected,
                    recentPlaytimeSeconds,
                    checksum,
                });
                rowsByKey.set(key, saved);
                changedCount++;
            } else {
                rowsByKey.set(key, previous);
            }
        }

        if (twinSource)
            await this.restoreTwins(userId, twinSource, deletedKeys);

        for (const [key, input] of localInputs) {
            if (!input.noStreamObservation) continue;
            if (deletedKeys.has(key) || activeCanonicalKeys.has(key)) continue;
            const previous = existing.get(key);
            if (!previous) continue;
            const [gameId, platformId] = key.split(":").map(Number);
            const recentPlaytimeSeconds =
                input.recentPlaytimeSeconds ??
                recentByWindow.get(recentWindowKey(platformId))?.get(gameId) ??
                0;
            if (
                Number(previous.recentPlaytimeSeconds) !==
                Number(recentPlaytimeSeconds)
            ) {
                const saved = await this.userPlaytimeRepository.save({
                    ...previous,
                    recentPlaytimeSeconds,
                });
                rowsByKey.set(key, saved);
                changedCount++;
            } else {
                rowsByKey.set(key, previous);
            }
        }

        const saved: UserPlaytime[] = [];
        for (const key of localOrder) {
            const row = rowsByKey.get(key);
            if (row) saved.push(row);
        }
        runOnTransactionCommit(() => {
            this.guildQueueService?.enqueueEvaluation(userId, "playtime");
        });
        return { saved, changed: changedCount };
    }

    @PlayerSyncWrite()
    @Transactional()
    private async persistImportedLegacy(
        playtimes: ImportedUserPlaytime[],
        existing: Map<string, UserPlaytime>,
    ) {
        if (
            playtimes.some(
                (playtime) =>
                    playtime.profileUserId !== playtimes[0].profileUserId ||
                    playtime.source !== playtimes[0].source,
            )
        )
            throw new Error(
                "Imported playtime must belong to one user and source",
            );
        const observedAt = currentPlayerSyncObservationAt() ?? new Date();
        const window = {
            startDate: dayjs(observedAt).subtract(14, "day").toDate(),
            endDate: observedAt,
        };
        const prepared = [] as {
            playtime: CreateUserPlaytimeDto;
            previous?: UserPlaytime;
            checksum: string;
            changed: boolean;
        }[];
        for (const playtime of new Map(
            playtimes.map((playtime) => [
                `${playtime.gameId}:${playtime.platformId}`,
                withoutImportMetadata(playtime),
            ]),
        ).values()) {
            const previous = existing.get(
                `${playtime.gameId}:${playtime.platformId}`,
            );
            if (
                previous &&
                (previous.profileUserId !== playtime.profileUserId ||
                    previous.source !== playtime.source)
            )
                throw new Error("Mismatched imported playtime identity");
            const updated = {
                ...previous,
                ...playtime,
                firstPlayedDate:
                    playtime.firstPlayedDate === undefined
                        ? previous?.firstPlayedDate
                        : playtime.firstPlayedDate,
                lastPlayedDate:
                    playtime.lastPlayedDate === undefined
                        ? previous?.lastPlayedDate
                        : playtime.lastPlayedDate,
                totalPlayCount:
                    playtime.totalPlayCount ?? previous?.totalPlayCount,
                recentPlaytimeSeconds: playtime.recentPlaytimeSeconds,
            };
            const checksum = createChecksum(updated);
            const changed =
                previous == null ||
                createChecksum(
                    previous,
                    playtime.source === UserPlaytimeSource.STEAM &&
                        playtime.recentPlaytimeSeconds != null,
                ) !== checksum;
            if (changed)
                await this.playtimeHistoryService.save(
                    {
                        ...updated,
                        totalPlaytimeSeconds: await this.attributedTotal(
                            updated,
                            previous,
                        ),
                    },
                    observedAt,
                );
            prepared.push({ playtime: updated, previous, checksum, changed });
        }
        const recentByWindow = new Map<string, Map<number, number>>();
        for (const { playtime } of prepared) {
            if (playtime.recentPlaytimeSeconds != null) continue;
            const key = JSON.stringify([
                playtime.profileUserId,
                playtime.source,
                playtime.platformId,
            ]);
            if (!recentByWindow.has(key)) {
                const totals =
                    await this.playtimeHistoryService.getTotalPlaytimeForPeriod(
                        {
                            userId: playtime.profileUserId,
                            source: playtime.source,
                            platformId: playtime.platformId,
                            ...window,
                        },
                    );
                recentByWindow.set(
                    key,
                    new Map(
                        totals.map((total) => [
                            total.gameId,
                            total.totalPlaytimeInPeriodSeconds,
                        ]),
                    ),
                );
            }
        }
        const saved = [] as UserPlaytime[];
        for (const { playtime, previous, checksum, changed } of prepared) {
            const key = JSON.stringify([
                playtime.profileUserId,
                playtime.source,
                playtime.platformId,
            ]);
            const recentPlaytimeSeconds =
                playtime.recentPlaytimeSeconds ??
                recentByWindow.get(key)!.get(playtime.gameId) ??
                0;
            if (
                previous &&
                !changed &&
                Number(previous.recentPlaytimeSeconds) ===
                    Number(recentPlaytimeSeconds)
            ) {
                saved.push(previous);
            } else {
                saved.push(
                    await this.userPlaytimeRepository.save({
                        ...playtime,
                        recentPlaytimeSeconds,
                        checksum,
                    }),
                );
            }
        }
        runOnTransactionCommit(() => {
            const userId = playtimes[0]?.profileUserId;
            if (userId)
                this.guildQueueService?.enqueueEvaluation(userId, "playtime");
        });
        return {
            saved,
            changed: prepared.filter((item) => item.changed).length,
        };
    }

    /**
     * The history total for a new lifetime total. History can differ from the current total, as
     * after a mapping jump, so only the growth since the current row counts as new play.
     */
    private async attributedTotal(
        playtime: CreateUserPlaytimeDto,
        previous?: UserPlaytime,
    ) {
        if (!previous) return playtime.totalPlaytimeSeconds;
        const gameId = Number(playtime.gameId);
        const platformId = Number(playtime.platformId);
        const latest = (
            await this.playtimeHistoryService.getLatestTotalsForSeries(
                playtime.profileUserId,
                playtime.source,
                [{ gameId, platformId }],
            )
        ).get(`${gameId}:${platformId}`);
        if (latest === undefined) return playtime.totalPlaytimeSeconds;
        return (
            latest +
            Math.max(
                playtime.totalPlaytimeSeconds - previous.totalPlaytimeSeconds,
                0,
            )
        );
    }

    /**
     * Removes current totals of one source whose last stream is gone. Their history
     * stays, and the other source of an emulated game counts again.
     */
    async deleteCurrent(
        userId: string,
        source: UserPlaytimeSource,
        rows: UserPlaytime[],
    ) {
        if (rows.length === 0) return;
        await this.userPlaytimeRepository.delete({
            id: In(rows.map((row) => row.id)),
            profileUserId: userId,
            source,
        });
        const twinSource = TWIN_PLAYTIME_SOURCES[source];
        if (twinSource)
            await this.restoreTwins(
                userId,
                twinSource,
                rows.map((row) => `${row.gameId}:${row.platformId}`),
            );
    }

    /** When a source last saw play, by its streams: a current row can be of the twin. */
    async findLastPlayedByStreams(userId: string, source: UserPlaytimeSource) {
        const states = await this.userPlaytimeRepository.manager
            .getRepository(UserPlaytimeStreamState)
            .findBy({ profileUserId: userId, source });
        const dates = new Map<string, Date | null>();
        for (const state of states) {
            const key = `${state.gameId}:${state.platformId}`;
            dates.set(key, maxDateValue(dates.get(key), state.lastPlayedDate));
        }
        return dates;
    }

    /** What `twinSource` measured for these series, as `gameId:platformId`. */
    private async findTwins(
        userId: string,
        twinSource: UserPlaytimeSource,
        keys: Iterable<string>,
    ) {
        const wanted = new Set(keys);
        const twins = new Map<string, TwinPlaytime>();
        if (wanted.size === 0) return twins;
        const gameIds = [...wanted].map((key) => Number(key.split(":")[0]));
        const states = await this.userPlaytimeRepository.manager
            .getRepository(UserPlaytimeStreamState)
            .findBy({ profileUserId: userId, source: twinSource });
        for (const state of states) {
            const key = `${state.gameId}:${state.platformId}`;
            if (!wanted.has(key) || Number(state.totalPlaytimeSeconds) <= 0)
                continue;
            const twin = twins.get(key);
            twins.set(key, {
                totalPlaytimeSeconds:
                    (twin?.totalPlaytimeSeconds ?? 0) +
                    Number(state.totalPlaytimeSeconds),
                firstPlayedDate: minDateValue(
                    twin?.firstPlayedDate,
                    state.firstPlayedDate,
                ),
                lastPlayedDate: maxDateValue(
                    twin?.lastPlayedDate,
                    state.lastPlayedDate,
                ),
            });
        }
        for (const [key, row] of await this.findForImport(
            userId,
            twinSource,
            gameIds,
        )) {
            if (!wanted.has(key)) continue;
            twins.set(key, {
                totalPlaytimeSeconds: Number(row.totalPlaytimeSeconds),
                firstPlayedDate: row.firstPlayedDate ?? null,
                lastPlayedDate: row.lastPlayedDate ?? null,
                row,
            });
        }
        return twins;
    }

    /** Makes the twin the current row, with the dates of `measured`. No time was played. */
    private async projectTwin(
        measured: CreateUserPlaytimeDto,
        twinSource: UserPlaytimeSource,
        twin: TwinPlaytime,
    ) {
        if (
            twin.row &&
            sameDateValue(twin.row.firstPlayedDate, measured.firstPlayedDate) &&
            sameDateValue(twin.row.lastPlayedDate, measured.lastPlayedDate)
        )
            return;
        const projected: CreateUserPlaytimeDto = {
            ...measured,
            source: twinSource,
            totalPlaytimeSeconds: twin.totalPlaytimeSeconds,
            totalPlayCount: twin.row?.totalPlayCount ?? 0,
        };
        await this.userPlaytimeRepository.save({
            ...twin.row,
            ...projected,
            checksum: createChecksum(projected),
        });
    }

    /** Gives series without a current row back to the twin, when it measured them. */
    private async restoreTwins(
        userId: string,
        twinSource: UserPlaytimeSource,
        keys: Iterable<string>,
    ) {
        for (const [key, twin] of await this.findTwins(
            userId,
            twinSource,
            keys,
        )) {
            if (twin.row) continue;
            const [gameId, platformId] = key.split(":").map(Number);
            await this.projectTwin(
                {
                    profileUserId: userId,
                    gameId,
                    platformId,
                    source: twinSource,
                    totalPlaytimeSeconds: twin.totalPlaytimeSeconds,
                    // The next observation of the twin computes it again.
                    recentPlaytimeSeconds: 0,
                    firstPlayedDate: twin.firstPlayedDate,
                    lastPlayedDate: twin.lastPlayedDate,
                    totalPlayCount: 0,
                },
                twinSource,
                twin,
            );
        }
    }

    @Transactional()
    async submit(userId: string, dto: SubmitUserPlaytimeDto) {
        const saved = await this.save({
            profileUserId: userId,
            gameId: dto.gameId,
            lastPlayedDate: dto.lastPlayedDate,
            totalPlaytimeSeconds: dto.totalPlaytimeSeconds,
            platformId: dto.platformId,
            source: dto.source,
            recentPlaytimeSeconds: undefined,
            firstPlayedDate: dto.firstPlayedDate ?? undefined,
            totalPlayCount: undefined,
        });
        await this.alignStreams(userId, dto);
        return saved;
    }

    /**
     * A submitted store total is the counter that the store sync also reads. Without this, the
     * next sync counts the same growth again and puts its own guess over the real played date.
     */
    private async alignStreams(userId: string, dto: SubmitUserPlaytimeDto) {
        if (PROVIDER_DATED_SOURCES.has(dto.source)) return;
        const repositories = this.getStreamRepositories();
        if (!repositories) return;
        const { stateRepository, aliasRepository } = repositories;
        const states = await stateRepository.findBy({
            profileUserId: userId,
            source: dto.source,
            gameId: dto.gameId,
            platformId: dto.platformId,
        });
        const last = validDate(dto.lastPlayedDate);
        for (const state of states) {
            if (last && state.lastPlayedDate && state.lastPlayedDate > last)
                state.lastPlayedDate = last;
        }
        // shortcut: growth of a game with several store ids cannot be given to one of them, so the next sync counts it again; upgrade when the desktop sends the store id.
        const [state] = states;
        if (
            states.length === 1 &&
            dto.totalPlaytimeSeconds > state.totalPlaytimeSeconds
        ) {
            const aliases = await aliasRepository.findBy({
                streamId: state.id,
            });
            if (aliases.length === 1) {
                state.totalPlaytimeSeconds = dto.totalPlaytimeSeconds;
                await aliasRepository.save({
                    ...aliases[0],
                    totalPlaytimeSeconds: dto.totalPlaytimeSeconds,
                    checkpointPlaytimeSeconds: dto.totalPlaytimeSeconds,
                });
            }
        }
        if (states.length > 0) await stateRepository.save(states);
    }
}
