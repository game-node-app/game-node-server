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

const PLAYTIME_ORDER_COLUMNS: string[] = [
    "lastPlayedDate",
    "totalPlayCount",
    "recentPlaytimeSeconds",
    "totalPlaytimeSeconds",
];

const persistedDate = (date: Date | null | undefined) =>
    date == null
        ? null
        : new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString();
const persistedInteger = (value: number | undefined) =>
    Math.round(Number(value ?? 0));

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
            .andWhere("up.lastPlayedDate >= :lastPlayedDate")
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
        const [saved] = await this.saveImported(
            [playtime],
            new Map(
                existing
                    ? [[`${existing.gameId}:${existing.platformId}`, existing]]
                    : [],
            ),
        );
        return saved;
    }

    async saveImported(
        playtimes: CreateUserPlaytimeDto[],
        existing: Map<string, UserPlaytime>,
    ) {
        const result = await this.persistImported(playtimes, existing);
        recordPlayerSyncStats({ gamesChanged: result.changed });
        return result.saved;
    }

    @PlayerSyncWrite()
    @Transactional()
    private async persistImported(
        playtimes: CreateUserPlaytimeDto[],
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
                playtime,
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
                await this.playtimeHistoryService.save(updated, observedAt);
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
            const age = previous
                ? dayjs(observedAt).diff(dayjs(previous.updatedAt), "day")
                : Infinity;
            if (
                previous &&
                !changed &&
                age < 14 &&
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

    async submit(userId: string, dto: SubmitUserPlaytimeDto) {
        return await this.save({
            profileUserId: userId,
            gameId: dto.gameId,
            lastPlayedDate: dto.lastPlayedDate,
            totalPlaytimeSeconds: dto.totalPlaytimeSeconds,
            platformId: dto.platformId,
            source: dto.source,
            recentPlaytimeSeconds: undefined,
            firstPlayedDate: undefined,
            totalPlayCount: undefined,
        });
    }
}
