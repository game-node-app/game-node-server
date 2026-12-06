import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { GameAchievementService } from "../game/game-achievement/game-achievement.service";
import { GameObtainedAchievementService } from "../game/game-achievement/game-obtained-achievement.service";
import { GameAchievementDto } from "../game/game-achievement/dto/game-achievement.dto";
import {
    GetObtainedAchievementsJournalResponseDto,
    JournalAchievementsGameGroup,
    JournalAchievementsMonthGroup,
    JournalAchievementsYearGroup,
} from "./dto/get-obtained-achievements-journal.dto";
import {
    Injectable,
    Logger,
    ServiceUnavailableException,
} from "@nestjs/common";
import {
    GameAchievementWithObtainedInfo,
    GameObtainedAchievementDto,
} from "../game/game-achievement/dto/game-obtained-achievement.dto";
import {
    getIconNameForExternalGameCategory,
    getStoreAbbreviatedNameForExternalGameCategory,
    getStoreNameForExternalGameCategory,
} from "../game/external-game/external-game.utils";
import {
    checkIfGameIsComplete,
    checkIfGameIsPlatinum,
} from "../game/game-achievement/game-achievement.utils";
import { Cacheable } from "../utils/cacheable";
import {
    limiterRedis,
    releaseSlot,
    waitForSlot,
} from "../utils/redis-semaphore";
import { minutes } from "@nestjs/throttler";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

/** A build may still fetch games no one opened before from their stores; a crawl of many profiles shares these few slots. */
const MAX_CONCURRENT_BUILDS = 4;
/** Redis key of the build slots, shared by every API process. */
export const JOURNAL_BUILDS_KEY = "journal-achievements:builds";
/** A build holding its slot longer than this is presumed dead (its process exited) and the slot freed. */
const BUILD_STALE_MS = minutes(5);
/** Catalog rows fetched and filtered per batch so unobtained definitions are discarded incrementally and the event loop yields. */
const CATALOG_BATCH_SIZE = 50;

/** Serializes month-by-month with event-loop yields so multi-megabyte journals don't stall health checks or concurrent requests. */
async function serializeJournal(
    journal: GetObtainedAchievementsJournalResponseDto,
): Promise<Buffer> {
    if (journal.years.length === 0) return Buffer.from('{"years":[]}');
    const parts: string[] = ['{"years":['];
    for (let y = 0; y < journal.years.length; y++) {
        const year = journal.years[y];
        if (y > 0) parts.push(",");
        parts.push(`{"year":${year.year},"months":[`);
        for (let m = 0; m < year.months.length; m++) {
            if (m > 0) parts.push(",");
            parts.push(JSON.stringify(year.months[m]));
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
        parts.push(`],"totalObtained":${year.totalObtained}}`);
    }
    parts.push("]}");
    return Buffer.from(parts.join(""));
}

@Injectable()
export class JournalAchievementsService {
    private readonly logger = new Logger(JournalAchievementsService.name);

    constructor(
        private readonly gameAchievementService: GameAchievementService,
        private readonly gameObtainedAchievementService: GameObtainedAchievementService,
    ) {}

    /**
     * Caches the gzipped JSON payload as base64 (~25x smaller in Redis than raw JSON) so hits avoid
     * parsing and re-stringifying multi-megabyte journals on the main thread.
     */
    @Cacheable(JournalAchievementsService.name, minutes(10))
    public async buildObtainedAchievementsJournalPayload(
        userId: string,
        // Part of the cache key, so each audience gets its own cached journal.
        hiddenGameIds: number[] = [],
    ): Promise<string> {
        const redis = limiterRedis();
        const slot = await waitForSlot(
            redis,
            JOURNAL_BUILDS_KEY,
            MAX_CONCURRENT_BUILDS,
            BUILD_STALE_MS,
            { timeoutMs: minutes(1), pollMs: 250 },
        );
        if (!slot)
            throw new ServiceUnavailableException(
                "Too many journals are being built right now, try again shortly.",
            );
        try {
            const journal = await this.build(userId, hiddenGameIds);
            const json = await serializeJournal(journal);
            const gz = await gzipAsync(json, { level: 1 });
            return gz.toString("base64");
        } finally {
            await releaseSlot(redis, JOURNAL_BUILDS_KEY, slot);
        }
    }

    public async buildObtainedAchievementsJournalGzip(
        userId: string,
        hiddenGameIds: number[] = [],
    ): Promise<Buffer> {
        const encoded = await this.buildObtainedAchievementsJournalPayload(
            userId,
            hiddenGameIds,
        );
        return Buffer.from(encoded, "base64");
    }

    public async buildObtainedAchievementsJournal(
        userId: string,
        hiddenGameIds: number[] = [],
    ): Promise<GetObtainedAchievementsJournalResponseDto> {
        const gz = await this.buildObtainedAchievementsJournalGzip(
            userId,
            hiddenGameIds,
        );
        const json = await gunzipAsync(gz);
        return JSON.parse(json.toString("utf8"));
    }

    private async build(
        userId: string,
        hiddenGameIds: number[],
    ): Promise<GetObtainedAchievementsJournalResponseDto> {
        const [userObtainedAchievements] =
            await this.gameObtainedAchievementService.findAllObtainedByUserId(
                userId,
                {
                    limit: 999999,
                },
                hiddenGameIds,
                false,
            );

        const obtainedByExternalGameId = Map.groupBy(
            userObtainedAchievements,
            (a) => a.externalGameId,
        );

        const externalGameIds = [...obtainedByExternalGameId.keys()];
        const gameMeta = new Map<
            number,
            {
                isComplete: boolean;
                isPlatinum: boolean;
                definitions: Map<string, GameAchievementDto>;
            }
        >();

        for (let i = 0; i < externalGameIds.length; i += CATALOG_BATCH_SIZE) {
            const batchIds = externalGameIds.slice(i, i + CATALOG_BATCH_SIZE);
            const batchCatalogs =
                await this.gameAchievementService.findAllByExternalGameIds(
                    batchIds,
                );

            for (const [externalGameId, gameAchievements] of batchCatalogs) {
                if (gameAchievements.length === 0) continue;
                const obtainedForGame =
                    obtainedByExternalGameId.get(externalGameId)!;
                const obtainedIds = new Set(
                    obtainedForGame.map((a) => a.externalId),
                );
                const definitions = new Map<string, GameAchievementDto>();
                for (const achievement of gameAchievements) {
                    if (obtainedIds.has(achievement.externalId)) {
                        definitions.set(achievement.externalId, achievement);
                    }
                }
                gameMeta.set(externalGameId, {
                    isComplete: checkIfGameIsComplete(
                        gameAchievements,
                        obtainedForGame,
                    ),
                    isPlatinum: checkIfGameIsPlatinum(
                        gameAchievements,
                        obtainedForGame,
                    ),
                    definitions,
                });
            }
        }

        /**
         * Entries grouped by year, then by month, then by externalGameId.
         */
        const journalGroupsMap = new Map<
            number,
            Map<number, Map<number, GameObtainedAchievementDto[]>>
        >();

        for (const obtainedAchievement of userObtainedAchievements) {
            const obtainmentDate = obtainedAchievement.obtainedAt!;
            const year = obtainmentDate.getFullYear();
            const month = obtainmentDate.getMonth();
            const externalGameId = obtainedAchievement.externalGameId;

            if (!journalGroupsMap.has(year)) {
                journalGroupsMap.set(year, new Map());
            }
            const yearGroup = journalGroupsMap.get(year)!;

            if (!yearGroup.has(month)) {
                yearGroup.set(month, new Map());
            }
            const monthGroup = yearGroup.get(month)!;

            if (!monthGroup.has(externalGameId)) {
                monthGroup.set(externalGameId, []);
            }

            const gameAchievements = monthGroup.get(externalGameId)!;

            gameAchievements.push(obtainedAchievement);
        }

        const yearGroups: JournalAchievementsYearGroup[] = [];
        for (const [year, monthGroupsMap] of journalGroupsMap.entries()) {
            const monthGroups: JournalAchievementsMonthGroup[] = [];

            for (const [month, gameGroupsMap] of monthGroupsMap.entries()) {
                const gameGroups: JournalAchievementsGameGroup[] = [];

                for (const [
                    externalGameId,
                    obtainedAchievements,
                ] of gameGroupsMap.entries()) {
                    const meta = gameMeta.get(externalGameId);
                    if (!meta) {
                        this.logger.warn(
                            `No achievements found for gameId ${externalGameId}`,
                        );
                        continue;
                    }

                    // An achievement the store no longer lists has nothing to show.
                    const allObtainedWithInfoForGame: GameAchievementWithObtainedInfo[] =
                        obtainedAchievements.flatMap((obtained) => {
                            const relatedAchievement = meta.definitions.get(
                                obtained.externalId,
                            );
                            return relatedAchievement
                                ? [
                                      {
                                          ...relatedAchievement,
                                          isObtained: true,
                                          obtainedAt: obtained.obtainedAt!,
                                      },
                                  ]
                                : [];
                        });

                    if (allObtainedWithInfoForGame.length === 0) continue;

                    const source = allObtainedWithInfoForGame[0].source;
                    const gameId = allObtainedWithInfoForGame[0].gameId;

                    gameGroups.push({
                        gameId: gameId,
                        externalGameId: externalGameId,
                        isComplete: meta.isComplete,
                        isPlatinum: meta.isPlatinum,
                        source,
                        sourceName:
                            getStoreNameForExternalGameCategory(source)!,
                        sourceAbbreviatedName:
                            getStoreAbbreviatedNameForExternalGameCategory(
                                source,
                            )!,
                        sourceIcon: getIconNameForExternalGameCategory(source)!,
                        achievements: allObtainedWithInfoForGame,
                    });
                }

                if (gameGroups.length === 0) continue;

                monthGroups.push({
                    month,
                    games: gameGroups,
                });
            }

            const totalObtainedInYear = monthGroups.reduce(
                (acc, monthGroup) => {
                    const monthTotal = monthGroup.games.reduce(
                        (gameAcc, gameGroup) => {
                            return gameAcc + gameGroup.achievements.length;
                        },
                        0,
                    );

                    return acc + monthTotal;
                },
                0,
            );

            if (monthGroups.length === 0) continue;

            yearGroups.push({
                year,
                months: monthGroups,
                totalObtained: totalObtainedInYear,
            });
        }

        return {
            years: yearGroups,
        };
    }
}
