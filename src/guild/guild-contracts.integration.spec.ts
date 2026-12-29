import "reflect-metadata";
import { randomUUID } from "node:crypto";
import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
    VersioningType,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { DataSource } from "typeorm";
import {
    addTransactionalDataSource,
    deleteDataSourceByName,
    initializeTransactionalContext,
    StorageDriver,
} from "typeorm-transactional";
import { createAwardsTestDatabase } from "../../test/awards/awards-test-database";
import { AchievementsProgressService } from "../achievements/achievements-progress.service";
import { AuthGuard } from "../auth/auth.guard";
import { BillingService } from "../billing/billing.service";
import { CollectionEntryStatus } from "../collections/collections-entries/collections-entries.constants";
import type { CollectionEntryStatusHistorySource } from "../collections/collections-entries/collections-entries.constants";
import { LevelService } from "../level/level.service";
import { UserLevel } from "../level/entities/user-level.entity";
import { DesktopPlaytimeService } from "../playtime/desktop-playtime.service";
import { PlaytimeHistoryService } from "../playtime/playtime-history.service";
import { PlaytimeService } from "../playtime/playtime.service";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { UserPlaytimeHistory } from "../playtime/entity/user-playtime-history.entity";
import { UserPlaytimeStreamState } from "../playtime/entity/user-playtime-stream-state.entity";
import { Profile } from "../profile/entities/profile.entity";
import { YearGoal } from "../recap/entity/year-goal.entity";
import { RecapGoalsService } from "../recap/recap-goals.service";
import { IgdbPlaytimeSyncService } from "../sync/igdb/playtime/igdb-playtime-sync.service";
import { GameTimeToBeat } from "../playtime/entity/game-time-to-beat.entity";
import { TimeToBeatService } from "../playtime/time-to-beat/time-to-beat.service";
import { GuildBoardEntry } from "./entities/guild-board-entry.entity";
import { GuildContract } from "./entities/guild-contract.entity";
import { GuildProfile } from "./entities/guild-profile.entity";
import { GuildReward } from "./entities/guild-reward.entity";
import { GuildAccessGuard } from "./guild-access.guard";
import { GuildAccessService } from "./guild-access.service";
import { GuildBoardService } from "./guild-board.service";
import { GuildBountiesService } from "./guild-bounties.service";
import { GuildChainsService } from "./guild-chains.service";
import { GuildContractEvaluatorService } from "./guild-contract-evaluator.service";
import { GuildContractsService } from "./guild-contracts.service";
import { GuildEmporiumService } from "./guild-emporium.service";
import { GuildPassportService } from "./guild-passport.service";
import {
    GuildBoardCycle,
    GuildCategory,
    GuildConsumableKey,
    GuildContractStatus,
    GuildEventStatus,
    GuildObjectiveType,
    GuildRank,
    GuildRewardKind,
    GuildRewardRarity,
    GUILD_RANK_PROMOTION_REWARDS,
    GuildSealReason,
    currentMonthKey,
    currentWeekStart,
    DAY_MS,
    LinaPose,
    LinaTrigger,
} from "./guild.constants";
import { GuildProfileService } from "./guild-profile.service";
import { GuildRewardsService } from "./guild-rewards.service";
import { GuildTimeToBeatService } from "./guild-time-to-beat.service";
import { GuildController } from "./guild.controller";
import { LinaReceptionService } from "./lina-reception.service";
import type {
    CanActivate,
    ExecutionContext,
    INestApplication,
} from "@nestjs/common";

const NOW = new Date("2026-06-17T12:00:00Z");
const WEEK_START = "2026-06-15";

@Injectable()
class TestSessionGuard implements CanActivate {
    canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest();
        const userId = req.headers["x-test-user"];
        if (typeof userId === "string" && userId) {
            req.session = {
                user: { id: userId, role: "user" },
                getUserId: () => userId,
            };
        }
        return true;
    }
}

const rejectionOf = (promise: Promise<unknown>) =>
    promise.then(
        () => null,
        (error) => error,
    );

const kindForRewardKey = (key: string): GuildRewardKind => {
    if (key.startsWith("frame_")) return GuildRewardKind.AVATAR_FRAME;
    if (key.startsWith("decor_")) return GuildRewardKind.TAVERN_DECOR;
    if (key.startsWith("license_")) return GuildRewardKind.LICENSE_THEME;
    if (key.startsWith("stamp_")) return GuildRewardKind.STAMP_STYLE;
    return GuildRewardKind.TITLE;
};

describe("Guild contracts (integration)", () => {
    jest.setTimeout(120000);

    const database = `guild_test_contracts_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    let db: Awaited<ReturnType<typeof createAwardsTestDatabase>>;
    let source: DataSource;
    let app: INestApplication;
    let profiles: GuildProfileService;
    let lina: LinaReceptionService;
    let board: GuildBoardService;
    let rewards: GuildRewardsService;
    let evaluator: GuildContractEvaluatorService;
    let contracts: GuildContractsService;
    let desktop: DesktopPlaytimeService;
    let levelService: LevelService;
    let rawTimeToBeat: TimeToBeatService;
    let nextGameId = 7_100_000;
    let nextPlatformId = 7_200_000;
    let nextTaxonomyId = 7_300_000;
    const slots = new Map<string, number>();
    const getTimesToBeat = jest.fn();

    beforeAll(async () => {
        initializeTransactionalContext({
            storageDriver: StorageDriver.ASYNC_LOCAL_STORAGE,
        });
        db = await createAwardsTestDatabase(database);
        source = db.source;
        addTransactionalDataSource(source);

        const achievements = new AchievementsProgressService(
            source,
            new LevelService(source.getRepository(UserLevel)),
            { register: jest.fn() } as any,
        );
        levelService = new LevelService(source.getRepository(UserLevel));
        profiles = new GuildProfileService(
            source.getRepository(GuildProfile),
            source.getRepository(Profile),
            source,
            new RecapGoalsService(source.getRepository(YearGoal), source),
        );
        lina = new LinaReceptionService(source, profiles);
        rawTimeToBeat = new TimeToBeatService(
            source.getRepository(GameTimeToBeat),
            {
                getTimesToBeat,
            } as unknown as IgdbPlaytimeSyncService,
        );
        const timeToBeat = new GuildTimeToBeatService(rawTimeToBeat);
        board = new GuildBoardService(source, timeToBeat);
        rewards = new GuildRewardsService(source, achievements);
        const playtimeHistory = new PlaytimeHistoryService(
            source.getRepository(UserPlaytimeHistory),
            {} as any,
        );
        evaluator = new GuildContractEvaluatorService(
            source,
            timeToBeat,
            playtimeHistory,
        );
        desktop = new DesktopPlaytimeService(
            source.getRepository(UserPlaytimeStreamState),
            new PlaytimeService(
                source.getRepository(UserPlaytime),
                playtimeHistory,
            ),
        );
        contracts = new GuildContractsService(
            source,
            profiles,
            board,
            rewards,
            evaluator,
            lina,
            levelService,
            achievements,
            timeToBeat,
        );

        // The test schema is synchronized from entities, so the migration's Rank
        // promotion packages are recreated here for claim receipts.
        for (const keys of Object.values(GUILD_RANK_PROMOTION_REWARDS)) {
            for (const key of keys) {
                await source.getRepository(GuildReward).save({
                    id: randomUUID(),
                    key,
                    kind: kindForRewardKey(key),
                    achievementId: null,
                    inChestPool: false,
                    chestBonusXp: 0,
                    chestBonusSeals: 0,
                    rarity: GuildRewardRarity.RARE,
                    consumableKey: null,
                    isActive: true,
                });
            }
        }

        const access = new GuildAccessService(new ConfigService({}), {
            isSupporter: jest.fn(async () => false),
        } as unknown as BillingService);
        const moduleRef = await Test.createTestingModule({
            controllers: [GuildController],
            providers: [
                { provide: GuildAccessService, useValue: access },
                { provide: GuildContractsService, useValue: contracts },
                { provide: GuildBoardService, useValue: board },
                { provide: GuildProfileService, useValue: profiles },
                { provide: GuildRewardsService, useValue: rewards },
                { provide: GuildEmporiumService, useValue: {} },
                { provide: GuildPassportService, useValue: {} },
                { provide: GuildChainsService, useValue: {} },
                { provide: GuildBountiesService, useValue: {} },
                GuildAccessGuard,
            ],
        })
            .overrideGuard(AuthGuard)
            .useValue(new TestSessionGuard())
            .compile();
        app = moduleRef.createNestApplication();
        app.enableVersioning({
            type: VersioningType.URI,
            defaultVersion: "1",
        });
        await app.init();
    });

    afterAll(async () => {
        rawTimeToBeat?.onModuleDestroy();
        await app?.close();
        deleteDataSourceByName("default");
        await db?.destroy();
    });

    beforeEach(async () => {
        getTimesToBeat.mockReset();
        getTimesToBeat.mockResolvedValue([]);
        await rawTimeToBeat.flushWarmQueue();
        getTimesToBeat.mockReset();
        getTimesToBeat.mockResolvedValue([]);
    });

    async function user() {
        const userId = randomUUID();
        await source.query(
            "INSERT INTO profile (userId, username, createdAt) VALUES (?, ?, ?)",
            [
                userId,
                `u-${userId.slice(0, 8)}`,
                new Date("2025-01-02T03:04:05Z"),
            ],
        );
        await source.query("INSERT INTO library (userId) VALUES (?)", [userId]);
        return userId;
    }

    async function game(name?: string) {
        const id = nextGameId++;
        await source.query(
            "INSERT INTO game (id, name, slug) VALUES (?, ?, ?)",
            [id, name ?? `Game ${id}`, `game-${id}`],
        );
        return id;
    }

    async function entry(
        userId: string,
        gameId: number,
        values: {
            status?: CollectionEntryStatus;
            createdAt?: Date;
            plannedAt?: Date;
            startedAt?: Date;
            finishedAt?: Date;
            droppedAt?: Date;
            occurredAt?: Date;
            source?: CollectionEntryStatusHistorySource;
        } = {},
    ) {
        const id = randomUUID();
        const createdAt = values.createdAt ?? new Date("2026-06-01T00:00:00Z");
        await source.query(
            `INSERT INTO collection_entry
                (id, gameId, libraryUserId, status, createdAt, plannedAt, startedAt, finishedAt, droppedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                id,
                gameId,
                userId,
                values.status ?? CollectionEntryStatus.PLANNED,
                createdAt,
                values.plannedAt ?? null,
                values.startedAt ?? null,
                values.finishedAt ?? null,
                values.droppedAt ?? null,
            ],
        );
        await statusHistory(
            userId,
            gameId,
            values.status ?? CollectionEntryStatus.PLANNED,
            values.occurredAt ?? values.finishedAt ?? createdAt,
            values.source,
            id,
        );
        return id;
    }

    /** One server-dated status transition, as the application writes it. */
    async function statusHistory(
        userId: string,
        gameId: number,
        toStatus: CollectionEntryStatus,
        occurredAt: Date,
        historySource: CollectionEntryStatusHistorySource = "manual",
        collectionEntryId: string | null = null,
    ) {
        await source.query(
            `INSERT INTO collection_entry_status_history
                (libraryUserId, gameId, collectionEntryId, fromStatus, toStatus, source, occurredAt)
             VALUES (?, ?, ?, NULL, ?, ?, ?)`,
            [
                userId,
                gameId,
                collectionEntryId,
                toStatus,
                historySource,
                occurredAt,
            ],
        );
    }

    async function finishEntry(
        userId: string,
        gameId: number,
        occurredAt: Date,
        historySource: CollectionEntryStatusHistorySource = "manual",
    ) {
        await source.query(
            "UPDATE collection_entry SET status = ?, finishedAt = ? WHERE libraryUserId = ? AND gameId = ?",
            [CollectionEntryStatus.FINISHED, occurredAt, userId, gameId],
        );
        await statusHistory(
            userId,
            gameId,
            CollectionEntryStatus.FINISHED,
            occurredAt,
            historySource,
        );
    }

    async function review(
        userId: string,
        gameId: number,
        collectionEntryId: string,
        createdAt: Date,
        content = "A substantive review with enough detail. ".repeat(3),
    ) {
        const id = randomUUID();
        await source.query(
            `INSERT INTO review
                (id, content, rating, gameId, profileUserId, collectionEntryId, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                id,
                content,
                4,
                gameId,
                userId,
                collectionEntryId,
                createdAt,
                createdAt,
            ],
        );
        return id;
    }

    async function playtime(
        userId: string,
        gameId: number,
        totalPlaytimeSeconds: number,
        lastPlayedDate = NOW,
    ) {
        const platformId = nextPlatformId++;
        await source.query(
            "INSERT IGNORE INTO game_platform (id, name) VALUES (?, ?)",
            [platformId, "PC"],
        );
        await source.query(
            `INSERT INTO user_playtime
                (source, profileUserId, gameId, totalPlaytimeSeconds, lastPlayedDate, platformId)
             VALUES ('steam', ?, ?, ?, ?, ?)`,
            [userId, gameId, totalPlaytimeSeconds, lastPlayedDate, platformId],
        );
    }

    async function platform() {
        const id = nextPlatformId++;
        await source.query(
            "INSERT IGNORE INTO game_platform (id, name) VALUES (?, ?)",
            [id, "PC"],
        );
        return id;
    }

    async function observation(
        userId: string,
        gameId: number,
        platformId: number,
        totalPlaytimeSeconds: number,
        createdAt: Date,
    ) {
        await source.query(
            `INSERT INTO user_playtime_history
                (source, profileUserId, gameId, totalPlaytimeSeconds, recentPlaytimeSeconds,
                 lastPlayedDate, firstPlayedDate, totalPlayCount, platformId, checksum, createdAt, updatedAt)
             VALUES ('steam', ?, ?, ?, 0, ?, NULL, 1, ?, NULL, ?, ?)`,
            [
                userId,
                gameId,
                totalPlaytimeSeconds,
                createdAt,
                platformId,
                createdAt,
                createdAt,
            ],
        );
    }

    async function gameGenre(gameId: number) {
        const id = nextTaxonomyId++;
        await source.query("INSERT INTO game_genre (id, name) VALUES (?, ?)", [
            id,
            `Genre ${id}`,
        ]);
        await source.query(
            "INSERT INTO game_genres_game_genre (gameId, gameGenreId) VALUES (?, ?)",
            [gameId, id],
        );
        return id;
    }

    async function gameTheme(gameId: number) {
        const id = nextTaxonomyId++;
        await source.query("INSERT INTO game_theme (id, name) VALUES (?, ?)", [
            id,
            `Theme ${id}`,
        ]);
        await source.query(
            "INSERT INTO game_themes_game_theme (gameId, gameThemeId) VALUES (?, ?)",
            [gameId, id],
        );
        return id;
    }

    async function gameKeyword(gameId: number) {
        const id = nextTaxonomyId++;
        await source.query(
            "INSERT INTO game_keyword (id, name) VALUES (?, ?)",
            [id, `Keyword ${id}`],
        );
        await source.query(
            "INSERT INTO game_keywords_game_keyword (gameId, gameKeywordId) VALUES (?, ?)",
            [gameId, id],
        );
        return id;
    }

    async function timeToBeat(gameId: number, normallySeconds: number) {
        await source.query(
            `INSERT INTO game_time_to_beat
                (gameId, hastilySeconds, normallySeconds, completelySeconds, submitCount, fetchedAt)
             VALUES (?, NULL, ?, NULL, 10, ?)
             ON DUPLICATE KEY UPDATE normallySeconds = VALUES(normallySeconds), fetchedAt = VALUES(fetchedAt)`,
            [gameId, normallySeconds, NOW],
        );
    }

    async function makeReward(
        kind: GuildRewardKind,
        overrides: Partial<GuildReward> = {},
    ) {
        const id = randomUUID();
        return source.getRepository(GuildReward).save({
            id,
            key: `${kind}_${id.slice(0, 8)}`,
            kind,
            achievementId: null,
            inChestPool: false,
            chestBonusXp: 0,
            isActive: true,
            ...overrides,
        });
    }

    async function makeBadge() {
        const definitionId = randomUUID();
        await source.query(
            `INSERT INTO achievement_definition
                (id, name, description, category, metric, criteria, icon, isHidden, status, publishedAt)
             VALUES (?, 'Guild Badge', 'Guild Badge', 0, 'manual', '{}', '{}', 0, 'published', ?)`,
            [definitionId, NOW],
        );
        await source.query(
            "INSERT INTO achievement_tier (definitionId, level, threshold, expReward, obtainedCount) VALUES (?, 1, 1, 0, 0)",
            [definitionId],
        );
        return makeReward(GuildRewardKind.BADGE, {
            achievementId: definitionId,
        });
    }

    async function boardEntry(
        userId: string,
        overrides: {
            templateKey?: string;
            category?: GuildCategory;
            rank?: GuildRank;
            xpReward?: number;
            sealsReward?: number;
            objectiveType?: GuildObjectiveType;
            targetCount?: number;
            criteria?: Record<string, unknown>;
            bonusObjective?: Record<string, unknown> | null;
            requiresTargetGame?: boolean;
            rewardId?: string | null;
            isQuick?: boolean;
            weekStart?: string;
            cycle?: GuildBoardCycle;
            periodKey?: string;
            expiresAt?: Date;
        } = {},
    ) {
        const id = randomUUID();
        const weekStart = overrides.weekStart ?? WEEK_START;
        const slotKey = `${userId}:${weekStart}`;
        const slotIndex = slots.get(slotKey) ?? 0;
        slots.set(slotKey, slotIndex + 1);
        await source.query(
            `INSERT INTO guild_board_entry
                (id, profileUserId, weekStart, cycle, periodKey, slotIndex, category, templateKey, \`rank\`, xpReward,
                 sealsReward, objectiveType, targetCount, criteria, bonusObjective, candidateGames,
                 requiresTargetGame, rewardId, isRecommended, isQuick, expiresAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 0, ?, ?)`,
            [
                id,
                userId,
                weekStart,
                overrides.cycle ?? GuildBoardCycle.WEEKLY,
                overrides.periodKey ?? null,
                slotIndex,
                overrides.category ?? GuildCategory.WEEKLY,
                overrides.templateKey ?? "weekend_sprint",
                overrides.rank ?? GuildRank.D,
                overrides.xpReward ?? 140,
                overrides.sealsReward ?? 0,
                overrides.objectiveType ?? GuildObjectiveType.FINISH_GAME,
                overrides.targetCount ?? 1,
                JSON.stringify(overrides.criteria ?? {}),
                overrides.bonusObjective
                    ? JSON.stringify(overrides.bonusObjective)
                    : null,
                overrides.requiresTargetGame ?? false,
                overrides.rewardId ?? null,
                overrides.isQuick ?? true,
                overrides.expiresAt ?? new Date("2026-06-22T03:00:00.000Z"),
            ],
        );
        return source.getRepository(GuildBoardEntry).findOneByOrFail({ id });
    }

    async function event(
        overrides: {
            objectiveType?: GuildObjectiveType;
            targetCount?: number;
            criteria?: Record<string, unknown>;
            xpReward?: number;
            rewardId?: string | null;
            startsAt?: Date;
            endsAt?: Date;
            status?: GuildEventStatus;
        } = {},
    ) {
        const id = randomUUID();
        await source.query(
            `INSERT INTO guild_event
                (id, slug, title, description, \`rank\`, xpReward, objectiveType, targetCount, criteria,
                 rewardId, startsAt, endsAt, status, publishedAt, createdAt, updatedAt)
             VALUES (?, ?, 'Metroidvania Month', 'Finish a Metroidvania.', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                id,
                `event-${id.slice(0, 8)}`,
                GuildRank.D,
                overrides.xpReward ?? 120,
                overrides.objectiveType ?? GuildObjectiveType.FINISH_GAME,
                overrides.targetCount ?? 1,
                JSON.stringify(overrides.criteria ?? {}),
                overrides.rewardId ?? null,
                overrides.startsAt ?? new Date(NOW.getTime() - DAY_MS),
                overrides.endsAt ?? new Date(NOW.getTime() + 7 * DAY_MS),
                overrides.status ?? GuildEventStatus.PUBLISHED,
                NOW,
                NOW,
                NOW,
            ],
        );
        return id;
    }

    async function insertContract(
        userId: string,
        values: {
            status?: GuildContractStatus;
            expiresAt?: Date | null;
            xpReward?: number;
            sealsReward?: number;
            objectiveType?: GuildObjectiveType;
            progressCurrent?: number;
            progressTarget?: number;
            readyAt?: Date | null;
            bonusObjective?: Record<string, unknown> | null;
            bonusCompleted?: boolean;
            eventId?: string | null;
            targetGameId?: number | null;
            criteria?: Record<string, unknown>;
        } = {},
    ) {
        const id = randomUUID();
        const status = values.status ?? GuildContractStatus.ACTIVE;
        await source.query(
            `INSERT INTO guild_contract
                (id, profileUserId, boardEntryId, eventId, category, templateKey, \`rank\`, xpReward,
                 sealsReward, objectiveType, criteria, bonusObjective, bonusCompleted, targetGameId,
                 progressCurrent, progressTarget, status, rewardId, claimPayload, acceptedAt, readyAt,
                 claimedAt, expiresAt)
             VALUES (?, ?, NULL, ?, ?, 'weekend_sprint', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL,
                     NULL, ?, ?, NULL, ?)`,
            [
                id,
                userId,
                values.eventId ?? null,
                GuildCategory.WEEKLY,
                GuildRank.D,
                values.xpReward ?? 140,
                values.sealsReward ?? 0,
                values.objectiveType ?? GuildObjectiveType.FINISH_GAME,
                JSON.stringify(values.criteria ?? {}),
                values.bonusObjective
                    ? JSON.stringify(values.bonusObjective)
                    : null,
                values.bonusCompleted ? 1 : 0,
                values.targetGameId ?? null,
                values.progressCurrent ?? 0,
                values.progressTarget ?? 1,
                status,
                NOW,
                values.readyAt ??
                    (status === GuildContractStatus.READY_TO_CLAIM
                        ? NOW
                        : null),
                values.expiresAt === undefined ? null : values.expiresAt,
            ],
        );
        return id;
    }

    async function contractOf(contractId: string) {
        return source
            .getRepository(GuildContract)
            .findOneByOrFail({ id: contractId });
    }

    async function outboxFor(contractId: string) {
        const rows: Array<{ payload: unknown }> = await source.query(
            "SELECT payload FROM notification_outbox WHERE eventType = ?",
            ["guild.contract-ready"],
        );
        return rows.filter((row) => {
            const payload =
                typeof row.payload === "string"
                    ? JSON.parse(row.payload)
                    : (row.payload as Record<string, unknown>);
            return payload?.contractId === contractId;
        });
    }

    /** Accepts a deep-dive quest, finishes its target and evaluates it to ready. */
    async function readyContract(
        userId: string,
        options: {
            xpReward?: number;
            rank?: GuildRank;
            rewardId?: string | null;
        } = {},
    ) {
        const gameId = await game();
        await entry(userId, gameId, {
            status: CollectionEntryStatus.PLAYING,
        });
        const quest = await boardEntry(userId, {
            templateKey: "deep_dive",
            category: GuildCategory.LIBRARY,
            rank: options.rank ?? GuildRank.B,
            xpReward: options.xpReward ?? 250,
            requiresTargetGame: true,
            isQuick: false,
            rewardId: options.rewardId ?? null,
        });
        const { contract } = await contracts.acceptContract(
            userId,
            { boardEntryId: quest.id, targetGameId: gameId },
            NOW,
        );
        await finishEntry(userId, gameId, new Date(NOW.getTime() + 60_000));
        await evaluator.evaluateUserContracts(
            userId,
            new Date(NOW.getTime() + 120_000),
        );
        return contract.id;
    }

    describe("acceptance validation", () => {
        it("requires exactly one source and a valid target for requiresTargetGame quests", async () => {
            const userId = await user();
            const gameId = await game();
            const quest = await boardEntry(userId, {
                templateKey: "forgotten_relic",
                category: GuildCategory.LIBRARY,
                rank: GuildRank.B,
                xpReward: 250,
                requiresTargetGame: true,
                isQuick: false,
            });

            await expect(
                contracts.acceptContract(userId, {}, NOW),
            ).rejects.toBeInstanceOf(BadRequestException);
            await expect(
                contracts.acceptContract(
                    userId,
                    {
                        boardEntryId: quest.id,
                        eventId: await event(),
                        targetGameId: gameId,
                    },
                    NOW,
                ),
            ).rejects.toBeInstanceOf(BadRequestException);
            await expect(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: quest.id },
                    NOW,
                ),
            ).rejects.toBeInstanceOf(BadRequestException);

            // A finished game is never an eligible target.
            await entry(userId, gameId, {
                status: CollectionEntryStatus.FINISHED,
            });
            await expect(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: quest.id, targetGameId: gameId },
                    NOW,
                ),
            ).rejects.toBeInstanceOf(BadRequestException);

            // Stale backlog game is eligible.
            const staleGameId = await game();
            await entry(userId, staleGameId, {
                status: CollectionEntryStatus.PLANNED,
                plannedAt: new Date("2024-01-01T00:00:00Z"),
            });
            const accepted = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id, targetGameId: staleGameId },
                NOW,
            );
            expect(accepted.contract.targetGameId).toBe(staleGameId);
            expect(accepted.contract.progressCurrent).toBe(0);
            expect(accepted.contract.progressTarget).toBe(1);
            expect(accepted.contract.status).toBe(GuildContractStatus.ACTIVE);
            expect(accepted.lina).toBeDefined();
        });

        it("rejects a target game finished in the past after a status change", async () => {
            const userId = await user();
            const gameId = await game();
            await entry(userId, gameId, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date("2025-01-01T00:00:00Z"),
            });
            await source.query(
                "UPDATE collection_entry SET status = ? WHERE libraryUserId = ? AND gameId = ?",
                [CollectionEntryStatus.PLAYING, userId, gameId],
            );
            const quest = await boardEntry(userId, {
                templateKey: "deep_dive",
                category: GuildCategory.LIBRARY,
                requiresTargetGame: true,
                isQuick: false,
            });

            await expect(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: quest.id, targetGameId: gameId },
                    NOW,
                ),
            ).rejects.toBeInstanceOf(BadRequestException);
        });

        it("accepts a finished target game on a write_review event contract", async () => {
            const userId = await user();
            const gameId = await game();
            await entry(userId, gameId, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date("2025-01-01T00:00:00Z"),
            });
            const eventId = await event({
                objectiveType: GuildObjectiveType.WRITE_REVIEW,
            });

            const accepted = await contracts.acceptContract(
                userId,
                { eventId, targetGameId: gameId },
                NOW,
            );
            expect(accepted.contract.targetGameId).toBe(gameId);
            expect(accepted.contract.objectiveType).toBe(
                GuildObjectiveType.WRITE_REVIEW,
            );
        });

        it("sets board contract deadlines relative to acceptance", async () => {
            const userId = await user();
            const libraryQuest = await boardEntry(userId, {
                templateKey: "deep_dive",
                category: GuildCategory.LIBRARY,
                isQuick: false,
            });
            const library = await contracts.acceptContract(
                userId,
                { boardEntryId: libraryQuest.id },
                NOW,
            );
            expect(library.contract.expiresAt!.getTime()).toBe(
                NOW.getTime() + 21 * DAY_MS,
            );

            const weeklyQuest = await boardEntry(userId);
            const weekly = await contracts.acceptContract(
                userId,
                { boardEntryId: weeklyQuest.id },
                NOW,
            );
            expect(weekly.contract.expiresAt!.getTime()).toBe(
                NOW.getTime() + 7 * DAY_MS,
            );
        });

        it("rejects targets that do not satisfy genre, keyword and TTB criteria", async () => {
            const userId = await user();
            const matchingGame = await game();
            const genreId = await gameGenre(matchingGame);
            await timeToBeat(matchingGame, 6 * 60 * 60);

            const withoutGenre = await game();
            await timeToBeat(withoutGenre, 6 * 60 * 60);

            const finishQuest = await boardEntry(userId, {
                templateKey: "short_caravan",
                criteria: { genreIds: [genreId], maxTimeToBeatHours: 8 },
                xpReward: 150,
            });
            await expect(
                contracts.acceptContract(
                    userId,
                    {
                        boardEntryId: finishQuest.id,
                        targetGameId: withoutGenre,
                    },
                    NOW,
                ),
            ).rejects.toBeInstanceOf(BadRequestException);

            const tooLong = await game();
            await gameGenre(tooLong);
            await timeToBeat(tooLong, 10 * 60 * 60);
            await expect(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: finishQuest.id, targetGameId: tooLong },
                    NOW,
                ),
            ).rejects.toBeInstanceOf(BadRequestException);

            // A cached 0s time-to-beat is not a valid short game.
            const zeroTimeToBeat = await game();
            await source.query(
                "INSERT INTO game_genres_game_genre (gameId, gameGenreId) VALUES (?, ?)",
                [zeroTimeToBeat, genreId],
            );
            await timeToBeat(zeroTimeToBeat, 0);
            await expect(
                contracts.acceptContract(
                    userId,
                    {
                        boardEntryId: finishQuest.id,
                        targetGameId: zeroTimeToBeat,
                    },
                    NOW,
                ),
            ).rejects.toBeInstanceOf(BadRequestException);

            const accepted = await contracts.acceptContract(
                userId,
                { boardEntryId: finishQuest.id, targetGameId: matchingGame },
                NOW,
            );
            expect(accepted.contract.targetGameId).toBe(matchingGame);

            const keywordId = await gameKeyword(matchingGame);
            const reviewQuest = await boardEntry(userId, {
                templateKey: "on_duty_critic",
                category: GuildCategory.GAMENODE,
                objectiveType: GuildObjectiveType.WRITE_REVIEW,
                criteria: { keywordIds: [keywordId] },
                xpReward: 120,
            });
            await expect(
                contracts.acceptContract(
                    userId,
                    {
                        boardEntryId: reviewQuest.id,
                        targetGameId: withoutGenre,
                    },
                    NOW,
                ),
            ).rejects.toBeInstanceOf(BadRequestException);
            const reviewAccepted = await contracts.acceptContract(
                userId,
                { boardEntryId: reviewQuest.id, targetGameId: matchingGame },
                NOW,
            );
            expect(reviewAccepted.contract.objectiveType).toBe(
                GuildObjectiveType.WRITE_REVIEW,
            );
        });

        it("enforces the 3-contract cap under parallel accepts", async () => {
            const userId = await user();
            await insertContract(userId);
            await insertContract(userId);

            const firstQuest = await boardEntry(userId);
            const secondQuest = await boardEntry(userId);
            const results = await Promise.allSettled([
                contracts.acceptContract(
                    userId,
                    { boardEntryId: firstQuest.id },
                    NOW,
                ),
                contracts.acceptContract(
                    userId,
                    { boardEntryId: secondQuest.id },
                    NOW,
                ),
            ]);

            const fulfilled = results.filter(
                (result) => result.status === "fulfilled",
            );
            const rejected = results.filter(
                (result): result is PromiseRejectedResult =>
                    result.status === "rejected",
            );
            expect(fulfilled).toHaveLength(1);
            expect(rejected).toHaveLength(1);
            expect(rejected[0].reason).toBeInstanceOf(ConflictException);
            expect(
                (rejected[0].reason.getResponse() as { code?: string }).code,
            ).toBe("guild_active_contract_limit_reached");

            const rows: Array<{ total: number }> = await source.query(
                "SELECT COUNT(*) AS total FROM guild_contract WHERE profileUserId = ? AND status IN (?, ?)",
                [
                    userId,
                    GuildContractStatus.ACTIVE,
                    GuildContractStatus.READY_TO_CLAIM,
                ],
            );
            expect(Number(rows[0].total)).toBe(3);
        });

        it("rejects duplicate concurrent accepts of the same quest", async () => {
            const userId = await user();
            const quest = await boardEntry(userId);
            const [first, second] = await Promise.allSettled([
                contracts.acceptContract(
                    userId,
                    { boardEntryId: quest.id },
                    NOW,
                ),
                contracts.acceptContract(
                    userId,
                    { boardEntryId: quest.id },
                    NOW,
                ),
            ]);

            const rejected =
                first.status === "rejected"
                    ? first
                    : second.status === "rejected"
                      ? second
                      : null;
            expect(
                [first.status, second.status].filter(
                    (status) => status === "fulfilled",
                ),
            ).toHaveLength(1);
            expect(rejected?.reason).toBeInstanceOf(ConflictException);
            expect(
                (
                    (rejected?.reason as ConflictException).getResponse() as {
                        code?: string;
                    }
                ).code,
            ).toBe("guild_contract_already_exists");

            const rows: Array<{ total: number }> = await source.query(
                "SELECT COUNT(*) AS total FROM guild_contract WHERE profileUserId = ? AND boardEntryId = ?",
                [userId, quest.id],
            );
            expect(Number(rows[0].total)).toBe(1);
        });

        it("binds a target game only on single-game finish quests", async () => {
            const userId = await user();
            const multiGameEvent = await event({ targetCount: 2 });
            const gameId = await game();
            const error = await rejectionOf(
                contracts.acceptContract(
                    userId,
                    { eventId: multiGameEvent, targetGameId: gameId },
                    NOW,
                ),
            );
            expect(error).toBeInstanceOf(BadRequestException);
            expect(error.message).toBe(
                "targetGameId cannot be set on multi-game finish quests.",
            );

            const accepted = await contracts.acceptContract(
                userId,
                { eventId: multiGameEvent },
                NOW,
            );
            expect(accepted.contract.targetGameId).toBeNull();
            expect(accepted.contract.progressTarget).toBe(2);

            const singleGameEvent = await event({ targetCount: 1 });
            const singleGameId = await game();
            const bound = await contracts.acceptContract(
                userId,
                { eventId: singleGameEvent, targetGameId: singleGameId },
                NOW,
            );
            expect(bound.contract.targetGameId).toBe(singleGameId);
        });

        it("enforces recent_dust staleness and criteria.status on accept", async () => {
            const userId = await user();
            const fresh = await game();
            await entry(userId, fresh, {
                status: CollectionEntryStatus.PLANNED,
                plannedAt: new Date(NOW.getTime() - 30 * DAY_MS),
            });
            const quest = await boardEntry(userId, {
                templateKey: "recent_dust",
                category: GuildCategory.LIBRARY,
                objectiveType: GuildObjectiveType.FINISH_GAME,
                requiresTargetGame: true,
            });

            const tooFresh = await rejectionOf(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: quest.id, targetGameId: fresh },
                    NOW,
                ),
            );
            expect(tooFresh).toBeInstanceOf(BadRequestException);
            expect(tooFresh.message).toBe(
                "This game is not an eligible stale backlog game.",
            );

            const dusty = await game();
            await entry(userId, dusty, {
                status: CollectionEntryStatus.PLANNED,
                plannedAt: new Date(NOW.getTime() - 120 * DAY_MS),
            });
            const accepted = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id, targetGameId: dusty },
                NOW,
            );
            expect(accepted.contract.targetGameId).toBe(dusty);

            // `criteria.status` is enforced against the library entry on accept.
            const droppedOnly = await boardEntry(userId, {
                templateKey: "recent_dust",
                category: GuildCategory.LIBRARY,
                objectiveType: GuildObjectiveType.FINISH_GAME,
                requiresTargetGame: true,
                criteria: { status: CollectionEntryStatus.DROPPED },
            });
            const wrongStatus = await rejectionOf(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: droppedOnly.id, targetGameId: dusty },
                    NOW,
                ),
            );
            expect(wrongStatus).toBeInstanceOf(BadRequestException);
            expect(wrongStatus.message).toBe(
                "This game does not match the quest criteria.",
            );
        });

        it("enforces ancient_fossil staleness with the veteran-library fallback", async () => {
            const userId = await user();
            // A six-month-old account: the 730-day veteran fallback never applies.
            await source.query(
                "UPDATE profile SET createdAt = ? WHERE userId = ?",
                [new Date(NOW.getTime() - 180 * DAY_MS), userId],
            );
            const quest = await boardEntry(userId, {
                templateKey: "ancient_fossil",
                category: GuildCategory.MONTHLY,
                cycle: GuildBoardCycle.MONTHLY,
                periodKey: currentMonthKey(NOW),
                weekStart: `${currentMonthKey(NOW)}-01`,
                expiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
                rank: GuildRank.A,
                objectiveType: GuildObjectiveType.FINISH_GAME,
                requiresTargetGame: true,
            });
            const oneYear = await game();
            await entry(userId, oneYear, {
                status: CollectionEntryStatus.PLANNED,
                plannedAt: new Date(NOW.getTime() - 365 * DAY_MS),
            });
            const tooYoung = await rejectionOf(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: quest.id, targetGameId: oneYear },
                    NOW,
                ),
            );
            expect(tooYoung).toBeInstanceOf(BadRequestException);
            expect(tooYoung.message).toBe(
                "This game is not an eligible stale backlog game.",
            );

            // A library older than 2 years accepts a 730-day untouched game.
            const veteranId = await user();
            await source.query(
                "UPDATE profile SET createdAt = ? WHERE userId = ?",
                [new Date(NOW.getTime() - 800 * DAY_MS), veteranId],
            );
            const twoYears = await game();
            await entry(veteranId, twoYears, {
                status: CollectionEntryStatus.DROPPED,
                plannedAt: new Date(NOW.getTime() - 740 * DAY_MS),
            });
            const veteranQuest = await boardEntry(veteranId, {
                templateKey: "ancient_fossil",
                category: GuildCategory.MONTHLY,
                cycle: GuildBoardCycle.MONTHLY,
                periodKey: currentMonthKey(NOW),
                weekStart: `${currentMonthKey(NOW)}-01`,
                expiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
                rank: GuildRank.A,
                objectiveType: GuildObjectiveType.FINISH_GAME,
                requiresTargetGame: true,
            });
            const accepted = await contracts.acceptContract(
                veteranId,
                { boardEntryId: veteranQuest.id, targetGameId: twoYears },
                NOW,
            );
            expect(accepted.contract.targetGameId).toBe(twoYears);
        });

        it("accepts an ONGOING game for deep_dive", async () => {
            const userId = await user();
            const gameId = await game();
            await entry(userId, gameId, {
                status: CollectionEntryStatus.ONGOING,
            });
            const quest = await boardEntry(userId, {
                templateKey: "deep_dive",
                category: GuildCategory.LIBRARY,
                objectiveType: GuildObjectiveType.FINISH_GAME,
                requiresTargetGame: true,
            });

            const accepted = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id, targetGameId: gameId },
                NOW,
            );
            expect(accepted.contract.targetGameId).toBe(gameId);
        });
    });

    describe("dynamic active contract cap", () => {
        it("allows a Rank B member a 4th contract but not a 5th", async () => {
            const userId = await user();
            await source.query(
                "INSERT INTO guild_profile (profileUserId, xp, `rank`) VALUES (?, ?, ?)",
                [userId, 2_000, GuildRank.B],
            );
            await insertContract(userId);
            await insertContract(userId);
            await insertContract(userId);

            const fourthQuest = await boardEntry(userId);
            const fourth = await contracts.acceptContract(
                userId,
                { boardEntryId: fourthQuest.id },
                NOW,
            );
            expect(fourth.contract.status).toBe(GuildContractStatus.ACTIVE);

            const fifthQuest = await boardEntry(userId);
            const error = await rejectionOf(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: fifthQuest.id },
                    NOW,
                ),
            );
            expect(error).toBeInstanceOf(ConflictException);
            expect((error.getResponse() as { code?: string }).code).toBe(
                "guild_active_contract_limit_reached",
            );
        });

        it("grants a temporary 5th slot with an active extra_slot_permit", async () => {
            const userId = await user();
            await source.query(
                "INSERT INTO guild_profile (profileUserId, xp, `rank`, extraSlotPermitWeekStart) VALUES (?, ?, ?, ?)",
                [userId, 2_000, GuildRank.B, currentWeekStart(NOW)],
            );
            await insertContract(userId);
            await insertContract(userId);
            await insertContract(userId);

            for (let index = 0; index < 2; index++) {
                const quest = await boardEntry(userId);
                await contracts.acceptContract(
                    userId,
                    { boardEntryId: quest.id },
                    NOW,
                );
            }

            const sixthQuest = await boardEntry(userId);
            const error = await rejectionOf(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: sixthQuest.id },
                    NOW,
                ),
            );
            expect(error).toBeInstanceOf(ConflictException);
            expect((error.getResponse() as { code?: string }).code).toBe(
                "guild_active_contract_limit_reached",
            );
        });
    });

    describe("Monthly Expeditions and extended criteria", () => {
        it("accepts the current Monthly Expedition and rejects a past month", async () => {
            const userId = await user();
            const monthKey = currentMonthKey(NOW);
            const monthly = await boardEntry(userId, {
                templateKey: "deep_critic_anthology",
                category: GuildCategory.MONTHLY,
                rank: GuildRank.A,
                xpReward: 650,
                sealsReward: 100,
                objectiveType: GuildObjectiveType.WRITE_REVIEW,
                targetCount: 5,
                criteria: { minReviewChars: 250 },
                cycle: GuildBoardCycle.MONTHLY,
                periodKey: monthKey,
                weekStart: `${monthKey}-01`,
                expiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
            });

            const accepted = await contracts.acceptContract(
                userId,
                { boardEntryId: monthly.id },
                NOW,
            );
            expect(accepted.contract.status).toBe(GuildContractStatus.ACTIVE);
            expect(accepted.contract.sealsReward).toBe(100);

            const stale = await boardEntry(userId, {
                category: GuildCategory.MONTHLY,
                cycle: GuildBoardCycle.MONTHLY,
                periodKey: "2026-05",
                weekStart: "2026-05-01",
                expiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
            });
            const error = await rejectionOf(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: stale.id },
                    NOW,
                ),
            );
            expect(error).toBeInstanceOf(BadRequestException);
        });

        it("rejects a target game outside the extended criteria", async () => {
            const userId = await user();
            const shortGame = await game();
            await timeToBeat(shortGame, 10 * 60 * 60);
            const longGame = await game();
            await timeToBeat(longGame, 40 * 60 * 60);
            const quest = await boardEntry(userId, {
                templateKey: "the_colossus",
                category: GuildCategory.MONTHLY,
                rank: GuildRank.A,
                xpReward: 750,
                requiresTargetGame: true,
                criteria: { minTimeToBeatHours: 35 },
            });

            const error = await rejectionOf(
                contracts.acceptContract(
                    userId,
                    { boardEntryId: quest.id, targetGameId: shortGame },
                    NOW,
                ),
            );
            expect(error).toBeInstanceOf(BadRequestException);

            const accepted = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id, targetGameId: longGame },
                NOW,
            );
            expect(accepted.contract.targetGameId).toBe(longGame);
        });

        it("snapshots Seals and bonus objectives on accept, defaulting legacy events by rank", async () => {
            const userId = await user();
            const quest = await boardEntry(userId, {
                sealsReward: 35,
                bonusObjective: {
                    type: "finish_before_half_deadline",
                    bonusXp: 30,
                    bonusSeals: 10,
                },
            });
            const accepted = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id },
                NOW,
            );
            expect(accepted.contract.sealsReward).toBe(35);
            expect(accepted.contract.bonusObjective).toMatchObject({
                type: "finish_before_half_deadline",
                bonusSeals: 10,
            });
            expect(accepted.contract.bonusCompleted).toBe(false);
            expect(accepted.contract.extendedCount).toBe(0);

            const legacyEvent = await event({ xpReward: 120 });
            const eventAccepted = await contracts.acceptContract(
                userId,
                { eventId: legacyEvent },
                NOW,
            );
            expect(eventAccepted.contract.sealsReward).toBe(20);
            expect(eventAccepted.contract.bonusObjective).toBeNull();
        });
    });

    describe("Hourglass extensions", () => {
        const grantHourglass = (userId: string, quantity = 1) =>
            source.query(
                `INSERT INTO guild_consumable_inventory (profileUserId, consumableKey, quantity, updatedAt)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)`,
                [userId, GuildConsumableKey.HOURGLASS, quantity, NOW],
            );

        it("adds 7 days once, consumes one hourglass and resets expiringNotifiedAt", async () => {
            const userId = await user();
            await profiles.ensureProfile(userId);
            const expiresAt = new Date(NOW.getTime() + 2 * DAY_MS);
            const contractId = await insertContract(userId, { expiresAt });
            await source.query(
                "UPDATE guild_contract SET expiringNotifiedAt = ? WHERE id = ?",
                [NOW, contractId],
            );
            await grantHourglass(userId);

            const extended = await contracts.extendContract(
                userId,
                contractId,
                NOW,
            );
            expect(extended.contract.expiresAt!.getTime()).toBe(
                expiresAt.getTime() + 7 * DAY_MS,
            );
            expect(extended.contract.extendedCount).toBe(1);
            const [stored] = await source.query(
                "SELECT expiringNotifiedAt FROM guild_contract WHERE id = ?",
                [contractId],
            );
            expect(stored.expiringNotifiedAt).toBeNull();
            expect(extended.usedFreeMonthlyHourglass).toBe(false);
            expect(extended.remainingHourglasses).toBe(0);

            const second = await rejectionOf(
                contracts.extendContract(userId, contractId, NOW),
            );
            expect(second).toBeInstanceOf(ConflictException);
            expect((second.getResponse() as { code?: string }).code).toBe(
                "guild_contract_already_extended",
            );
        });

        it("uses the free Rank A monthly Hourglass only once per month", async () => {
            const userId = await user();
            await source.query(
                "INSERT INTO guild_profile (profileUserId, xp, `rank`) VALUES (?, ?, ?)",
                [userId, 4_000, GuildRank.A],
            );
            const first = await insertContract(userId, {
                expiresAt: new Date(NOW.getTime() + DAY_MS),
            });
            const free = await contracts.extendContract(userId, first, NOW);
            expect(free.usedFreeMonthlyHourglass).toBe(true);
            expect(free.remainingHourglasses).toBe(0);

            const [profile] = await source.query(
                "SELECT freeHourglassMonthKey FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(profile.freeHourglassMonthKey).toBe(currentMonthKey(NOW));

            const second = await insertContract(userId, {
                expiresAt: new Date(NOW.getTime() + DAY_MS),
            });
            const error = await rejectionOf(
                contracts.extendContract(userId, second, NOW),
            );
            expect(error).toBeInstanceOf(ConflictException);
            expect((error.getResponse() as { code?: string }).code).toBe(
                "guild_consumable_not_owned",
            );
        });

        it("caps event contract extensions at endsAt + 7 days", async () => {
            const userId = await user();
            await profiles.ensureProfile(userId);
            const endsAt = new Date(NOW.getTime() + 2 * DAY_MS);
            const eventId = await event({ endsAt });
            const contractId = await insertContract(userId, {
                eventId,
                expiresAt: endsAt,
            });
            await grantHourglass(userId);

            const extended = await contracts.extendContract(
                userId,
                contractId,
                NOW,
            );
            expect(extended.contract.expiresAt!.getTime()).toBe(
                endsAt.getTime() + 7 * DAY_MS,
            );
        });

        it("rejects the extension when no Hourglass is available", async () => {
            const userId = await user();
            await profiles.ensureProfile(userId);
            const contractId = await insertContract(userId, {
                expiresAt: new Date(NOW.getTime() + DAY_MS),
            });
            const error = await rejectionOf(
                contracts.extendContract(userId, contractId, NOW),
            );
            expect(error).toBeInstanceOf(ConflictException);
            expect((error.getResponse() as { code?: string }).code).toBe(
                "guild_consumable_not_owned",
            );
        });
    });

    describe("Lina contract triggers", () => {
        it("returns the acceptance confirmation without touching lastVisitedAt", async () => {
            const userId = await user();
            await profiles.ensureProfile(userId);
            const lastVisitedAt = new Date(NOW.getTime() - 2 * DAY_MS);
            await source.query(
                "UPDATE guild_profile SET lastVisitedAt = ? WHERE profileUserId = ?",
                [lastVisitedAt, userId],
            );
            const gameId = await game();
            const quest = await boardEntry(userId, {
                category: GuildCategory.LIBRARY,
                templateKey: "weekend_sprint",
            });

            const accepted = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id, targetGameId: gameId },
                NOW,
            );

            expect(accepted.lina).toMatchObject({
                trigger: LinaTrigger.CONTRACT_ACCEPTED,
                pose: LinaPose.HAPPY,
                context: {
                    contractId: accepted.contract.id,
                    category: GuildCategory.LIBRARY,
                    templateKey: "weekend_sprint",
                    eventId: null,
                    targetGameId: gameId,
                    targetGameName: `Game ${gameId}`,
                },
            });

            const [stored] = await source.query(
                "SELECT lastVisitedAt FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(new Date(stored.lastVisitedAt).getTime()).toBe(
                lastVisitedAt.getTime(),
            );
        });

        it("returns the claim celebration context without touching lastVisitedAt", async () => {
            const userId = await user();
            await source.query(
                "INSERT INTO guild_profile (profileUserId, xp, `rank`) VALUES (?, ?, ?)",
                [userId, 100, GuildRank.E],
            );
            const contractId = await readyContract(userId, { xpReward: 250 });
            const lastVisitedAt = new Date(NOW.getTime() - 2 * DAY_MS);
            await source.query(
                "UPDATE guild_profile SET lastVisitedAt = ? WHERE profileUserId = ?",
                [lastVisitedAt, userId],
            );

            const claim = await contracts.claimContract(
                userId,
                contractId,
                NOW,
            );

            expect(claim.lina).toMatchObject({
                trigger: LinaTrigger.RANK_PROMOTED,
                pose: LinaPose.HAPPY,
                context: {
                    contractId,
                    xpAwarded: 250,
                    rankBefore: GuildRank.E,
                    rankAfter: GuildRank.D,
                    rankedUp: true,
                },
            });

            const [stored] = await source.query(
                "SELECT lastVisitedAt FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(new Date(stored.lastVisitedAt).getTime()).toBe(
                lastVisitedAt.getTime(),
            );
        });
    });

    describe("post-acceptance timestamp boundary", () => {
        it("ignores finishes committed before acceptedAt and counts later ones", async () => {
            const userId = await user();
            const quest = await boardEntry(userId, { targetCount: 2 });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id },
                NOW,
            );

            const earlyGame = await game();
            await entry(userId, earlyGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date(NOW.getTime() - 60_000),
            });
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 60_000),
            );
            expect((await contractOf(contract.id)).progressCurrent).toBe(0);
            expect((await contractOf(contract.id)).status).toBe(
                GuildContractStatus.ACTIVE,
            );

            const laterGame = await game();
            await entry(userId, laterGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date(NOW.getTime() + 5 * 60_000),
            });
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 10 * 60_000),
            );
            const updated = await contractOf(contract.id);
            expect(updated.progressCurrent).toBe(1);
            expect(updated.status).toBe(GuildContractStatus.ACTIVE);
        });

        it("counts a finish exactly at the evaluation instant but not a later one", async () => {
            const userId = await user();
            const quest = await boardEntry(userId, { targetCount: 2 });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id },
                NOW,
            );

            const futureGame = await game();
            await entry(userId, futureGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date(NOW.getTime() + 60_000),
            });
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 30_000),
            );
            let stored = await contractOf(contract.id);
            expect(stored.progressCurrent).toBe(0);
            expect(stored.status).toBe(GuildContractStatus.ACTIVE);

            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 60_000),
            );
            stored = await contractOf(contract.id);
            expect(stored.progressCurrent).toBe(1);
            expect(stored.status).toBe(GuildContractStatus.ACTIVE);
        });
    });

    describe("acceptance serialization", () => {
        it("rejects an accept whose event was archived while waiting for the lock", async () => {
            const userId = await user();
            await profiles.ensureProfile(userId);
            const eventId = await event();

            const runner = source.createQueryRunner();
            await runner.connect();
            await runner.startTransaction();
            await runner.query(
                "SELECT id FROM guild_event WHERE id = ? FOR UPDATE",
                [eventId],
            );

            const pending = rejectionOf(
                contracts.acceptContract(userId, { eventId }, NOW),
            );
            await new Promise((resolve) => setImmediate(resolve));
            await runner.query(
                "UPDATE guild_event SET status = ? WHERE id = ?",
                [GuildEventStatus.ARCHIVED, eventId],
            );
            await runner.commitTransaction();
            await runner.release();

            expect(await pending).toBeInstanceOf(NotFoundException);
            const rows: Array<{ total: number }> = await source.query(
                "SELECT COUNT(*) AS total FROM guild_contract WHERE profileUserId = ?",
                [userId],
            );
            expect(Number(rows[0].total)).toBe(0);
        });

        it("accepts an unchanged published event after the lock is released", async () => {
            const userId = await user();
            await profiles.ensureProfile(userId);
            const eventId = await event();

            const runner = source.createQueryRunner();
            await runner.connect();
            await runner.startTransaction();
            await runner.query(
                "SELECT id FROM guild_event WHERE id = ? FOR UPDATE",
                [eventId],
            );

            const pending = contracts.acceptContract(userId, { eventId }, NOW);
            await new Promise((resolve) => setImmediate(resolve));
            await runner.commitTransaction();
            await runner.release();

            const accepted = await pending;
            expect(accepted.contract.eventId).toBe(eventId);
            expect(accepted.contract.status).toBe(GuildContractStatus.ACTIVE);
        });

        it("captures acceptedAt after waiting for the profile lock", async () => {
            const userId = await user();
            await profiles.ensureProfile(userId);
            const quest = await boardEntry(userId, {
                weekStart: currentWeekStart(new Date()),
                targetCount: 2,
                expiresAt: new Date(Date.now() + 7 * DAY_MS),
            });

            const runner = source.createQueryRunner();
            await runner.connect();
            await runner.startTransaction();
            await runner.query(
                "SELECT profileUserId FROM guild_profile WHERE profileUserId = ? FOR UPDATE",
                [userId],
            );

            const pending = contracts.acceptContract(userId, {
                boardEntryId: quest.id,
            });
            await new Promise((resolve) => setImmediate(resolve));

            const duringWaitGame = await game();
            const duringWaitFinish = new Date(
                Math.ceil(Date.now() / 1000) * 1000,
            );
            await entry(userId, duringWaitGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: duringWaitFinish,
            });
            // Lets the wall clock pass the finish, so the post-lock acceptedAt is strictly later.
            await new Promise((resolve) => setTimeout(resolve, 1_200));

            await runner.commitTransaction();
            await runner.release();

            const { contract } = await pending;
            const stored = await contractOf(contract.id);
            expect(stored.acceptedAt.getTime()).toBeGreaterThan(
                duringWaitFinish.getTime(),
            );

            await evaluator.evaluateUserContracts(
                userId,
                new Date(stored.acceptedAt.getTime() + 60_000),
            );
            expect((await contractOf(contract.id)).progressCurrent).toBe(0);
            expect((await contractOf(contract.id)).status).toBe(
                GuildContractStatus.ACTIVE,
            );

            const afterAcceptGame = await game();
            await entry(userId, afterAcceptGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date(stored.acceptedAt.getTime() + 60_000),
            });
            await evaluator.evaluateUserContracts(
                userId,
                new Date(stored.acceptedAt.getTime() + 120_000),
            );
            const updated = await contractOf(contract.id);
            expect(updated.progressCurrent).toBe(1);
            expect(updated.status).toBe(GuildContractStatus.ACTIVE);
        });
    });

    describe("evaluation", () => {
        it("moves a targeted finish contract to ready once with one outbox intent", async () => {
            const userId = await user();
            const gameId = await game();
            await entry(userId, gameId, {
                status: CollectionEntryStatus.PLAYING,
            });
            const quest = await boardEntry(userId, {
                templateKey: "deep_dive",
                category: GuildCategory.LIBRARY,
                requiresTargetGame: true,
                rank: GuildRank.C,
                xpReward: 200,
            });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id, targetGameId: gameId },
                NOW,
            );

            await finishEntry(userId, gameId, new Date(NOW.getTime() + 60_000));
            const evaluationNow = new Date(NOW.getTime() + 120_000);
            await Promise.all([
                evaluator.evaluateUserContracts(userId, evaluationNow),
                evaluator.evaluateUserContracts(userId, evaluationNow),
            ]);

            const updated = await contractOf(contract.id);
            expect(updated.status).toBe(GuildContractStatus.READY_TO_CLAIM);
            expect(updated.progressCurrent).toBe(1);
            expect(updated.readyAt).not.toBeNull();
            expect(await outboxFor(contract.id)).toHaveLength(1);

            await evaluator.evaluateUserContracts(userId, evaluationNow);
            expect(await outboxFor(contract.id)).toHaveLength(1);
        });

        it("counts only first manual finishes inside the contract window", async () => {
            const userId = await user();
            const quest = await boardEntry(userId, { targetCount: 5 });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id },
                NOW,
            );

            // Re-finishing a game first finished before the contract never counts.
            const oldGame = await game();
            await entry(userId, oldGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date("2024-01-01T00:00:00Z"),
            });
            await statusHistory(
                userId,
                oldGame,
                CollectionEntryStatus.PLANNED,
                new Date(NOW.getTime() + 30_000),
            );
            await statusHistory(
                userId,
                oldGame,
                CollectionEntryStatus.FINISHED,
                new Date(NOW.getTime() + 60_000),
            );

            // Imports and related-entry propagation never progress a contract.
            const imported = await game();
            await entry(userId, imported, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date(NOW.getTime() + 120_000),
                source: "import",
            });
            const related = await game();
            await entry(userId, related, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date(NOW.getTime() + 180_000),
                source: "related",
            });

            const manual = await game();
            await entry(userId, manual, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date(NOW.getTime() + 240_000),
            });

            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 300_000),
            );
            const updated = await contractOf(contract.id);
            expect(updated.progressCurrent).toBe(1);
            expect(updated.status).toBe(GuildContractStatus.ACTIVE);
        });

        it("counts distinct substantive reviews only", async () => {
            const userId = await user();
            const quest = await boardEntry(userId, {
                templateKey: "on_duty_critic",
                category: GuildCategory.GAMENODE,
                objectiveType: GuildObjectiveType.WRITE_REVIEW,
                targetCount: 3,
                criteria: {},
            });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id },
                NOW,
            );
            // One library holds one entry per game, so a user can review a game only once.
            // Three different games exercise the distinct-game count.
            const firstGame = await game();
            const secondGame = await game();
            const thirdGame = await game();
            const entryId = await entry(userId, firstGame);
            const secondEntryId = await entry(userId, secondGame);
            const thirdEntryId = await entry(userId, thirdGame);

            await review(
                userId,
                firstGame,
                entryId,
                new Date(NOW.getTime() + 60_000),
                "  short review  ",
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 120_000),
            );
            expect((await contractOf(contract.id)).progressCurrent).toBe(0);

            await review(
                userId,
                secondGame,
                secondEntryId,
                new Date(NOW.getTime() + 180_000),
                "x".repeat(80),
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 240_000),
            );
            expect((await contractOf(contract.id)).progressCurrent).toBe(1);

            // Distinct games count once each; only the substantive reviews count.
            await review(
                userId,
                thirdGame,
                thirdEntryId,
                new Date(NOW.getTime() + 300_000),
                "y".repeat(120),
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 360_000),
            );
            const updated = await contractOf(contract.id);
            expect(updated.progressCurrent).toBe(2);
            expect(updated.status).toBe(GuildContractStatus.ACTIVE);
        });

        it("evaluates event criteria with genres, themes, keywords and TTB", async () => {
            const userId = await user();
            const matching = await game();
            const genreId = await gameGenre(matching);
            const themeId = await gameTheme(matching);
            const keywordId = await gameKeyword(matching);
            await timeToBeat(matching, 6 * 60 * 60);

            const partial = await game();
            await gameGenre(partial);
            await timeToBeat(partial, 6 * 60 * 60);

            const tooLong = await game();
            await gameGenre(tooLong);
            await gameTheme(tooLong);
            await gameKeyword(tooLong);
            await timeToBeat(tooLong, 10 * 60 * 60);

            const zeroTimeToBeat = await game();
            await source.query(
                "INSERT INTO game_genres_game_genre (gameId, gameGenreId) VALUES (?, ?)",
                [zeroTimeToBeat, genreId],
            );
            await source.query(
                "INSERT INTO game_themes_game_theme (gameId, gameThemeId) VALUES (?, ?)",
                [zeroTimeToBeat, themeId],
            );
            await source.query(
                "INSERT INTO game_keywords_game_keyword (gameId, gameKeywordId) VALUES (?, ?)",
                [zeroTimeToBeat, keywordId],
            );
            await timeToBeat(zeroTimeToBeat, 0);

            const criteriaEvent = await event({
                criteria: {
                    genreIds: [genreId],
                    themeIds: [themeId],
                    keywordIds: [keywordId],
                    maxTimeToBeatHours: 8,
                },
            });
            const { contract } = await contracts.acceptContract(
                userId,
                { eventId: criteriaEvent },
                NOW,
            );

            const finishNow = new Date(NOW.getTime() + 60_000);
            for (const gameId of [partial, tooLong, zeroTimeToBeat]) {
                await entry(userId, gameId, {
                    status: CollectionEntryStatus.FINISHED,
                    finishedAt: finishNow,
                });
            }
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 120_000),
            );
            const partialProgress = await contractOf(contract.id);
            expect(partialProgress.status).toBe(GuildContractStatus.ACTIVE);
            expect(partialProgress.progressCurrent).toBe(0);

            await entry(userId, matching, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date(NOW.getTime() + 180_000),
            });
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 240_000),
            );
            const updated = await contractOf(contract.id);
            expect(updated.status).toBe(GuildContractStatus.READY_TO_CLAIM);
            expect(await outboxFor(contract.id)).toHaveLength(1);
        });

        it("evaluates reviews, including finishedInCurrentMonth, and ignores prior reviews", async () => {
            const userId = await user();
            const quest = await boardEntry(userId, {
                templateKey: "captains_log",
                category: GuildCategory.GAMENODE,
                objectiveType: GuildObjectiveType.WRITE_REVIEW,
                rank: GuildRank.E,
                xpReward: 80,
                criteria: { finishedInCurrentMonth: true },
            });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id },
                NOW,
            );

            const priorGame = await game();
            const priorEntry = await entry(userId, priorGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date("2026-06-02T00:00:00Z"),
            });
            await review(
                userId,
                priorGame,
                priorEntry,
                new Date(NOW.getTime() - 60_000),
            );

            const lastMonthGame = await game();
            const lastMonthEntry = await entry(userId, lastMonthGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date("2026-05-10T00:00:00Z"),
            });
            await review(
                userId,
                lastMonthGame,
                lastMonthEntry,
                new Date(NOW.getTime() + 60_000),
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 120_000),
            );
            expect((await contractOf(contract.id)).progressCurrent).toBe(0);
            expect((await contractOf(contract.id)).status).toBe(
                GuildContractStatus.ACTIVE,
            );

            const currentMonthGame = await game();
            const currentMonthEntry = await entry(userId, currentMonthGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date("2026-06-02T00:00:00Z"),
            });
            await review(
                userId,
                currentMonthGame,
                currentMonthEntry,
                new Date(NOW.getTime() + 180_000),
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 240_000),
            );
            const updated = await contractOf(contract.id);
            expect(updated.status).toBe(GuildContractStatus.READY_TO_CLAIM);
            expect(await outboxFor(contract.id)).toHaveLength(1);
        });

        it("enriches an active game contract with live playtime progress", async () => {
            const userId = await user();
            const gameId = await game();
            await entry(userId, gameId, {
                status: CollectionEntryStatus.PLAYING,
            });
            await timeToBeat(gameId, 104_400);
            await playtime(userId, gameId, 64_800);

            const quest = await boardEntry(userId, {
                templateKey: "deep_dive",
                category: GuildCategory.LIBRARY,
                requiresTargetGame: true,
                isQuick: false,
            });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id, targetGameId: gameId },
                NOW,
            );

            const listing = await contracts.listContracts(
                userId,
                { tab: "accepted" },
                NOW,
            );
            const listed = listing.data.find(
                (item) => item.id === contract.id,
            )!;
            expect(listed.playtimeProgress).toEqual({
                playedSeconds: 64_800,
                estimatedTotalSeconds: 104_400,
                estimatedPercent: 62,
            });
            expect(listed.targetGame).toMatchObject({ gameId });

            await source.query(
                "UPDATE user_playtime SET totalPlaytimeSeconds = ? WHERE profileUserId = ? AND gameId = ?",
                [200_000, userId, gameId],
            );
            const clamped = await contracts.listContracts(
                userId,
                { tab: "accepted" },
                NOW,
            );
            expect(
                clamped.data.find((item) => item.id === contract.id)!
                    .playtimeProgress,
            ).toEqual({
                playedSeconds: 200_000,
                estimatedTotalSeconds: 104_400,
                estimatedPercent: 99,
            });
        });
    });

    describe("non-revocation", () => {
        it("keeps a ready review contract after the review is deleted", async () => {
            const userId = await user();
            const quest = await boardEntry(userId, {
                templateKey: "on_duty_critic",
                category: GuildCategory.GAMENODE,
                objectiveType: GuildObjectiveType.WRITE_REVIEW,
                criteria: {},
            });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id },
                NOW,
            );
            const gameId = await game();
            const entryId = await entry(userId, gameId);
            const reviewId = await review(
                userId,
                gameId,
                entryId,
                new Date(NOW.getTime() + 60_000),
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 120_000),
            );
            expect((await contractOf(contract.id)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );

            await source.query("DELETE FROM review WHERE id = ?", [reviewId]);
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 180_000),
            );
            const updated = await contractOf(contract.id);
            expect(updated.status).toBe(GuildContractStatus.READY_TO_CLAIM);
            expect(updated.progressCurrent).toBe(1);
        });

        it("expires overdue active event contracts while ready ones stay claimable", async () => {
            const activeUser = await user();
            const readyUser = await user();
            const activeEvent = await event({
                endsAt: new Date(NOW.getTime() + 60 * 60_000),
            });
            const readyEvent = await event({
                endsAt: new Date(NOW.getTime() + 60 * 60_000),
            });

            const active = await contracts.acceptContract(
                activeUser,
                { eventId: activeEvent },
                NOW,
            );
            const ready = await contracts.acceptContract(
                readyUser,
                { eventId: readyEvent },
                NOW,
            );
            const readyGame = await game();
            await entry(readyUser, readyGame, {
                status: CollectionEntryStatus.FINISHED,
                finishedAt: new Date(NOW.getTime() + 30 * 60_000),
            });
            await evaluator.evaluateUserContracts(
                readyUser,
                new Date(NOW.getTime() + 45 * 60_000),
            );
            expect((await contractOf(ready.contract.id)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );

            const afterDeadline = new Date(NOW.getTime() + 2 * 60 * 60_000);
            await evaluator.evaluateUserContracts(activeUser, afterDeadline);
            await evaluator.evaluateUserContracts(readyUser, afterDeadline);

            expect((await contractOf(active.contract.id)).status).toBe(
                GuildContractStatus.EXPIRED,
            );
            expect((await contractOf(ready.contract.id)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
        });
    });

    describe("claim", () => {
        it("awards Guild XP, Rank, global level and badge over HTTP 200", async () => {
            const userId = await user();
            await source.query(
                "INSERT INTO guild_profile (profileUserId, xp, `rank`) VALUES (?, ?, ?)",
                [userId, 1_900, GuildRank.C],
            );
            const badge = await makeBadge();
            const contractId = await readyContract(userId, {
                xpReward: 250,
                rewardId: badge.id,
            });

            const response = await request(app.getHttpServer())
                .post(`/v1/guild/contracts/${contractId}/claim`)
                .set("x-test-user", userId)
                .expect(200);

            expect(response.body.xpAwarded).toBe(250);
            expect(response.body.globalXpAwarded).toBe(62);
            expect(response.body.rankBefore).toBe(GuildRank.C);
            expect(response.body.rankAfter).toBe(GuildRank.B);
            expect(response.body.contract.status).toBe(
                GuildContractStatus.COMPLETED,
            );
            expect(response.body.unlockedRewards).toHaveLength(1);
            expect(response.body.lina).toBeDefined();

            const [guildProfile] = await source.query(
                "SELECT xp, `rank` FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(Number(guildProfile.xp)).toBe(2_150);
            expect(guildProfile.rank).toBe(GuildRank.B);

            const [userLevel] = await source.query(
                "SELECT currentLevel, currentLevelExp FROM user_level WHERE userId = ?",
                [userId],
            );
            expect(userLevel.currentLevel).toBe(1);
            expect(Number(userLevel.currentLevelExp)).toBe(62);

            const obtained: Array<{ total: number }> = await source.query(
                "SELECT COUNT(*) AS total FROM obtained_achievement WHERE profileUserId = ? AND achievementId = ?",
                [userId, badge.achievementId],
            );
            expect(Number(obtained[0].total)).toBe(1);

            const stored = await contractOf(contractId);
            expect(stored.claimPayload).toMatchObject({
                xpAwarded: 250,
                globalXpAwarded: 62,
                rankBefore: GuildRank.C,
                rankAfter: GuildRank.B,
            });

            const secondClaim = await rejectionOf(
                contracts.claimContract(userId, contractId, NOW),
            );
            expect(secondClaim).toBeInstanceOf(ConflictException);
            expect((secondClaim.getResponse() as { code?: string }).code).toBe(
                "guild_contract_not_ready",
            );

            // The same badge on another contract is idempotent.
            const secondContractId = await readyContract(userId, {
                xpReward: 250,
                rewardId: badge.id,
            });
            const second = await contracts.claimContract(
                userId,
                secondContractId,
                NOW,
            );
            expect(second.unlockedRewards).toHaveLength(0);
            const [afterSecond] = await source.query(
                "SELECT xp FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(Number(afterSecond.xp)).toBe(2_450);
            const obtainedAfter: Array<{ total: number }> = await source.query(
                "SELECT COUNT(*) AS total FROM obtained_achievement WHERE profileUserId = ? AND achievementId = ?",
                [userId, badge.achievementId],
            );
            expect(Number(obtainedAfter[0].total)).toBe(1);
        });

        it("grants +50 XP when a title is already owned", async () => {
            const userId = await user();
            const title = await makeReward(GuildRewardKind.TITLE);
            await source.query(
                "INSERT INTO user_guild_reward (profileUserId, rewardId, sourceContractId, unlockedAt) VALUES (?, ?, NULL, ?)",
                [userId, title.id, NOW],
            );
            const contractId = await readyContract(userId, {
                xpReward: 250,
                rewardId: title.id,
            });

            const claim = await contracts.claimContract(
                userId,
                contractId,
                NOW,
            );
            expect(claim.xpAwarded).toBe(300);
            expect(claim.globalXpAwarded).toBe(75);
            expect(claim.unlockedRewards).toHaveLength(0);
            const [guildProfile] = await source.query(
                "SELECT xp FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(Number(guildProfile.xp)).toBe(300);
        });

        it("opens a weekly chest with bonus XP and a pool cosmetic", async () => {
            const userId = await user();
            const chest = await makeReward(GuildRewardKind.WEEKLY_CHEST, {
                key: "weekly_chest",
                chestBonusXp: 75,
            });
            const poolCosmetic = await makeReward(GuildRewardKind.TITLE, {
                key: "title_pool_test",
                inChestPool: true,
            });
            const contractId = await readyContract(userId, {
                xpReward: 150,
                rewardId: chest.id,
            });

            const claim = await contracts.claimContract(
                userId,
                contractId,
                NOW,
            );
            expect(claim.xpAwarded).toBe(225);
            expect(claim.globalXpAwarded).toBe(56);
            expect(claim.chestResult).toEqual(
                expect.objectContaining({
                    bonusXp: 75,
                    unlockedCosmetic: expect.objectContaining({
                        id: poolCosmetic.id,
                    }),
                }),
            );
            const unlocked: Array<{ total: number }> = await source.query(
                "SELECT COUNT(*) AS total FROM user_guild_reward WHERE profileUserId = ? AND rewardId = ?",
                [userId, poolCosmetic.id],
            );
            expect(Number(unlocked[0].total)).toBe(1);
        });

        it("rejects concurrent claims so XP is credited once", async () => {
            const userId = await user();
            const contractId = await readyContract(userId, {
                xpReward: 250,
            });

            const [first, second] = await Promise.allSettled([
                contracts.claimContract(userId, contractId, NOW),
                contracts.claimContract(userId, contractId, NOW),
            ]);
            expect(
                [first.status, second.status].filter(
                    (status) => status === "fulfilled",
                ),
            ).toHaveLength(1);
            const rejected = first.status === "rejected" ? first : second;
            expect(rejected.status).toBe("rejected");
            if (rejected.status === "rejected") {
                expect(rejected.reason).toBeInstanceOf(ConflictException);
            }

            const [guildProfile] = await source.query(
                "SELECT xp FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(Number(guildProfile.xp)).toBe(250);
        });

        it("rejects claiming an active contract", async () => {
            const userId = await user();
            const quest = await boardEntry(userId);
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id },
                NOW,
            );
            const error = await rejectionOf(
                contracts.claimContract(userId, contract.id, NOW),
            );
            expect(error).toBeInstanceOf(ConflictException);
            expect((error.getResponse() as { code?: string }).code).toBe(
                "guild_contract_not_ready",
            );
        });

        it("rolls back the whole claim when the receipt fails and retries cleanly", async () => {
            const userId = await user();
            await source.query(
                "INSERT INTO guild_profile (profileUserId, xp, `rank`) VALUES (?, ?, ?)",
                [userId, 1_900, GuildRank.C],
            );
            const badge = await makeBadge();
            const contractId = await readyContract(userId, {
                xpReward: 250,
                rewardId: badge.id,
            });

            const lookup = jest.spyOn(contracts as any, "findContractOrFail");
            lookup.mockRejectedValueOnce(
                new Error("simulated receipt failure"),
            );

            await expect(
                contracts.claimContract(userId, contractId, NOW),
            ).rejects.toThrow("simulated receipt failure");

            const [profile] = await source.query(
                "SELECT xp, `rank` FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(Number(profile.xp)).toBe(1_900);
            expect(profile.rank).toBe(GuildRank.C);

            const [userLevel]: Array<{ total: number }> = await source.query(
                "SELECT COUNT(*) AS total FROM user_level WHERE userId = ?",
                [userId],
            );
            expect(Number(userLevel.total)).toBe(0);

            const [obtained]: Array<{ total: number }> = await source.query(
                "SELECT COUNT(*) AS total FROM obtained_achievement WHERE profileUserId = ? AND achievementId = ?",
                [userId, badge.achievementId],
            );
            expect(Number(obtained.total)).toBe(0);

            const rolledBack = await contractOf(contractId);
            expect(rolledBack.status).toBe(GuildContractStatus.READY_TO_CLAIM);
            expect(rolledBack.claimedAt).toBeNull();
            expect(rolledBack.claimPayload).toBeNull();

            lookup.mockRestore();

            const retry = await request(app.getHttpServer())
                .post(`/v1/guild/contracts/${contractId}/claim`)
                .set("x-test-user", userId)
                .expect(200);
            expect(retry.body.xpAwarded).toBe(250);
            expect(retry.body.contract.status).toBe(
                GuildContractStatus.COMPLETED,
            );

            const [afterRetry] = await source.query(
                "SELECT xp FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(Number(afterRetry.xp)).toBe(2_150);

            // A real duplicate claim is still a 409.
            await request(app.getHttpServer())
                .post(`/v1/guild/contracts/${contractId}/claim`)
                .set("x-test-user", userId)
                .expect(409);
        });
    });

    describe("claim economy receipts", () => {
        it("re-checks also_write_review at claim time and upgrades the chest tier", async () => {
            const userId = await user();
            const gameId = await game();
            const collectionEntryId = await entry(userId, gameId, {
                status: CollectionEntryStatus.PLAYING,
            });
            const chest = await makeReward(GuildRewardKind.CHEST_BRONZE, {
                chestBonusXp: 40,
                chestBonusSeals: 15,
            });
            const quest = await boardEntry(userId, {
                templateKey: "deep_dive",
                category: GuildCategory.LIBRARY,
                rank: GuildRank.B,
                xpReward: 250,
                sealsReward: 35,
                requiresTargetGame: true,
                isQuick: false,
                rewardId: chest.id,
                bonusObjective: {
                    type: "also_write_review",
                    minChars: 80,
                    bonusXp: 40,
                    bonusSeals: 15,
                    upgradeChestTier: true,
                },
            });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id, targetGameId: gameId },
                NOW,
            );
            await finishEntry(userId, gameId, new Date(NOW.getTime() + 60_000));
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 120_000),
            );
            const ready = await contractOf(contract.id);
            expect(ready.status).toBe(GuildContractStatus.READY_TO_CLAIM);
            expect(ready.bonusCompleted).toBe(false);

            // The review lands after the contract is ready but before the turn-in.
            await review(
                userId,
                gameId,
                collectionEntryId,
                new Date(NOW.getTime() + 180_000),
            );
            const claim = await contracts.claimContract(
                userId,
                contract.id,
                new Date(NOW.getTime() + 240_000),
            );

            expect(claim.bonusCompleted).toBe(true);
            expect(claim.contract.bonusCompleted).toBe(true);
            expect(claim.chestResult?.chestKind).toBe(
                GuildRewardKind.CHEST_SILVER,
            );
            expect(claim.sealsAwarded).toBe(
                35 + 15 + (claim.chestResult?.bonusSeals ?? 0),
            );

            const ledger: Array<{ reason: string; delta: number }> =
                await source.query(
                    "SELECT reason, delta FROM guild_seal_ledger WHERE profileUserId = ? AND referenceId = ? ORDER BY id",
                    [userId, contract.id],
                );
            expect(
                ledger.filter(
                    (row) => row.reason === GuildSealReason.CONTRACT_CLAIM,
                ),
            ).toEqual([{ reason: GuildSealReason.CONTRACT_CLAIM, delta: 35 }]);
            expect(
                ledger.filter(
                    (row) => row.reason === GuildSealReason.BONUS_OBJECTIVE,
                ),
            ).toEqual([{ reason: GuildSealReason.BONUS_OBJECTIVE, delta: 15 }]);
        });

        it("re-checks also_write_review for a log_playtime contract at claim time", async () => {
            const userId = await user();
            const gameId = await game();
            const collectionEntryId = await entry(userId, gameId, {
                status: CollectionEntryStatus.PLAYING,
            });
            const platformId = await platform();
            await observation(
                userId,
                gameId,
                platformId,
                1_000,
                new Date(NOW.getTime() - 60 * 60_000),
            );

            const quest = await boardEntry(userId, {
                category: GuildCategory.LIBRARY,
                rank: GuildRank.C,
                xpReward: 200,
                sealsReward: 0,
                objectiveType: GuildObjectiveType.LOG_PLAYTIME,
                targetCount: 120,
                requiresTargetGame: true,
                bonusObjective: {
                    type: "also_write_review",
                    minChars: 150,
                    bonusSeals: 30,
                },
            });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id, targetGameId: gameId },
                NOW,
            );
            await observation(
                userId,
                gameId,
                platformId,
                8_200,
                new Date(NOW.getTime() + 60_000),
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 120_000),
            );
            const ready = await contractOf(contract.id);
            expect(ready.status).toBe(GuildContractStatus.READY_TO_CLAIM);
            expect(ready.bonusCompleted).toBe(false);

            await review(
                userId,
                gameId,
                collectionEntryId,
                new Date(NOW.getTime() + 180_000),
                "A".repeat(160),
            );
            const claim = await contracts.claimContract(
                userId,
                contract.id,
                new Date(NOW.getTime() + 240_000),
            );

            expect(claim.bonusCompleted).toBe(true);
            expect(claim.contract.bonusCompleted).toBe(true);

            const ledger: Array<{ reason: string; delta: number }> =
                await source.query(
                    "SELECT reason, delta FROM guild_seal_ledger WHERE profileUserId = ? AND referenceId = ? ORDER BY id",
                    [userId, contract.id],
                );
            expect(
                ledger.filter(
                    (row) => row.reason === GuildSealReason.BONUS_OBJECTIVE,
                ),
            ).toEqual([{ reason: GuildSealReason.BONUS_OBJECTIVE, delta: 30 }]);
        });

        it("credits contract Seals, Rank promotion packages and the Passport stamp", async () => {
            const userId = await user();
            await source.query(
                "INSERT INTO guild_profile (profileUserId, xp, `rank`) VALUES (?, ?, ?)",
                [userId, 1_900, GuildRank.C],
            );
            const quest = await boardEntry(userId, {
                rank: GuildRank.B,
                xpReward: 250,
                sealsReward: 60,
            });
            const { contract } = await contracts.acceptContract(
                userId,
                { boardEntryId: quest.id },
                NOW,
            );
            await source.query(
                "UPDATE guild_contract SET status = ?, readyAt = ? WHERE id = ?",
                [GuildContractStatus.READY_TO_CLAIM, NOW, contract.id],
            );

            const claim = await contracts.claimContract(
                userId,
                contract.id,
                NOW,
            );
            expect(claim.rankBefore).toBe(GuildRank.C);
            expect(claim.rankAfter).toBe(GuildRank.B);
            expect(claim.contract.sealsReward).toBe(60);
            expect(claim.sealsAwarded).toBe(60);
            expect(claim.promotionRewards.map((reward) => reward.key)).toEqual(
                expect.arrayContaining([
                    "frame_forged_steel",
                    "decor_sleeping_cat",
                ]),
            );
            expect(claim.passportMonth).toEqual({
                monthKey: currentMonthKey(NOW),
                completedContractsCount: 1,
            });
            expect(claim.lina.trigger).toBe(LinaTrigger.RANK_PROMOTED);

            const [profile] = await source.query(
                "SELECT sealsBalance FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(Number(profile.sealsBalance)).toBe(60);
        });

        it("grants Prestige S+ relic chests on claim", async () => {
            const userId = await user();
            await source.query(
                "INSERT INTO guild_profile (profileUserId, xp, `rank`, highestPromotedRank, prestigeLevel) VALUES (?, ?, ?, ?, 0)",
                [userId, 9_800, GuildRank.S, GuildRank.S],
            );
            const contractId = await insertContract(userId, {
                status: GuildContractStatus.READY_TO_CLAIM,
                xpReward: 400,
            });

            const claim = await contracts.claimContract(
                userId,
                contractId,
                NOW,
            );
            expect(claim.prestigeRewards).toHaveLength(1);
            expect(claim.prestigeRewards[0].chestKind).toBe(
                GuildRewardKind.CHEST_RELIC,
            );
            expect(claim.rankAfter).toBe(GuildRank.S);

            const [profile] = await source.query(
                "SELECT prestigeLevel FROM guild_profile WHERE profileUserId = ?",
                [userId],
            );
            expect(Number(profile.prestigeLevel)).toBe(1);
        });

        it("records creditedCollectionIds so a collection cannot be farmed twice", async () => {
            const userId = await user();
            await profiles.ensureProfile(userId);
            const collectionId = randomUUID();
            await source.query(
                `INSERT INTO collection (id, name, description, isPublic, libraryUserId, createdAt, updatedAt)
                 VALUES (?, ?, ?, 1, ?, ?, ?)`,
                [
                    collectionId,
                    "Curated",
                    "A carefully curated collection description.",
                    userId,
                    NOW,
                    new Date(NOW.getTime() + 60_000),
                ],
            );
            for (let index = 0; index < 5; index++) {
                const gameId = await game();
                const entryId = await entry(userId, gameId);
                await source.query(
                    "INSERT INTO collection_entry_collections_collection (collectionEntryId, collectionId, `order`, createdAt) VALUES (?, ?, ?, ?)",
                    [entryId, collectionId, index, NOW],
                );
            }

            const first = await insertContract(userId, {
                status: GuildContractStatus.READY_TO_CLAIM,
                objectiveType: GuildObjectiveType.CURATE_COLLECTION,
            });
            await contracts.claimContract(
                userId,
                first,
                new Date(NOW.getTime() + 120_000),
            );
            const stored = await contractOf(first);
            expect(
                (stored.claimPayload as { creditedCollectionIds?: string[] })
                    .creditedCollectionIds,
            ).toEqual([collectionId]);

            const second = await insertContract(userId, {
                status: GuildContractStatus.READY_TO_CLAIM,
                objectiveType: GuildObjectiveType.CURATE_COLLECTION,
            });
            await contracts.claimContract(
                userId,
                second,
                new Date(NOW.getTime() + 180_000),
            );
            const farmed = await contractOf(second);
            expect(
                (farmed.claimPayload as { creditedCollectionIds?: string[] })
                    .creditedCollectionIds,
            ).toEqual([]);
        });
    });

    describe("abandon, expiration and listing", () => {
        it("abandons an active contract, frees its slot and rejects invalid states", async () => {
            const userId = await user();
            const quests = await Promise.all([
                boardEntry(userId),
                boardEntry(userId),
                boardEntry(userId),
            ]);
            const accepted = [];
            for (const quest of quests) {
                accepted.push(
                    (
                        await contracts.acceptContract(
                            userId,
                            { boardEntryId: quest.id },
                            NOW,
                        )
                    ).contract,
                );
            }

            const abandoned = await contracts.abandonContract(
                userId,
                accepted[0].id,
            );
            expect(abandoned.status).toBe(GuildContractStatus.ABANDONED);

            const otherUser = await user();
            const notOwned = await rejectionOf(
                contracts.abandonContract(otherUser, accepted[1].id),
            );
            expect(notOwned).toBeInstanceOf(NotFoundException);

            const notActive = await rejectionOf(
                contracts.abandonContract(userId, accepted[0].id),
            );
            expect(notActive).toBeInstanceOf(ConflictException);
            expect((notActive.getResponse() as { code?: string }).code).toBe(
                "guild_contract_not_active",
            );

            const replacement = await boardEntry(userId);
            const acceptedAgain = await contracts.acceptContract(
                userId,
                { boardEntryId: replacement.id },
                NOW,
            );
            expect(acceptedAgain.contract.status).toBe(
                GuildContractStatus.ACTIVE,
            );
        });

        it("expires overdue active contracts hourly, lazily and never ready ones", async () => {
            const hourlyUser = await user();
            const lazyUser = await user();
            const activeExpired = await insertContract(hourlyUser, {
                expiresAt: new Date(NOW.getTime() - 60 * 60_000),
            });
            const readyExpired = await insertContract(hourlyUser, {
                status: GuildContractStatus.READY_TO_CLAIM,
                expiresAt: new Date(NOW.getTime() - 60 * 60_000),
            });
            const lazyExpired = await insertContract(lazyUser, {
                expiresAt: new Date(NOW.getTime() - 60 * 60_000),
            });

            expect(await evaluator.expireOverdueContracts(undefined, NOW)).toBe(
                2,
            );
            expect((await contractOf(activeExpired)).status).toBe(
                GuildContractStatus.EXPIRED,
            );
            expect((await contractOf(lazyExpired)).status).toBe(
                GuildContractStatus.EXPIRED,
            );
            expect((await contractOf(readyExpired)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );

            const anotherLazy = await insertContract(lazyUser, {
                expiresAt: new Date(NOW.getTime() - 60 * 60_000),
            });
            const listing = await contracts.listContracts(
                lazyUser,
                { tab: "accepted" },
                NOW,
            );
            expect(listing.data.some((item) => item.id === anotherLazy)).toBe(
                false,
            );
            expect((await contractOf(anotherLazy)).status).toBe(
                GuildContractStatus.EXPIRED,
            );
        });

        it("returns every contract of the user when neither tab nor status is sent", async () => {
            const userId = await user();
            const expired = await insertContract(userId, {
                status: GuildContractStatus.EXPIRED,
            });
            const abandoned = await insertContract(userId, {
                status: GuildContractStatus.ABANDONED,
            });
            const completed = await insertContract(userId, {
                status: GuildContractStatus.COMPLETED,
            });
            const ready = await insertContract(userId, {
                status: GuildContractStatus.READY_TO_CLAIM,
            });
            const active = await insertContract(userId);
            const updatedAtDesc = [
                expired,
                abandoned,
                completed,
                ready,
                active,
            ];
            for (const [index, id] of updatedAtDesc.entries()) {
                await source.query(
                    "UPDATE guild_contract SET updatedAt = ? WHERE id = ?",
                    [new Date(NOW.getTime() - index * 60_000), id],
                );
            }

            const all = await contracts.listContracts(userId, {}, NOW);
            expect(all.data.map((item) => item.id)).toEqual(updatedAtDesc);
            expect(all.pagination.totalItems).toBe(5);

            const acceptedTab = await contracts.listContracts(
                userId,
                { tab: "accepted" },
                NOW,
            );
            expect(acceptedTab.data.map((item) => item.id)).toEqual([
                ready,
                active,
            ]);
            expect(acceptedTab.pagination.totalItems).toBe(2);
        });

        it("lists accepted contracts over HTTP with ready_to_claim first", async () => {
            const userId = await user();
            const activeId = await insertContract(userId);
            const readyId = await insertContract(userId, {
                status: GuildContractStatus.READY_TO_CLAIM,
            });

            const response = await request(app.getHttpServer())
                .get("/v1/guild/contracts?tab=accepted")
                .set("x-test-user", userId)
                .expect(200);

            expect(
                response.body.data.map((item: { id: string }) => item.id),
            ).toEqual([readyId, activeId]);
            expect(response.body.pagination).toEqual({
                totalItems: 2,
                totalPages: 1,
                hasNextPage: false,
            });
        });

        it("serves getOverview without synchronous IGDB TTB calls", async () => {
            const userId = await user();
            const uncachedBacklogGame = await game();
            const uncachedTargetGame = await game();
            const uncachedFinishedGame = await game();
            await entry(userId, uncachedBacklogGame, {
                status: CollectionEntryStatus.PLANNED,
            });
            await entry(userId, uncachedTargetGame, {
                status: CollectionEntryStatus.PLAYING,
            });
            await playtime(userId, uncachedTargetGame, 3_600);
            await entry(userId, uncachedFinishedGame, {
                status: CollectionEntryStatus.FINISHED,
            });
            await statusHistory(
                userId,
                uncachedFinishedGame,
                CollectionEntryStatus.FINISHED,
                new Date(NOW.getTime() + 60_000),
            );

            await insertContract(userId, {
                objectiveType: GuildObjectiveType.FINISH_GAME,
                targetGameId: uncachedTargetGame,
                criteria: {},
            });
            await insertContract(userId, {
                objectiveType: GuildObjectiveType.FINISH_GAME,
                targetGameId: null,
                criteria: { maxTimeToBeatHours: 8 },
            });

            getTimesToBeat.mockClear();
            const overview = await contracts.getOverview(
                userId,
                new Date(NOW.getTime() + 120_000),
            );

            expect(getTimesToBeat).not.toHaveBeenCalled();
            expect(overview.activeContracts).toHaveLength(2);
            expect(overview.counts.boardCount).toBeGreaterThanOrEqual(3);
        });
    });

    describe("desktop rematch playtime credit", () => {
        const withFrozenNow = async <T>(now: Date, work: () => Promise<T>) => {
            jest.useFakeTimers({
                doNotFake: [
                    "nextTick",
                    "setImmediate",
                    "clearImmediate",
                    "setTimeout",
                    "clearTimeout",
                    "setInterval",
                    "clearInterval",
                    "queueMicrotask",
                    "performance",
                    "hrtime",
                ],
            });
            try {
                jest.setSystemTime(now);
                return await work();
            } finally {
                jest.useRealTimers();
            }
        };

        const sendDesktop = async (
            userId: string,
            at: Date,
            totalPlaytimeSeconds: number,
            gameId: number,
            platformId: number,
        ) => {
            await withFrozenNow(at, async () => {
                await desktop.submit(userId, {
                    deviceId: "laptop-0001",
                    counters: [
                        {
                            key: "a",
                            gameId,
                            platformId,
                            totalPlaytimeSeconds,
                            firstPlayedDate: new Date(at.getTime() - DAY_MS),
                            lastPlayedDate: at,
                        },
                    ],
                });
            });
        };

        const prepareGames = async (userId: string) => {
            const gameA = await game();
            const gameB = await game();
            const platformId = await platform();
            await entry(userId, gameA, {
                status: CollectionEntryStatus.PLAYING,
            });
            await entry(userId, gameB, {
                status: CollectionEntryStatus.PLAYING,
            });
            await sendDesktop(
                userId,
                new Date(NOW.getTime() - DAY_MS),
                1000,
                gameA,
                platformId,
            );
            return { gameA, gameB, platformId };
        };

        it("does not credit moved desktop playtime to another log_playtime contract", async () => {
            const userId = await user();
            const { gameA, gameB, platformId } = await prepareGames(userId);
            const contractA = await insertContract(userId, {
                objectiveType: GuildObjectiveType.LOG_PLAYTIME,
                progressTarget: 60,
                targetGameId: gameA,
            });
            const contractB = await insertContract(userId, {
                objectiveType: GuildObjectiveType.LOG_PLAYTIME,
                progressTarget: 60,
                targetGameId: gameB,
            });

            await sendDesktop(
                userId,
                new Date(NOW.getTime() + 10 * 60_000),
                4600,
                gameA,
                platformId,
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 15 * 60_000),
            );
            expect((await contractOf(contractA)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
            expect((await contractOf(contractA)).progressCurrent).toBe(60);
            expect((await contractOf(contractB)).progressCurrent).toBe(0);

            await sendDesktop(
                userId,
                new Date(NOW.getTime() + 20 * 60_000),
                4600,
                gameB,
                platformId,
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 25 * 60_000),
            );
            expect((await contractOf(contractA)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
            expect((await contractOf(contractB)).status).toBe(
                GuildContractStatus.ACTIVE,
            );
            expect((await contractOf(contractB)).progressCurrent).toBe(0);

            await sendDesktop(
                userId,
                new Date(NOW.getTime() + 30 * 60_000),
                8200,
                gameB,
                platformId,
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 35 * 60_000),
            );
            expect((await contractOf(contractB)).progressCurrent).toBe(60);
            expect((await contractOf(contractB)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
            expect((await contractOf(contractA)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
        });

        it("does not credit moved desktop playtime after the first contract was claimed", async () => {
            const userId = await user();
            const { gameA, gameB, platformId } = await prepareGames(userId);
            await profiles.ensureProfile(userId);
            const contractA = await insertContract(userId, {
                objectiveType: GuildObjectiveType.LOG_PLAYTIME,
                progressTarget: 60,
                targetGameId: gameA,
            });
            const contractB = await insertContract(userId, {
                objectiveType: GuildObjectiveType.LOG_PLAYTIME,
                progressTarget: 60,
                targetGameId: gameB,
            });

            await sendDesktop(
                userId,
                new Date(NOW.getTime() + 10 * 60_000),
                4600,
                gameA,
                platformId,
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 15 * 60_000),
            );
            await contracts.claimContract(
                userId,
                contractA,
                new Date(NOW.getTime() + 18 * 60_000),
            );

            await sendDesktop(
                userId,
                new Date(NOW.getTime() + 20 * 60_000),
                4600,
                gameB,
                platformId,
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 25 * 60_000),
            );
            expect((await contractOf(contractA)).status).toBe(
                GuildContractStatus.COMPLETED,
            );
            expect((await contractOf(contractB)).status).toBe(
                GuildContractStatus.ACTIVE,
            );
            expect((await contractOf(contractB)).progressCurrent).toBe(0);

            await sendDesktop(
                userId,
                new Date(NOW.getTime() + 30 * 60_000),
                8200,
                gameB,
                platformId,
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date(NOW.getTime() + 35 * 60_000),
            );
            expect((await contractOf(contractB)).progressCurrent).toBe(60);
            expect((await contractOf(contractB)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
            expect((await contractOf(contractA)).status).toBe(
                GuildContractStatus.COMPLETED,
            );
        });

        it("does not credit moved desktop days to another play_distinct_days contract", async () => {
            const userId = await user();
            const { gameA, gameB, platformId } = await prepareGames(userId);
            const contractA = await insertContract(userId, {
                objectiveType: GuildObjectiveType.PLAY_DISTINCT_DAYS,
                progressTarget: 1,
                targetGameId: gameA,
            });
            const contractB = await insertContract(userId, {
                objectiveType: GuildObjectiveType.PLAY_DISTINCT_DAYS,
                progressTarget: 1,
                targetGameId: gameB,
            });

            await sendDesktop(
                userId,
                new Date("2026-06-17T15:00:00Z"),
                4600,
                gameA,
                platformId,
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date("2026-06-17T16:00:00Z"),
            );
            expect((await contractOf(contractA)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
            expect((await contractOf(contractA)).progressCurrent).toBe(1);
            expect((await contractOf(contractB)).progressCurrent).toBe(0);

            await sendDesktop(
                userId,
                new Date("2026-06-18T15:00:00Z"),
                4600,
                gameB,
                platformId,
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date("2026-06-18T16:00:00Z"),
            );
            expect((await contractOf(contractA)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
            expect((await contractOf(contractB)).status).toBe(
                GuildContractStatus.ACTIVE,
            );
            expect((await contractOf(contractB)).progressCurrent).toBe(0);

            await sendDesktop(
                userId,
                new Date("2026-06-19T15:00:00Z"),
                8200,
                gameB,
                platformId,
            );
            await evaluator.evaluateUserContracts(
                userId,
                new Date("2026-06-19T16:00:00Z"),
            );
            expect((await contractOf(contractB)).progressCurrent).toBe(1);
            expect((await contractOf(contractB)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
            expect((await contractOf(contractA)).status).toBe(
                GuildContractStatus.READY_TO_CLAIM,
            );
        });
    });
});
