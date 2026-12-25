import { GogSyncService } from "../../sync/gog/gog-sync.service";
import { generateChecksum } from "../../utils/checksum";
import {
    assertPlayerSyncActive,
    recordPlayerSyncStats,
} from "../../sync/player-sync-attempt";
import { OnWorkerEvent, Processor } from "@nestjs/bullmq";
import {
    PLAYTIME_WATCH_QUEUE_JOB_NAME,
    PLAYTIME_WATCH_QUEUE_NAME,
} from "./playtime-watch.constants";
import { WorkerHostProcessor } from "../../utils/WorkerHostProcessor";
import { Logger } from "@nestjs/common";
import { Job, UnrecoverableError } from "bullmq";
import { ConnectionProviderRegistry } from "../../connection/connection-provider.registry";
import { ConnectionsService } from "../../connection/connections.service";
import { EConnectionType } from "../../connection/connections.constants";
import {
    SteamSyncService,
    steamGameName,
} from "../../sync/steam/steam-sync.service";
import { PsnSyncService } from "../../sync/psn/psn-sync.service";
import { ExternalGameService } from "../../game/external-game/external-game.service";
import { EGameExternalGameCategory } from "../../game/game-repository/game-repository.constants";
import { PlaytimeService } from "../playtime.service";
import { UserPlaytimeSource } from "../playtime.constants";
import dayjs from "dayjs";
import { XboxSyncService } from "../../sync/xbox/xbox-sync.service";
import { EpicSyncService } from "../../sync/epic/epic-sync.service";
import { NintendoSyncService } from "../../sync/nintendo/nintendo-sync.service";
import {
    NINTENDO_PLATFORM_IDS,
    NINTENDO_PLATFORM_NAMES,
} from "../../sync/nintendo/nintendo-sync.types";
import { RetroAchievementsSyncService } from "../../sync/retroachievements/retroachievements-sync.service";
import { RETROACHIEVEMENTS_PLATFORM_IDS } from "../../sync/retroachievements/retroachievements-platforms";
import type { RetroAchievementsProgressEntry } from "../../sync/retroachievements/retroachievements-sync.types";
import { psnPlatformName } from "../../sync/psn/psn-platform-name";
import { registerUnmappedEpicNamespaces } from "../../sync/epic/register-unmapped-epic-namespaces";
import { ExternalGameMappingsService } from "../../game/external-game/external-game-mappings.service";
import * as process from "process";
import { seconds } from "@nestjs/throttler";
import { GameRepositoryService } from "../../game/game-repository/game-repository.service";
import { match } from "ts-pattern";
import { getPreferredXboxPlatformAbbreviation } from "../../sync/xbox/util/get-preferred-xbox-platform-abbreviation";
import { GameAchievementSyncQueueService } from "../../game/game-achievement/sync/game-achievement-sync-queue.service";
import type {
    PlaytimeWatchJob,
    PlaytimeWatchJobProgress,
} from "./playtime-watch.constants";
import {
    resolvePlaytimeStreams,
    type ImportedUserPlaytime,
    type PlaytimeStreamObservation,
    type RawPlaytimeStreamEntry,
} from "../playtime-streams";

// shortcut: 150 playtime calls per run keeps a sync within the attempt deadline; raise when larger libraries need one refresh.
const MAX_RETROACHIEVEMENTS_PLAYTIME_CALLS = 150;

@Processor(PLAYTIME_WATCH_QUEUE_NAME, {
    concurrency: 1,
    limiter:
        process.env.NODE_ENV === "development"
            ? {
                  max: 1,
                  duration: seconds(60),
              }
            : undefined,
})
export class PlaytimeWatchProcessor extends WorkerHostProcessor {
    logger = new Logger(PlaytimeWatchProcessor.name);

    constructor(
        private readonly playtimeService: PlaytimeService,
        private readonly connectionsService: ConnectionsService,
        private readonly externalGameService: ExternalGameService,
        private readonly externalGameMappingsService: ExternalGameMappingsService,
        private readonly steamSyncService: SteamSyncService,
        private readonly psnSyncService: PsnSyncService,
        private readonly xboxSyncService: XboxSyncService,
        private readonly gameRepositoryService: GameRepositoryService,
        private readonly gameAchievementSyncQueueService: GameAchievementSyncQueueService,
        private readonly registry: ConnectionProviderRegistry,
        private readonly epicSyncService: EpicSyncService,
        private readonly nintendoSyncService: NintendoSyncService,
        private readonly gogSyncService: GogSyncService,
        private readonly retroAchievementsSyncService: RetroAchievementsSyncService,
    ) {
        super();
        registry.registerSyncHandlers(EConnectionType.STEAM, {
            fetchPlaytime: (job) => this.updateSteamPlaytimeInfo(job),
        });
        registry.registerSyncHandlers(EConnectionType.PSN, {
            fetchPlaytime: (job) => this.updatePsnPlaytimeInfo(job),
        });
        registry.registerSyncHandlers(EConnectionType.XBOX, {
            fetchPlaytime: (job) => this.updateXboxPlaytimeInfo(job),
        });
        registry.registerSyncHandlers(EConnectionType.EPIC_GAMES, {
            fetchPlaytime: (job) => this.updateEpicPlaytimeInfo(job),
        });
        registry.registerSyncHandlers(EConnectionType.GOG, {
            fetchPlaytime: (job) => this.updateGogPlaytimeInfo(job),
        });
        registry.registerSyncHandlers(EConnectionType.NINTENDO, {
            fetchPlaytime: (job) => this.updateNintendoPlaytimeInfo(job),
        });
        registry.registerSyncHandlers(EConnectionType.RETROACHIEVEMENTS, {
            fetchPlaytime: (job) =>
                this.updateRetroAchievementsPlaytimeInfo(job),
        });
    }

    async updatePlaytimeInfo(
        source: string | EConnectionType,
        job: Job<PlaytimeWatchJob>,
    ) {
        const provider = this.registry.get(source);
        const handler = provider.syncHandlers?.fetchPlaytime;
        if (!provider.isPlaytimeImportViable || !handler) {
            throw new UnrecoverableError("Unsupported player source");
        }
        return handler(job);
    }

    async process(_job: Job) {
        return { outcome: "legacy-skip" };
    }

    @OnWorkerEvent("progress")
    async onProgress(job: Job<PlaytimeWatchJob>) {
        if (!(job.name === PLAYTIME_WATCH_QUEUE_JOB_NAME)) {
            return;
        }
        const userId = job.data.userId;
        const source = job.data.source;
        const { error, totalUpdatedGames, gameName, platform } =
            job.progress as PlaytimeWatchJobProgress;

        if (error) {
            this.logger.error(
                `Playtime update failed for user ${userId} in ${source}: ${error}`,
            );
            return;
        }
        if (totalUpdatedGames != undefined) {
            this.logger.log(
                `Updated ${totalUpdatedGames} games for user ${userId} in ${source}.`,
            );
            return;
        }

        if (gameName != undefined) {
            this.logger.log(
                `Updated playtime for game ${gameName} in platform ${platform} for user ${userId} in ${source}.`,
            );
        }
    }

    @OnWorkerEvent("failed")
    async onFailed(job: Job<PlaytimeWatchJob>) {
        if (!(job.name === PLAYTIME_WATCH_QUEUE_JOB_NAME)) {
            return;
        }

        const { failedReason } = job;
        const userId = job.data.userId;
        const source = job.data.source;
        this.logger.error(
            `Playtime update failed for user ${userId} in ${source}: ${failedReason}`,
        );
    }

    async updateSteamPlaytimeInfo(job: Job<PlaytimeWatchJob>) {
        const userId = job.data.userId;

        const connection =
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.STEAM,
            );

        /**
         * We list entries from both the full library and recently played games
         * endpoints to mitigate potential issues with the library endpoint after a Steam API change in
         * mid 2024, which caused many users to have no playtime info or games listed at all.
         * The recently played games endpoint is not affected by this change, but only returns games played in the last two weeks,
         * so we use it as a fallback to at least get some playtime info for affected users.
         * The recently played games endpoint also include Family Sharing games, unlike the getAllGames endpoint.
         */
        const userGames = await this.steamSyncService.getLibraryGames(
            connection.sourceUserId,
        );

        recordPlayerSyncStats({ gamesSeen: userGames.length });
        if (userGames.length === 0) {
            job.updateProgress({
                totalUpdatedGames: 0,
            } satisfies PlaytimeWatchJobProgress);
            return {
                outcome: "empty" as const,
                externalGamesProcessed: [],
            };
        }

        const gamesUids = Array.from(
            new Set(userGames.map((item) => `${item.game.id}`)),
        );

        const externalGames =
            await this.externalGameService.getExternalGamesForSourceIds(
                gamesUids,
                EGameExternalGameCategory.Steam,
            );

        const mappedUids = new Set(externalGames.map((game) => game.uid));
        const steamNames = new Map(
            userGames.map((item) => [`${item.game.id}`, steamGameName(item)]),
        );
        assertPlayerSyncActive();
        await this.externalGameService.registerUnmappedGames(
            EGameExternalGameCategory.Steam,
            gamesUids
                .filter((uid) => !mappedUids.has(uid))
                .map((sourceUid) => ({
                    sourceUid,
                    name: steamNames.get(sourceUid),
                    platforms: ["PC"],
                })),
            userId,
        );
        const userGamesByApp = Map.groupBy(userGames, (game) =>
            String(game.game.id),
        );

        const PC_PLATFORM_ID = 6;

        /**
         * In some cases, different game editions (with different app ids) point to the same gameId.
         * e.g.: Metro Exodus (AppID 412020) and Metro Exodus Enhanced Edition (AppID 1449560). <br >
         * We group so we may merge playtime for different versions.
         */
        const groupedByGameId = Map.groupBy(
            externalGames,
            (item) => item.gameId,
        );

        const existing = await this.playtimeService.findForImport(
            userId,
            UserPlaytimeSource.STEAM,
            [...groupedByGameId.keys()],
        );
        const playtimes: ImportedUserPlaytime[] = [];
        const achievementJobs: Array<{
            externalGameId: number;
            activityFingerprint: string;
        }> = [];
        for (const [gameId, items] of groupedByGameId.entries()) {
            const relatedUserGames = items.flatMap(
                (item) => userGamesByApp.get(item.uid) ?? [],
            );

            const recentPlaytimeSeconds = relatedUserGames.reduce(
                (acc, item) => {
                    return acc + item.recentMinutes * 60;
                },
                0,
            );

            const totalPlaytimeSeconds = relatedUserGames.reduce(
                (acc, item) => {
                    return acc + item.minutes * 60;
                },
                0,
            );
            const rawStreams: RawPlaytimeStreamEntry[] = items.flatMap((item) =>
                (userGamesByApp.get(item.uid) ?? []).map((userGame) => ({
                    streamKey: item.uid,
                    aliasKey: item.uid,
                    gameId,
                    platformId: PC_PLATFORM_ID,
                    totalPlaytimeSeconds: (userGame.minutes ?? 0) * 60,
                    recentPlaytimeSeconds: (userGame.recentMinutes ?? 0) * 60,
                })),
            );
            const streams = resolvePlaytimeStreams(
                UserPlaytimeSource.STEAM,
                rawStreams,
            );

            const existingPlaytimeInfo = existing.get(
                `${gameId}:${PC_PLATFORM_ID}`,
            );

            const hasChangedTotalPlaytime =
                existingPlaytimeInfo != undefined &&
                existingPlaytimeInfo.totalPlaytimeSeconds !==
                    totalPlaytimeSeconds;

            /**
             * After a recent Steam API change, most users won't have the 'lastPlayedTimestamp' defined.
             * This limits most features that rely on the 'lastPlayedDate' being present, like wrapped (recently played games).
             * We simply define the last played date as the week before last as a fallback if the user has recent playtime.
             * PS: Steam always considers the two last weeks for "recentMinutes".
             * PS2: This is also updated below if we detect the game has been played 'today'.
             */
            let lastPlayedDate: Date | undefined;
            if (recentPlaytimeSeconds) {
                const currentLastPlayedDate =
                    existingPlaytimeInfo?.lastPlayedDate
                        ? dayjs(existingPlaytimeInfo?.lastPlayedDate)
                        : null;

                const weekBeforeLast = dayjs().subtract(2, "weeks");

                // Only manually updates if the last persisted date is older than two weeks ago.
                if (
                    currentLastPlayedDate == null ||
                    weekBeforeLast.isAfter(currentLastPlayedDate)
                ) {
                    lastPlayedDate = weekBeforeLast.toDate();
                }
            }

            for (const externalGame of items) {
                achievementJobs.push({
                    externalGameId: externalGame.id,
                    activityFingerprint: generateChecksum(
                        (userGamesByApp.get(externalGame.uid) ?? []).map(
                            (game) => [
                                game.game.id,
                                game.minutes ?? 0,
                                game.recentMinutes ?? 0,
                            ],
                        ),
                    ),
                });
            }

            const playtime: ImportedUserPlaytime = {
                totalPlayCount: 0,
                ...existingPlaytimeInfo,
                gameId: gameId,
                profileUserId: userId,
                lastPlayedDate: lastPlayedDate,
                totalPlaytimeSeconds: totalPlaytimeSeconds,
                recentPlaytimeSeconds: recentPlaytimeSeconds,
                firstPlayedDate: undefined,
                source: UserPlaytimeSource.STEAM,
                platformId: PC_PLATFORM_ID,
                streams,
            };

            // We infer the game was played 'today'.
            if (hasChangedTotalPlaytime) {
                playtime.lastPlayedDate = new Date();
            }

            job.updateProgress({
                gameName: items[0].name,
                platform: "PC",
                totalPlaytimeSeconds: totalPlaytimeSeconds,
            } satisfies PlaytimeWatchJobProgress);

            assertPlayerSyncActive();
            playtimes.push(playtime);
        }
        if (achievementJobs.length > 0) {
            assertPlayerSyncActive();
            await this.gameAchievementSyncQueueService.addUserSyncJobs(
                userId,
                EConnectionType.STEAM,
                achievementJobs,
            );
        }
        await this.playtimeService.saveImported(playtimes, existing);

        job.updateProgress({
            totalUpdatedGames: groupedByGameId.size,
        } satisfies PlaytimeWatchJobProgress);
    }

    async updatePsnPlaytimeInfo(job: Job<PlaytimeWatchJob>) {
        const userId = job.data.userId;

        const connection =
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.PSN,
            );

        const [userGames, userTrophyTitles] = await Promise.all([
            this.psnSyncService.getAllGames(connection.sourceUserId),
            this.psnSyncService.getUserTrophyTitles(connection.sourceUserId),
        ]);

        recordPlayerSyncStats({ gamesSeen: userGames.length });
        if (userGames.length === 0) {
            job.updateProgress({
                totalUpdatedGames: 0,
            });
            return { outcome: "empty" as const };
        }

        const gamesUids = [
            ...new Set(userGames.map((item) => `${item.concept.id}`)),
        ];

        const externalGames =
            await this.externalGameService.getExternalGamesForSourceIds(
                gamesUids,
                EGameExternalGameCategory.PlaystationStoreUs,
            );

        const mappedUids = new Set(externalGames.map((game) => game.uid));
        const psnNames = new Map(
            userGames.map((item) => [`${item.concept.id}`, item.name]),
        );
        const groupedByConcept = Map.groupBy(userGames, (item) =>
            String(item.concept.id),
        );
        assertPlayerSyncActive();
        await this.externalGameService
            .registerUnmappedGames(
                EGameExternalGameCategory.PlaystationStoreUs,
                gamesUids
                    .filter((uid) => !mappedUids.has(uid))
                    .map((sourceUid) => ({
                        sourceUid,
                        name: psnNames.get(sourceUid),
                        platforms: [
                            ...new Set(
                                (groupedByConcept.get(sourceUid) ?? [])
                                    .map((item) =>
                                        psnPlatformName(item.category),
                                    )
                                    .filter(
                                        (name): name is string => name != null,
                                    ),
                            ),
                        ],
                    })),
                userId,
            )
            .catch((err) => this.logger.error(err));
        const platformsMap =
            await this.gameRepositoryService.getGamePlatformsMap(
                "abbreviation",
            );
        const externalByConcept = new Map(
            externalGames.map((game) => [game.uid, game]),
        );
        const trophyByIdentity = new Map(
            userTrophyTitles.map((title) => [
                `${title.npCommunicationId}:${title.npServiceName}`,
                title,
            ]),
        );
        const existing = await this.playtimeService.findForImport(
            userId,
            UserPlaytimeSource.PSN,
            externalGames.map((game) => game.gameId),
        );
        const rawStreamsByGame = new Map<number, RawPlaytimeStreamEntry[]>();
        const localGroups = new Map<
            string,
            {
                gameId: number;
                platformId: number;
                totalPlaytimeSeconds: number;
                firstPlayedDate: Date | null;
                lastPlayedDate: Date | null;
                totalPlayCount: number;
            }
        >();
        const achievementJobs: Array<{
            externalGameId: number;
            activityFingerprint: string;
        }> = [];
        let unresolved = 0;
        for (const [conceptId, titles] of groupedByConcept) {
            const relatedExternalGame = externalByConcept.get(conceptId);
            if (!relatedExternalGame) continue;
            // shortcut: the SDK exposes no concept-to-trophy association, retain persisted mappings until a verified source is available.
            const mappings = relatedExternalGame.psnExtraMappings ?? [];
            if (!mappings.length) unresolved++;
            for (const mapping of mappings)
                await this.externalGameMappingsService.upsertPsnMappings({
                    externalGameId: relatedExternalGame.id,
                    npServiceName: mapping.npServiceName,
                    npCommunicationId: mapping.npCommunicationId,
                });
            if (mappings.length) {
                const progress = mappings
                    .map((mapping) => {
                        const identity = `${mapping.npCommunicationId}:${mapping.npServiceName}`;
                        const trophy = trophyByIdentity.get(identity);
                        return [
                            identity,
                            trophy?.trophySetVersion ?? null,
                            trophy?.lastUpdatedDateTime ?? null,
                            trophy?.progress ?? null,
                            trophy?.earnedTrophies ?? null,
                        ];
                    })
                    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
                achievementJobs.push({
                    externalGameId: relatedExternalGame.id,
                    activityFingerprint: generateChecksum(progress),
                });
            }
            for (const title of titles) {
                const titleId =
                    (title as { titleId?: string }).titleId ??
                    `${conceptId}:${title.category}`;
                const targetPlatform = match(title.category)
                    .with("ps5_native_game", () => platformsMap.get("PS5")!)
                    .with("ps4_game", () => platformsMap.get("PS4")!)
                    .with("pspc_game", () => platformsMap.get("PSP")!)
                    .otherwise(() => platformsMap.get("PS3")!);
                const gameId = relatedExternalGame.gameId;
                const platformId = Number(targetPlatform.id);
                const totalPlaytimeSeconds = dayjs
                    .duration(title.playDuration)
                    .asSeconds();
                const firstPlayedDate = new Date(title.firstPlayedDateTime);
                const lastPlayedDate = new Date(title.lastPlayedDateTime);
                const gameStreams = rawStreamsByGame.get(gameId) ?? [];
                gameStreams.push({
                    streamKey: titleId,
                    aliasKey: `${titleId}:${platformId}`,
                    gameId,
                    platformId,
                    totalPlaytimeSeconds,
                    firstPlayedDate,
                    lastPlayedDate,
                    totalPlayCount: title.playCount,
                });
                rawStreamsByGame.set(gameId, gameStreams);

                const key = `${gameId}:${platformId}`;
                const group = localGroups.get(key) ?? {
                    gameId,
                    platformId,
                    totalPlaytimeSeconds: 0,
                    firstPlayedDate: null,
                    lastPlayedDate: null,
                    totalPlayCount: 0,
                };
                group.totalPlaytimeSeconds += totalPlaytimeSeconds;
                if (
                    !group.firstPlayedDate ||
                    firstPlayedDate < group.firstPlayedDate
                )
                    group.firstPlayedDate = firstPlayedDate;
                if (
                    !group.lastPlayedDate ||
                    lastPlayedDate > group.lastPlayedDate
                )
                    group.lastPlayedDate = lastPlayedDate;
                group.totalPlayCount += title.playCount;
                localGroups.set(key, group);
                job.updateProgress({
                    gameName: relatedExternalGame.name,
                    platform: targetPlatform.abbreviation,
                    totalPlaytimeSeconds,
                } satisfies PlaytimeWatchJobProgress);
                assertPlayerSyncActive();
            }
        }
        const resolvedByGame = new Map<number, PlaytimeStreamObservation[]>();
        for (const [gameId, entries] of rawStreamsByGame)
            resolvedByGame.set(
                gameId,
                resolvePlaytimeStreams(UserPlaytimeSource.PSN, entries),
            );
        const playtimes: ImportedUserPlaytime[] = [];
        for (const [key, group] of localGroups) {
            const existingPlaytimeInfo = existing.get(key);
            playtimes.push({
                ...existingPlaytimeInfo,
                gameId: group.gameId,
                firstPlayedDate: group.firstPlayedDate ?? undefined,
                lastPlayedDate: group.lastPlayedDate ?? undefined,
                profileUserId: userId,
                totalPlaytimeSeconds: group.totalPlaytimeSeconds,
                recentPlaytimeSeconds: undefined,
                totalPlayCount: group.totalPlayCount,
                source: UserPlaytimeSource.PSN,
                platformId: group.platformId,
                streams: resolvedByGame.get(group.gameId) ?? [],
            });
        }

        if (achievementJobs.length > 0) {
            assertPlayerSyncActive();
            await this.gameAchievementSyncQueueService.addUserSyncJobs(
                userId,
                EConnectionType.PSN,
                achievementJobs,
            );
        }
        await this.playtimeService.saveImported(playtimes, existing);
        if (unresolved)
            this.logger.log({
                event: "psn-unresolved-mapping",
                games: unresolved,
            });
        job.updateProgress({
            totalUpdatedGames: groupedByConcept.size,
        } satisfies PlaytimeWatchJobProgress);
    }

    async updateXboxPlaytimeInfo(job: Job<PlaytimeWatchJob>) {
        const userId = job.data.userId;

        const connection =
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.XBOX,
            );

        const allGames = await this.xboxSyncService.getAllGames(
            userId,
            connection.sourceUserId,
        );

        recordPlayerSyncStats({ gamesSeen: allGames.length });
        if (allGames.length === 0) {
            job.updateProgress({
                totalUpdatedGames: 0,
            });
            return { outcome: "empty" as const };
        }

        const sourceUids = [...new Set(allGames.map((game) => game.productId))];

        const externalGames =
            await this.externalGameService.getExternalGamesForSourceIds(
                sourceUids,
                EGameExternalGameCategory.Microsoft,
            );

        const externalByProduct = new Map(
            externalGames.map((game) => [game.uid, game]),
        );
        const xboxNames = new Map(
            allGames.map((game) => [game.productId, game.name]),
        );
        const xboxDevices = new Map(
            allGames.map((game) => [game.productId, game.devices]),
        );
        assertPlayerSyncActive();
        await this.externalGameService.registerUnmappedGames(
            EGameExternalGameCategory.Microsoft,
            sourceUids
                .filter((uid) => !externalByProduct.has(uid))
                .map((sourceUid) => ({
                    sourceUid,
                    name: xboxNames.get(sourceUid),
                    platforms: xboxDevices.get(sourceUid),
                })),
            userId,
        );
        const relevantTitles = allGames.filter((game) =>
            externalByProduct.has(game.productId),
        );
        if (relevantTitles.length > 0) {
            assertPlayerSyncActive();
            await this.gameAchievementSyncQueueService.addUserSyncJobs(
                userId,
                EConnectionType.XBOX,
                relevantTitles.map((game) => ({
                    externalGameId: externalByProduct.get(game.productId)!.id,
                    activityFingerprint: generateChecksum([
                        game.titleId,
                        game.achievement,
                        game.titleHistory?.lastTimePlayed ?? null,
                    ]),
                })),
            );
        }
        const relevantTitleIds = relevantTitles.map((game) => game.titleId);

        // A small portion of the items may not have stats, and some will not have the 'value' defined anyway.
        const playtimeStats = await this.xboxSyncService.getBatchMinutesPlayed(
            userId,
            connection.sourceUserId,
            relevantTitleIds,
        );

        const platformsMap =
            await this.gameRepositoryService.getGamePlatformsMap(
                "abbreviation",
            );

        const existing = await this.playtimeService.findForImport(
            userId,
            UserPlaytimeSource.XBOX,
            externalGames.map((game) => game.gameId),
        );
        // Missing MinutesPlayed must not prevent known recent increments from expiring.
        const localPlaytimes = new Map<string, ImportedUserPlaytime>();
        for (const playtime of existing.values()) {
            const key = `${Number(playtime.gameId)}:${Number(playtime.platformId)}`;
            localPlaytimes.set(key, {
                ...playtime,
                recentPlaytimeSeconds: undefined,
                noStreamObservation: true,
            });
        }
        const gamesByTitle = new Map(
            [...Map.groupBy(allGames, (game) => game.titleId)].map(
                ([id, games]) => [id, games[0]],
            ),
        );
        const rawStreamsByGame = new Map<number, RawPlaytimeStreamEntry[]>();
        const statsGroups = new Map<
            string,
            {
                gameId: number;
                platformId: number;
                totalPlaytimeSeconds: number;
                lastPlayedDate: Date | null;
            }
        >();
        for (const stats of playtimeStats) {
            if (stats.value == undefined) continue;

            const relevantGame = gamesByTitle.get(stats.titleid);
            if (!relevantGame) continue;
            const relevantExternalGame = externalByProduct.get(
                relevantGame.productId,
            );
            if (!relevantExternalGame) continue;

            const deviceTitles = relevantGame.devices.flat(1);

            const preferredPlatformAbbreviation =
                getPreferredXboxPlatformAbbreviation(deviceTitles);
            const preferredPlatform = platformsMap.get(
                preferredPlatformAbbreviation,
            )!;
            const gameId = Number(relevantExternalGame.gameId);
            const platformId = Number(preferredPlatform.id);
            const totalPlaytimeSeconds = Number.parseInt(stats.value) * 60;
            const playedAt = relevantGame.titleHistory?.lastTimePlayed
                ? new Date(relevantGame.titleHistory.lastTimePlayed)
                : null;
            const existingPlaytimeInfo = existing.get(
                `${gameId}:${platformId}`,
            );
            const gameStreams = rawStreamsByGame.get(gameId) ?? [];
            gameStreams.push({
                streamKey: relevantGame.titleId,
                aliasKey: relevantGame.titleId,
                gameId,
                platformId,
                totalPlaytimeSeconds,
                firstPlayedDate: undefined,
                lastPlayedDate: playedAt,
                totalPlayCount: existingPlaytimeInfo?.totalPlayCount ?? 0,
            });
            rawStreamsByGame.set(gameId, gameStreams);
            const key = `${gameId}:${platformId}`;
            const group = statsGroups.get(key) ?? {
                gameId,
                platformId,
                totalPlaytimeSeconds: 0,
                lastPlayedDate: null,
            };
            group.totalPlaytimeSeconds += totalPlaytimeSeconds;
            if (
                playedAt &&
                (!group.lastPlayedDate || playedAt > group.lastPlayedDate)
            )
                group.lastPlayedDate = playedAt;
            statsGroups.set(key, group);

            assertPlayerSyncActive();
        }
        const resolvedByGame = new Map<number, PlaytimeStreamObservation[]>();
        for (const [gameId, entries] of rawStreamsByGame)
            resolvedByGame.set(
                gameId,
                resolvePlaytimeStreams(UserPlaytimeSource.XBOX, entries),
            );
        const playtimes: ImportedUserPlaytime[] = [];
        for (const [key, group] of statsGroups) {
            const existingPlaytimeInfo = existing.get(key);
            const previousLastPlayed = existingPlaytimeInfo?.lastPlayedDate;
            const lastPlayedDate =
                group.lastPlayedDate &&
                (!previousLastPlayed ||
                    group.lastPlayedDate > previousLastPlayed)
                    ? group.lastPlayedDate
                    : (previousLastPlayed ?? null);
            localPlaytimes.set(key, {
                ...existingPlaytimeInfo,
                gameId: group.gameId,
                profileUserId: userId,
                lastPlayedDate,
                recentPlaytimeSeconds: undefined,
                totalPlaytimeSeconds: group.totalPlaytimeSeconds,
                totalPlayCount: existingPlaytimeInfo?.totalPlayCount ?? 0,
                firstPlayedDate: undefined,
                source: UserPlaytimeSource.XBOX,
                platformId: group.platformId,
                streams: resolvedByGame.get(group.gameId) ?? [],
            });
        }
        for (const playtime of localPlaytimes.values())
            playtimes.push(playtime);
        await this.playtimeService.saveImported(playtimes, existing);
    }

    async updateEpicPlaytimeInfo(job: Job<PlaytimeWatchJob>) {
        const userId = job.data.userId;

        const connection =
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.EPIC_GAMES,
            );

        const [libraryItems, playtimeEntries] = await Promise.all([
            this.epicSyncService.getLibraryItems(
                userId,
                connection.sourceUserId,
            ),
            this.epicSyncService.getPlaytime(userId, connection.sourceUserId),
        ]);

        const namespaces = [
            ...new Set(libraryItems.map((item) => item.namespace)),
        ];
        recordPlayerSyncStats({ gamesSeen: namespaces.length });
        if (namespaces.length === 0) {
            job.updateProgress({ totalUpdatedGames: 0 });
            return { outcome: "empty" as const };
        }

        const externalGames =
            await this.externalGameService.getExternalGamesForSourceIds(
                namespaces,
                EGameExternalGameCategory.EpicGamesNamespace,
            );
        const gameIdByNamespace = new Map(
            externalGames.map((game) => [game.uid, game.gameId]),
        );
        assertPlayerSyncActive();
        await registerUnmappedEpicNamespaces(
            this.externalGameService,
            this.epicSyncService,
            userId,
            connection.sourceUserId,
            libraryItems,
            namespaces.filter((namespace) => !gameIdByNamespace.has(namespace)),
        );

        // Playtime is reported per app; apps and add-ons of one namespace belong to the same game.
        const namespaceByApp = new Map(
            libraryItems.map((item) => [item.appName, item.namespace]),
        );
        const secondsByGame = new Map<number, number>();
        const PC_PLATFORM_ID = 6;
        const rawStreamsByGame = new Map<number, RawPlaytimeStreamEntry[]>();
        for (const entry of playtimeEntries) {
            const namespace = namespaceByApp.get(entry.artifactId);
            const gameId =
                namespace == undefined
                    ? undefined
                    : gameIdByNamespace.get(namespace);
            if (gameId == undefined) continue;
            secondsByGame.set(
                gameId,
                (secondsByGame.get(gameId) ?? 0) + entry.totalTime,
            );
            const streamKey = `${namespace}:${entry.artifactId}`;
            const streams = rawStreamsByGame.get(gameId) ?? [];
            streams.push({
                streamKey,
                aliasKey: streamKey,
                gameId,
                platformId: PC_PLATFORM_ID,
                totalPlaytimeSeconds: entry.totalTime,
            });
            rawStreamsByGame.set(gameId, streams);
        }
        const resolvedByGame = new Map<number, PlaytimeStreamObservation[]>();
        for (const [gameId, entries] of rawStreamsByGame)
            resolvedByGame.set(
                gameId,
                resolvePlaytimeStreams(UserPlaytimeSource.EPICGAMES, entries),
            );

        const existing = await this.playtimeService.findForImport(
            userId,
            UserPlaytimeSource.EPICGAMES,
            [...secondsByGame.keys()],
        );
        const playtimes: ImportedUserPlaytime[] = [];
        for (const [gameId, totalPlaytimeSeconds] of secondsByGame) {
            const existingPlaytimeInfo = existing.get(
                `${gameId}:${PC_PLATFORM_ID}`,
            );
            const playtime: ImportedUserPlaytime = {
                totalPlayCount: 0,
                ...existingPlaytimeInfo,
                gameId,
                profileUserId: userId,
                lastPlayedDate: existingPlaytimeInfo?.lastPlayedDate,
                totalPlaytimeSeconds,
                recentPlaytimeSeconds: undefined,
                firstPlayedDate: undefined,
                source: UserPlaytimeSource.EPICGAMES,
                platformId: PC_PLATFORM_ID,
                streams: resolvedByGame.get(gameId) ?? [],
            };
            // shortcut: Epic exposes no last played date, so it is only accurate to the sync interval; replace it if Epic exposes per-session data.
            if (
                existingPlaytimeInfo &&
                totalPlaytimeSeconds > existingPlaytimeInfo.totalPlaytimeSeconds
            ) {
                playtime.lastPlayedDate = new Date();
            }
            assertPlayerSyncActive();
            playtimes.push(playtime);
        }
        await this.playtimeService.saveImported(playtimes, existing);

        job.updateProgress({
            totalUpdatedGames: secondsByGame.size,
        } satisfies PlaytimeWatchJobProgress);
    }

    async updateGogPlaytimeInfo(job: Job<PlaytimeWatchJob>) {
        const userId = job.data.userId;
        const connection =
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.GOG,
            );
        const ids = await this.gogSyncService.getLibraryItems(
            userId,
            connection.sourceUserId,
        );
        recordPlayerSyncStats({ gamesSeen: ids.length });
        const games =
            await this.externalGameService.getExternalGamesForSourceIds(
                ids,
                EGameExternalGameCategory.Gog,
            );
        const mapped = new Set(games.map((game) => game.uid));
        await this.gogSyncService.registerUnmappedGames(
            this.externalGameService,
            userId,
            connection.sourceUserId,
            ids.filter((id) => !mapped.has(id)),
        );
        const seconds = new Map<string, number>();
        for (const id of mapped) {
            assertPlayerSyncActive();
            seconds.set(
                id,
                await this.gogSyncService.getPlaytime(
                    userId,
                    connection.sourceUserId,
                    id,
                ),
            );
        }
        const byGame = Map.groupBy(games, (game) => game.gameId);
        const existing = await this.playtimeService.findForImport(
            userId,
            UserPlaytimeSource.GOG,
            [...byGame.keys()],
        );
        const playtimes: ImportedUserPlaytime[] = [];
        for (const [gameId, mappings] of byGame) {
            const previous = existing.get(`${gameId}:6`);
            const uniqueIds = [...new Set(mappings.map((game) => game.uid))];
            const streams = resolvePlaytimeStreams(
                UserPlaytimeSource.GOG,
                uniqueIds.map((id) => ({
                    streamKey: id,
                    aliasKey: id,
                    gameId,
                    platformId: 6,
                    totalPlaytimeSeconds: seconds.get(id) ?? 0,
                })),
            );
            playtimes.push({
                totalPlayCount: 0,
                firstPlayedDate: undefined,
                lastPlayedDate: undefined,
                ...previous,
                profileUserId: userId,
                gameId,
                platformId: 6,
                source: UserPlaytimeSource.GOG,
                totalPlaytimeSeconds: uniqueIds.reduce(
                    (total, id) => total + seconds.get(id)!,
                    0,
                ),
                recentPlaytimeSeconds: undefined,
                streams,
            });
        }
        assertPlayerSyncActive();
        await this.playtimeService.saveImported(playtimes, existing);
        if (games.length > 0) {
            assertPlayerSyncActive();
            await this.gameAchievementSyncQueueService.addUserSyncJobs(
                userId,
                EConnectionType.GOG,
                games.map((game) => ({
                    externalGameId: game.id,
                    activityFingerprint: generateChecksum([
                        game.uid,
                        seconds.get(game.uid),
                    ]),
                })),
            );
        }
        await job.updateProgress({
            totalUpdatedGames: byGame.size,
        } satisfies PlaytimeWatchJobProgress);
        return { outcome: ids.length ? "complete" : "empty" };
    }

    async updateNintendoPlaytimeInfo(job: Job<PlaytimeWatchJob>) {
        const userId = job.data.userId;

        const connection =
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.NINTENDO,
            );

        const entries = await this.nintendoSyncService.getPlayHistory(
            userId,
            connection.sourceUserId,
        );
        const titleIds = [...new Set(entries.map((entry) => entry.titleId))];
        recordPlayerSyncStats({ gamesSeen: titleIds.length });
        if (titleIds.length === 0) {
            job.updateProgress({ totalUpdatedGames: 0 });
            return { outcome: "empty" as const };
        }

        const externalGames =
            await this.externalGameService.getExternalGamesForSourceIds(
                titleIds,
                EGameExternalGameCategory.NintendoTitleId,
            );
        const gameIdByTitle = new Map(
            externalGames.map((game) => [game.uid, game.gameId]),
        );
        assertPlayerSyncActive();
        const unmapped = titleIds.filter((id) => !gameIdByTitle.has(id));
        if (unmapped.length > 0) {
            await this.externalGameService.registerUnmappedGames(
                EGameExternalGameCategory.NintendoTitleId,
                unmapped.map((sourceUid) => ({
                    sourceUid,
                    name: entries.find(
                        (entry) =>
                            entry.titleId === sourceUid && entry.titleName,
                    )?.titleName,
                    platforms: [
                        ...new Set(
                            entries
                                .filter((entry) => entry.titleId === sourceUid)
                                .map(
                                    (entry) =>
                                        NINTENDO_PLATFORM_NAMES[entry.platform],
                                ),
                        ),
                    ],
                })),
                userId,
            );
        }

        // Entries of one game and platform (e.g. several titles mapped to one game) are combined.
        const combined = new Map<
            string,
            {
                gameId: number;
                platformId: number;
                seconds: number;
                firstPlayedDate?: Date;
                lastPlayedDate?: Date;
            }
        >();
        const rawStreamsByGame = new Map<number, RawPlaytimeStreamEntry[]>();
        for (const entry of entries) {
            const gameId = gameIdByTitle.get(entry.titleId);
            if (gameId == undefined) continue;
            const platformId = NINTENDO_PLATFORM_IDS[entry.platform];
            const key = `${gameId}:${platformId}`;
            const item = combined.get(key) ?? {
                gameId,
                platformId,
                seconds: 0,
            };
            item.seconds += entry.minutes * 60;
            if (
                entry.firstPlayedAt &&
                (!item.firstPlayedDate ||
                    entry.firstPlayedAt < item.firstPlayedDate)
            )
                item.firstPlayedDate = entry.firstPlayedAt;
            if (
                entry.lastPlayedAt &&
                (!item.lastPlayedDate ||
                    entry.lastPlayedAt > item.lastPlayedDate)
            )
                item.lastPlayedDate = entry.lastPlayedAt;
            combined.set(key, item);
            const gameStreams = rawStreamsByGame.get(gameId) ?? [];
            gameStreams.push({
                streamKey: entry.titleId,
                aliasKey: `${entry.titleId}:${platformId}`,
                gameId,
                platformId,
                totalPlaytimeSeconds: entry.minutes * 60,
                firstPlayedDate: entry.firstPlayedAt ?? null,
                lastPlayedDate: entry.lastPlayedAt ?? null,
            });
            rawStreamsByGame.set(gameId, gameStreams);
        }
        const resolvedByGame = new Map<number, PlaytimeStreamObservation[]>();
        for (const [gameId, rawEntries] of rawStreamsByGame)
            resolvedByGame.set(
                gameId,
                resolvePlaytimeStreams(UserPlaytimeSource.NSWITCH, rawEntries),
            );

        const existing = await this.playtimeService.findForImport(
            userId,
            UserPlaytimeSource.NSWITCH,
            [...new Set([...combined.values()].map((item) => item.gameId))],
        );
        const playtimes: ImportedUserPlaytime[] = [];
        for (const [key, item] of combined) {
            const existingPlaytimeInfo = existing.get(key);
            assertPlayerSyncActive();
            playtimes.push({
                totalPlayCount: 0,
                ...existingPlaytimeInfo,
                gameId: item.gameId,
                profileUserId: userId,
                firstPlayedDate: item.firstPlayedDate,
                lastPlayedDate: item.lastPlayedDate,
                totalPlaytimeSeconds: item.seconds,
                recentPlaytimeSeconds: undefined,
                source: UserPlaytimeSource.NSWITCH,
                platformId: item.platformId,
                streams: resolvedByGame.get(item.gameId) ?? [],
            });
        }
        await this.playtimeService.saveImported(playtimes, existing);

        job.updateProgress({
            totalUpdatedGames: combined.size,
        } satisfies PlaytimeWatchJobProgress);
    }

    async updateRetroAchievementsPlaytimeInfo(job: Job<PlaytimeWatchJob>) {
        const userId = job.data.userId;

        const connection =
            await this.connectionsService.findOneByUserIdAndTypeOrFail(
                userId,
                EConnectionType.RETROACHIEVEMENTS,
            );

        const entries = await this.retroAchievementsSyncService.getLibrary(
            connection.sourceUserId,
        );
        recordPlayerSyncStats({ gamesSeen: entries.length });
        if (entries.length === 0) {
            job.updateProgress({ totalUpdatedGames: 0 });
            return { outcome: "empty" as const };
        }

        const sourceUids = entries.map((entry) => String(entry.gameId));
        const externalGames =
            await this.externalGameService.getExternalGamesForSourceIds(
                sourceUids,
                EGameExternalGameCategory.RetroAchievements,
            );
        const mappedUids = new Set(externalGames.map((game) => game.uid));
        const entryBySourceUid = new Map(
            entries.map((entry) => [String(entry.gameId), entry]),
        );
        assertPlayerSyncActive();
        await this.externalGameService.registerUnmappedGames(
            EGameExternalGameCategory.RetroAchievements,
            sourceUids
                .filter((uid) => !mappedUids.has(uid))
                .map((sourceUid) => ({
                    sourceUid,
                    name: entryBySourceUid.get(sourceUid)?.title,
                    platforms: [entryBySourceUid.get(sourceUid)!.consoleName],
                })),
            userId,
        );

        const achievementJobs = externalGames.flatMap((externalGame) => {
            const entry = entryBySourceUid.get(externalGame.uid);
            if (!entry) return [];
            return [
                {
                    externalGameId: externalGame.id,
                    activityFingerprint: generateChecksum([
                        entry.numAwarded,
                        entry.numAwardedHardcore,
                        entry.lastAwardedAt?.toISOString() ?? null,
                        entry.maxPossible,
                    ]),
                },
            ];
        });
        if (achievementJobs.length > 0) {
            assertPlayerSyncActive();
            await this.gameAchievementSyncQueueService.addUserSyncJobs(
                userId,
                EConnectionType.RETROACHIEVEMENTS,
                achievementJobs,
            );
        }

        const recentlyPlayed =
            await this.retroAchievementsSyncService.getRecentlyPlayed(
                connection.sourceUserId,
            );

        const groups = new Map<
            string,
            {
                key: string;
                gameId: number;
                platformId: number;
                entries: Map<number, RetroAchievementsProgressEntry>;
            }
        >();
        for (const externalGame of externalGames) {
            const entry = entryBySourceUid.get(externalGame.uid);
            if (!entry) continue;
            const platformId = RETROACHIEVEMENTS_PLATFORM_IDS[entry.consoleId];
            if (platformId == undefined) continue;
            const key = `${externalGame.gameId}:${platformId}`;
            let group = groups.get(key);
            if (!group) {
                group = {
                    key,
                    gameId: externalGame.gameId,
                    platformId,
                    entries: new Map(),
                };
                groups.set(key, group);
            }
            if (!group.entries.has(entry.gameId))
                group.entries.set(entry.gameId, entry);
        }

        const existing = await this.playtimeService.findForImport(
            userId,
            UserPlaytimeSource.RETROACHIEVEMENTS,
            [...new Set([...groups.values()].map((group) => group.gameId))],
        );
        // The desktop can have the current row of a game; the streams still say
        // when RetroAchievements last saw it.
        const lastSeen = await this.playtimeService.findLastPlayedByStreams(
            userId,
            UserPlaytimeSource.RETROACHIEVEMENTS,
        );
        const selected = [...groups.values()]
            .map((group) => {
                const groupEntries = [...group.entries.values()];
                let recentDate: Date | undefined;
                let lastAwardedAt: Date | undefined;
                for (const entry of groupEntries) {
                    const played = recentlyPlayed.get(entry.gameId);
                    if (played && (!recentDate || played > recentDate))
                        recentDate = played;
                    if (
                        entry.lastAwardedAt &&
                        (!lastAwardedAt || entry.lastAwardedAt > lastAwardedAt)
                    )
                        lastAwardedAt = entry.lastAwardedAt;
                }
                const existingPlaytimeInfo = existing.get(group.key);
                const seenAt = lastSeen.has(group.key)
                    ? lastSeen.get(group.key)
                    : existingPlaytimeInfo?.lastPlayedDate;
                return {
                    ...group,
                    groupEntries,
                    activity: recentDate ?? lastAwardedAt,
                    existingPlaytimeInfo,
                    needsFetch:
                        (existingPlaytimeInfo == undefined &&
                            !lastSeen.has(group.key)) ||
                        (recentDate != undefined &&
                            (seenAt == undefined || recentDate > seenAt)),
                };
            })
            .filter((group) => group.needsFetch)
            .sort(
                (a, b) =>
                    (b.activity?.getTime() ?? 0) - (a.activity?.getTime() ?? 0),
            );

        const playtimes: ImportedUserPlaytime[] = [];
        let apiCalls = 0;
        try {
            for (const group of selected) {
                assertPlayerSyncActive();
                if (
                    apiCalls + group.groupEntries.length >
                    MAX_RETROACHIEVEMENTS_PLAYTIME_CALLS
                )
                    break;
                let totalPlaytimeSeconds = 0;
                const rawStreams: RawPlaytimeStreamEntry[] = [];
                for (const entry of group.groupEntries) {
                    assertPlayerSyncActive();
                    const progress =
                        await this.retroAchievementsSyncService.getGameProgress(
                            connection.sourceUserId,
                            entry.gameId,
                        );
                    apiCalls++;
                    totalPlaytimeSeconds += progress.playtimeSeconds;
                    const streamKey = `${entry.gameId}:${entry.consoleId}`;
                    rawStreams.push({
                        streamKey,
                        aliasKey: streamKey,
                        gameId: group.gameId,
                        platformId: group.platformId,
                        totalPlaytimeSeconds: progress.playtimeSeconds,
                        lastPlayedDate:
                            recentlyPlayed.get(entry.gameId) ??
                            entry.lastAwardedAt ??
                            null,
                    });
                }
                let lastPlayedDate = group.activity;
                if (
                    group.existingPlaytimeInfo?.lastPlayedDate &&
                    (!lastPlayedDate ||
                        group.existingPlaytimeInfo.lastPlayedDate >
                            lastPlayedDate)
                ) {
                    lastPlayedDate = group.existingPlaytimeInfo.lastPlayedDate;
                }
                playtimes.push({
                    totalPlayCount: 0,
                    ...group.existingPlaytimeInfo,
                    gameId: group.gameId,
                    profileUserId: userId,
                    firstPlayedDate: undefined,
                    lastPlayedDate,
                    totalPlaytimeSeconds,
                    recentPlaytimeSeconds: undefined,
                    source: UserPlaytimeSource.RETROACHIEVEMENTS,
                    platformId: group.platformId,
                    streams: resolvePlaytimeStreams(
                        UserPlaytimeSource.RETROACHIEVEMENTS,
                        rawStreams,
                    ),
                });
            }
        } catch (error) {
            if (playtimes.length > 0) {
                try {
                    await this.playtimeService.saveImported(
                        playtimes,
                        existing,
                    );
                } catch {
                    // The attempt deadline can refuse the write; keep the original error.
                }
            }
            throw error;
        }
        if (playtimes.length > 0) {
            await this.playtimeService.saveImported(playtimes, existing);
        }
        job.updateProgress({
            totalUpdatedGames: playtimes.length,
        } satisfies PlaytimeWatchJobProgress);
    }
}
