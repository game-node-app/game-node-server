import { Cache, CACHE_MANAGER } from "@nestjs/cache-manager";
import {
    ConflictException,
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    ServiceUnavailableException,
} from "@nestjs/common";
import { days, minutes, seconds } from "@nestjs/throttler";
import { ConnectionsService } from "../../../connection/connections.service";
import { EConnectionType } from "../../../connection/connections.constants";
import { Cacheable } from "../../../utils/cacheable";
import { ProviderSyncError } from "../../provider-sync.error";
import { RETROACHIEVEMENTS_PLATFORM_IDS } from "../retroachievements-platforms";
import { RetroAchievementsSyncService } from "../retroachievements-sync.service";
import type { RetroAchievementsHashedGame } from "../retroachievements-sync.types";
import type {
    RetroAchievementsConsoleHashesDto,
    RetroAchievementsGameProgressDto,
    RetroAchievementsProgressItemDto,
} from "./retroachievements.dto";

interface StoredTable {
    /** When RetroAchievements may be asked again. */
    refreshAt: number;
    games: RetroAchievementsHashedGame[];
}

const TABLE_FRESH_MS = days(1);
const TABLE_KEPT_MS = days(90);
const TABLE_RETRY_MS = minutes(15);
const DEFAULT_RETRY_AFTER_MS = seconds(60);

/** Longest wait of one request in the shared RetroAchievements queue. */
export const PROGRESS_WAIT_MS = seconds(20);

export class RetryLaterException extends HttpException {
    readonly retryAfterSeconds: number;
    constructor(retryAfterMs: number) {
        super(
            "RetroAchievements is busy, try again later.",
            HttpStatus.TOO_MANY_REQUESTS,
        );
        this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    }
}

/** What GameNode Desktop asks about RetroAchievements. */
@Injectable()
export class RetroAchievementsService {
    private readonly logger = new Logger(RetroAchievementsService.name);
    private readonly refreshes = new Map<
        number,
        Promise<RetroAchievementsHashedGame[]>
    >();
    private progressWaitMs = PROGRESS_WAIT_MS;

    constructor(
        private readonly retroAchievementsSync: RetroAchievementsSyncService,
        private readonly connectionsService: ConnectionsService,
        @Inject(CACHE_MANAGER) private readonly cache: Cache,
    ) {}

    /**
     * Table of a console, read from RetroAchievements at most once a day. When it
     * does not answer, the older table stays in use.
     */
    async getConsoleHashes(
        consoleId: number,
    ): Promise<RetroAchievementsConsoleHashesDto> {
        if (!Object.hasOwn(RETROACHIEVEMENTS_PLATFORM_IDS, consoleId))
            throw new NotFoundException("Unknown RetroAchievements console.");
        const stored = await this.cache.get<StoredTable>(tableKey(consoleId));
        if (stored && Date.now() < stored.refreshAt)
            return { games: stored.games };

        let refresh = this.refreshes.get(consoleId);
        if (!refresh) {
            refresh = this.refreshTable(consoleId, stored ?? undefined).finally(
                () => this.refreshes.delete(consoleId),
            );
            this.refreshes.set(consoleId, refresh);
        }
        return { games: await refresh };
    }

    private async refreshTable(
        consoleId: number,
        stored: StoredTable | undefined,
    ): Promise<RetroAchievementsHashedGame[]> {
        try {
            const games =
                await this.retroAchievementsSync.getHashedGames(consoleId);
            await this.storeTable(consoleId, games, TABLE_FRESH_MS);
            return games;
        } catch (error) {
            this.logger.warn(
                `Hash table of console ${consoleId} was not refreshed: ${(error as Error).message}`,
            );
            if (!stored) throw toHttpError(error);
            await this.storeTable(consoleId, stored.games, TABLE_RETRY_MS);
            return stored.games;
        }
    }

    private async storeTable(
        consoleId: number,
        games: RetroAchievementsHashedGame[],
        freshMs: number,
    ) {
        const table: StoredTable = { refreshAt: Date.now() + freshMs, games };
        await this.cache.set(tableKey(consoleId), table, TABLE_KEPT_MS);
    }

    /** Progress of the account that the user connected to GameNode. */
    async getProgress(
        userId: string,
        gameId: number,
    ): Promise<RetroAchievementsGameProgressDto> {
        const connection = await this.connectionsService.findOneByUserIdAndType(
            userId,
            EConnectionType.RETROACHIEVEMENTS,
        );
        if (!connection)
            throw new ConflictException({
                statusCode: HttpStatus.CONFLICT,
                code: "not_connected",
                message: "No RetroAchievements account is connected.",
            });

        const progress = this.loadProgress(connection.sourceUserId, gameId);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const tooLong = new Promise<never>((_, reject) => {
            timer = setTimeout(
                () => reject(new RetryLaterException(this.progressWaitMs)),
                this.progressWaitMs,
            );
        });
        try {
            return {
                account: {
                    id: connection.sourceUserId,
                    name: connection.sourceUsername,
                },
                // A request that waits too long goes on, so the next one finds its answer.
                achievements: await Promise.race([progress, tooLong]),
            };
        } catch (error) {
            throw toHttpError(error);
        } finally {
            clearTimeout(timer);
        }
    }

    @Cacheable("RetroAchievementsService", minutes(1))
    private async loadProgress(
        ulid: string,
        gameId: number,
    ): Promise<RetroAchievementsProgressItemDto[]> {
        const game = await this.retroAchievementsSync.getGameProgress(
            ulid,
            gameId,
        );
        return game.achievements.map((achievement) => ({
            id: achievement.id,
            name: achievement.title,
            description: achievement.description,
            points: achievement.points,
            iconUrl: achievement.badgeUrl,
            globalPercentage:
                game.numDistinctPlayers > 0
                    ? Math.min(
                          100,
                          (achievement.numAwarded / game.numDistinctPlayers) *
                              100,
                      )
                    : 0,
            unlockedAt: achievement.obtainedAt?.toISOString() ?? null,
        }));
    }
}

const tableKey = (consoleId: number) => `retroachievements:hashes:${consoleId}`;

function toHttpError(error: unknown): unknown {
    if (!(error instanceof ProviderSyncError)) return error;
    if (error.outcome === "throttled")
        return new RetryLaterException(
            error.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS,
        );
    if (error.outcome === "unsupported" || error.status === 404)
        return new NotFoundException("Unknown RetroAchievements game.");
    return new ServiceUnavailableException("RetroAchievements is unavailable.");
}
