import {
    PlayerSyncStateService,
    PlayerSyncOwnershipLost,
} from "../../../sync/player-data/player-sync-state.service";
import {
    currentPlayerSyncOwner,
    recordPlayerSyncStats,
} from "../../../sync/player-sync-attempt";
import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import {
    GAME_ACHIEVEMENT_GOG_JOB_NAME,
    GAME_ACHIEVEMENT_PLAYSTATION_JOB_NAME,
    GAME_ACHIEVEMENT_RETROACHIEVEMENTS_JOB_NAME,
    GAME_ACHIEVEMENT_STEAM_JOB_NAME,
    GAME_ACHIEVEMENT_SYNC_QUEUE_NAME,
    GAME_ACHIEVEMENT_XBOX_JOB_NAME,
} from "./game-achievement-sync.constants";
import { Queue } from "bullmq";
import { EConnectionType } from "../../../connection/connections.constants";
import { match } from "ts-pattern";

@Injectable()
export class GameAchievementSyncQueueService {
    private readonly logger = new Logger(GameAchievementSyncQueueService.name);

    constructor(
        @InjectQueue(GAME_ACHIEVEMENT_SYNC_QUEUE_NAME)
        private readonly queue: Queue,
        private readonly state: PlayerSyncStateService,
    ) {}

    private jobNameForSource(source: EConnectionType): string {
        return match(source)
            .with(EConnectionType.GOG, () => GAME_ACHIEVEMENT_GOG_JOB_NAME)
            .with(EConnectionType.XBOX, () => GAME_ACHIEVEMENT_XBOX_JOB_NAME)
            .with(
                EConnectionType.PSN,
                () => GAME_ACHIEVEMENT_PLAYSTATION_JOB_NAME,
            )
            .with(EConnectionType.STEAM, () => GAME_ACHIEVEMENT_STEAM_JOB_NAME)
            .with(
                EConnectionType.RETROACHIEVEMENTS,
                () => GAME_ACHIEVEMENT_RETROACHIEVEMENTS_JOB_NAME,
            )
            .otherwise(() => {
                this.logger.error(`Unsupported connection type: ${source}`);
                throw new BadRequestException(
                    `Unsupported connection type: ${source}`,
                );
            });
    }

    public async addUserSyncJob(
        userId: string,
        externalGameId: number,
        source: EConnectionType,
        activityFingerprint?: string,
    ) {
        externalGameId = Number(externalGameId);
        if (!Number.isSafeInteger(externalGameId) || externalGameId <= 0)
            throw new BadRequestException("Invalid external game identity");
        this.logger.log(
            `Adding user sync job for user ${userId} and game ${externalGameId}`,
        );

        const jobName = this.jobNameForSource(source);

        const connection = await this.state.findConnection(userId, source);
        if (!connection) return { status: "disconnected" };
        const parent = currentPlayerSyncOwner();
        if (
            parent &&
            (parent.connectionId !== connection.id ||
                parent.sourceUserId !== connection.sourceUserId)
        )
            throw new PlayerSyncOwnershipLost();
        const owner = await this.state.claim(
            connection.id,
            connection.sourceUserId,
            externalGameId,
            activityFingerprint,
        );
        if (!owner) {
            recordPlayerSyncStats({ gamesSkipped: 1 });
            return { status: "pending-or-cooldown" };
        }
        const result = await this.state.enqueue(owner, this.queue, jobName, {
            userId,
            externalGameId,
            activityFingerprint,
        });
        recordPlayerSyncStats({ gamesSelected: 1 });
        return result;
    }

    public async addUserSyncJobs(
        userId: string,
        source: EConnectionType,
        games: ReadonlyArray<{
            externalGameId: number;
            activityFingerprint?: string;
        }>,
    ) {
        const jobName = this.jobNameForSource(source);
        if (games.length === 0) return { status: "empty" as const };

        const normalized = games.map((game) => {
            const externalGameId = Number(game.externalGameId);
            if (!Number.isSafeInteger(externalGameId) || externalGameId <= 0)
                throw new BadRequestException("Invalid external game identity");
            return {
                externalGameId,
                fingerprint: game.activityFingerprint,
            };
        });

        const connection = await this.state.findConnection(userId, source);
        if (!connection) return { status: "disconnected" as const };
        const parent = currentPlayerSyncOwner();
        if (
            parent &&
            (parent.connectionId !== connection.id ||
                parent.sourceUserId !== connection.sourceUserId)
        )
            throw new PlayerSyncOwnershipLost();

        const claimed = await this.state.claimGames(
            connection.id,
            connection.sourceUserId,
            normalized,
        );
        const skipped = normalized.length - claimed.length;
        if (skipped > 0) recordPlayerSyncStats({ gamesSkipped: skipped });
        if (claimed.length === 0) {
            return { status: "pending-or-cooldown" as const };
        }

        await this.state.enqueueMany(
            claimed.map(({ owner, fingerprint }) => ({
                owner,
                name: jobName,
                data: {
                    userId,
                    externalGameId: owner.externalGameId!,
                    activityFingerprint: fingerprint,
                },
            })),
            this.queue,
        );
        recordPlayerSyncStats({ gamesSelected: claimed.length });
        this.logger.log(
            `Queued ${claimed.length}/${normalized.length} user sync job(s) for user ${userId} (${source})`,
        );
        return { status: "queued" as const, queued: claimed.length };
    }
}
