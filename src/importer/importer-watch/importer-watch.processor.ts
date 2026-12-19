import { Transactional } from "typeorm-transactional";
import {
    PlayerSyncWrite,
    recordPlayerSyncStats,
} from "../../sync/player-sync-attempt";
import { assertPlayerSyncActive } from "../../sync/player-sync-attempt";
import { Processor } from "@nestjs/bullmq";
import {
    IMPORTER_WATCH_JOB_NAME,
    IMPORTER_WATCH_QUEUE_NAME,
} from "./importer-watch.constants";
import { seconds } from "@nestjs/throttler";
import { WorkerHostProcessor } from "../../utils/WorkerHostProcessor";
import { Logger } from "@nestjs/common";
import { Job } from "bullmq";
import { InjectRepository } from "@nestjs/typeorm";
import { ImporterNotifiedEntry } from "../entity/importer-notified-entry.entity";
import { In, Repository } from "typeorm";
import { ImporterWatchNotification } from "../entity/importer-notification.entity";
import { ImporterService } from "../importer.service";
import { EImporterSource } from "../importer.constants";
import { ConnectionsService } from "../../connection/connections.service";
import { CollectionsEntriesService } from "../../collections/collections-entries/collections-entries.service";
import { importerToConnectionSource } from "../importer.util";
import { ImporterResponseItemDto } from "../dto/importer-response-item.dto";
import { appendNotificationIntent } from "../../notifications/notifications-outbox.service";
import { Game } from "../../game/game-repository/entities/game.entity";
import { PlayerConnectionSync } from "../../sync/player-data/entity/player-connection-sync.entity";
import type { PlayerSyncOwner } from "../../sync/player-data/player-sync-state.service";
import type { ImporterWatchJob } from "./importer-watch.constants";

type Discovery = {
    games: ImporterResponseItemDto[];
    imported: number;
    skipped: number;
    failed: number;
};

@Processor(IMPORTER_WATCH_QUEUE_NAME, {
    limiter: {
        max: 1,
        duration: seconds(2),
    },
})
export class ImporterWatchProcessor extends WorkerHostProcessor {
    logger = new Logger(ImporterWatchProcessor.name);

    constructor(
        @InjectRepository(ImporterNotifiedEntry)
        private readonly importerNotifiedEntryRepository: Repository<ImporterNotifiedEntry>,
        @InjectRepository(ImporterWatchNotification)
        private readonly importerNotificationRepository: Repository<ImporterWatchNotification>,
        private readonly importerService: ImporterService,
        private readonly connectionsService: ConnectionsService,
        private readonly collectionsEntriesService: CollectionsEntriesService,
    ) {
        super();
    }

    async process(_job: Job) {
        return { outcome: "legacy-skip" };
    }

    public async run(data: ImporterWatchJob) {
        let seen = 0;
        let worked = false;
        let failed = 0;
        // New games are collected across pages so one sync run emits one notification.
        const discovery: Discovery = {
            games: [],
            imported: 0,
            skipped: 0,
            failed: 0,
        };
        const candidates = await this.importerService.findUnprocessedCandidates(
            data.userId,
            data.source,
            false,
        );
        candidates.sort((a, b) => a.gameId - b.gameId);
        if (data.owner) await this.storeCandidates(data.owner, candidates);
        for (let offset = 0; offset < candidates.length; offset += 100) {
            const games = candidates.slice(offset, offset + 100);
            seen += games.length;
            recordPlayerSyncStats({ gamesSeen: seen });
            const result = await this.commitPage(
                data,
                games,
                discovery,
                offset + games.length >= candidates.length,
            );
            worked ||= result.worked;
            failed += result.stats.failed;
            recordPlayerSyncStats({
                imported: result.stats.imported,
                skippedImports: result.stats.skipped,
                failedImports: result.stats.failed,
            });
        }
        if (failed) throw new Error(`${failed} automatic imports failed`);
        return worked ? ("complete" as const) : ("empty" as const);
    }

    /**
     * Kept for the connection summaries, so showing the unimported count never calls the store.
     * Not an owned write: an owned transaction saves the whole state row it loaded and would put the old list back.
     * The row lock orders this update after any owned transaction in flight, and later ones load the new list.
     */
    private async storeCandidates(
        owner: PlayerSyncOwner,
        candidates: ImporterResponseItemDto[],
    ) {
        assertPlayerSyncActive();
        await this.importerNotifiedEntryRepository.manager.update(
            PlayerConnectionSync,
            {
                connectionId: owner.connectionId,
                sourceUserId: owner.sourceUserId,
            },
            {
                libraryCandidates: candidates.map(({ id, gameId }) => ({
                    id,
                    gameId,
                })),
            },
        );
    }

    @PlayerSyncWrite()
    @Transactional()
    private async commitPage(
        data: ImporterWatchJob,
        games: ImporterResponseItemDto[],
        discovery: Discovery = {
            games: [],
            imported: 0,
            skipped: 0,
            failed: 0,
        },
        lastPage = true,
    ) {
        await this.importerService.lockLibrary(data.userId);
        const notified = await this.importerNotifiedEntryRepository.findBy({
            libraryUserId: data.userId,
            gameExternalGameId: In(games.map((game) => game.id)),
        });
        const notifiedById = new Map(
            notified.map((entry) => [entry.gameExternalGameId, entry]),
        );
        const eligible = games.filter(
            (game) =>
                !notifiedById.has(game.id) ||
                notifiedById.get(game.id)!.autoImportRetryable,
        );
        const outcomes = new Map<number, "imported" | "skipped" | "failed">();
        const connection = await this.connectionsService.findOneByUserIdAndType(
            data.userId,
            importerToConnectionSource(data.source),
        );
        if (connection?.isAutoImportEnabled) {
            for (const game of eligible) {
                assertPlayerSyncActive();
                try {
                    if (
                        await this.importerService.isProcessedOrIgnored(
                            data.userId,
                            game.id,
                        )
                    ) {
                        outcomes.set(game.id, "skipped");
                    } else {
                        const outcome =
                            await this.collectionsEntriesService.createForImport(
                                data.userId,
                                game.gameId,
                                game.preferredPlatformId,
                                connection.autoImportCollectionId,
                            );
                        await this.importerService.markProcessed(
                            data.userId,
                            game.id,
                        );
                        outcomes.set(game.id, outcome);
                    }
                } catch {
                    outcomes.set(game.id, "failed");
                    this.logger.warn({
                        event: "automatic-import-failed",
                        source: data.source,
                    });
                }
            }
        }
        const stats = { imported: 0, skipped: 0, failed: 0 };
        for (const outcome of outcomes.values()) stats[outcome]++;
        for (const game of eligible) {
            await this.importerNotifiedEntryRepository.upsert(
                {
                    libraryUserId: data.userId,
                    gameExternalGameId: game.id,
                    autoImportRetryable: outcomes.get(game.id) === "failed",
                },
                ["libraryUserId", "gameExternalGameId"],
            );
        }
        const newGames = games.filter((game) => !notifiedById.has(game.id));
        const newOutcomes = newGames.map((game) => outcomes.get(game.id));
        discovery.games.push(...newGames);
        discovery.imported += newOutcomes.filter(
            (outcome) => outcome === "imported",
        ).length;
        discovery.skipped += newOutcomes.filter(
            (outcome) => outcome === "skipped",
        ).length;
        discovery.failed += newOutcomes.filter(
            (outcome) => outcome === "failed",
        ).length;
        const notification = lastPage
            ? await this.publishDiscovery(data, discovery)
            : null;

        return {
            notification,
            stats,
            worked: !!notification || outcomes.size > 0,
        };
    }

    /** One discovery notification per run, with counts from every page. */
    private async publishDiscovery(
        data: ImporterWatchJob,
        discovery: Discovery,
    ) {
        if (!discovery.games.length) return null;
        const notification = await this.importerNotificationRepository.save({
            libraryUserId: data.userId,
            games: discovery.games,
            source: data.source,
            autoImportedCount: discovery.imported,
            autoImportSkippedCount: discovery.skipped,
            autoImportFailedCount: discovery.failed,
        });
        const gameSample = discovery.games.slice(0, 3);
        const unnamedSample =
            data.source === EImporterSource.EPIC_GAMES
                ? gameSample.filter((game) => !game.name)
                : [];
        const catalogGames = unnamedSample.length
            ? await this.importerNotificationRepository.manager
                  .getRepository(Game)
                  .find({
                      select: { id: true, name: true },
                      where: {
                          id: In(unnamedSample.map((game) => game.gameId)),
                      },
                  })
            : [];
        const catalogNames = new Map(
            catalogGames.map((game) => [game.id, game.name]),
        );
        await appendNotificationIntent(
            this.importerNotificationRepository.manager,
            {
                id: `importer-result-${notification.id}`,
                eventType: "import.discovery-completed",
                eventVersion: 1,
                occurredAt: new Date(),
                recipientUserId: data.userId,
                actorUserId: null,
                payload: {
                    discoveryResultId: notification.id,
                    provider: data.source,
                    gameCount: discovery.games.length,
                    importedCount: notification.autoImportedCount,
                    skippedCount: notification.autoImportSkippedCount,
                    failedCount: notification.autoImportFailedCount,
                    gameSample: gameSample.map((game) => ({
                        id: game.gameId,
                        title: (
                            game.name ||
                            catalogNames.get(game.gameId) ||
                            "Game"
                        ).slice(0, 100),
                    })),
                },
            },
        );
        return notification;
    }
}
