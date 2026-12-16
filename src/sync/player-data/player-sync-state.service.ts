import { ACHIEVEMENT_CONNECTION_SOURCE } from "../../game/game-achievement/game-achievement.constants";
import { GameExternalGame } from "../../game/external-game/entity/game-external-game.entity";
import {
    PLAYER_REFRESH_INTERVAL_MS,
    PLAYER_RECONCILE_INTERVAL_MS,
    playerBootstrapAt,
    playerGameSelection,
    playerRefreshIntervalMs,
} from "./player-sync-policy";
import { runInTransaction } from "typeorm-transactional";
import { BadRequestException, Injectable, Optional } from "@nestjs/common";
import { DataSource, EntityManager, In, Not } from "typeorm";
import { randomUUID } from "node:crypto";
import { Queue, UnrecoverableError } from "bullmq";
import { UserConnection } from "../../connection/entity/user-connection.entity";
import {
    EConnectionAuthStatus,
    EConnectionType,
} from "../../connection/connections.constants";
import { ConnectionProviderRegistry } from "../../connection/connection-provider.registry";
import { BillingService } from "../../billing/billing.service";
import { PlayerConnectionSync } from "./entity/player-connection-sync.entity";
import { PlayerGameSync } from "./entity/player-game-sync.entity";
import {
    assertPlayerSyncActive,
    runPlayerSyncAttempt,
    runWithPlayerSyncOwner,
    PLAYER_ATTEMPT_TIMEOUT_MS,
} from "../player-sync-attempt";
import { ProviderSyncError } from "../provider-sync.error";
import type { PlayerGameSelectionReason } from "./player-sync-policy";
import type {
    PlayerStageState,
    PlayerSyncOutcome,
    PlayerSyncStage,
} from "./entity/player-connection-sync.entity";

export const PLAYER_OWNER_LEASE_MS = 90_000;
const GAME_SYNC_READ_BATCH_SIZE = 500;
// Bounds per-transaction lock hold on user_connection when many games become eligible at once.
const GAME_SYNC_WRITE_CHUNK_SIZE = 200;
export interface PlayerSyncOwner {
    connectionId: number;
    sourceUserId: string;
    userId: string;
    source: EConnectionType;
    ownerToken: string;
    externalGameId?: number;
    reason?: PlayerGameSelectionReason;
}
export class PlayerSyncOwnershipLost extends UnrecoverableError {
    constructor() {
        super("Player synchronization ownership is no longer current");
    }
}
const successful = (outcome: PlayerSyncOutcome) =>
    ["complete", "empty", "unsupported"].includes(outcome);

@Injectable()
export class PlayerSyncStateService {
    constructor(
        private readonly source: DataSource,
        private readonly registry: ConnectionProviderRegistry = new ConnectionProviderRegistry(),
        @Optional() private readonly billing?: BillingService,
    ) {}

    // A billing failure degrades to the daily cadence instead of failing the sync.
    private async refreshIntervalMs(userId: string): Promise<number> {
        if (!this.billing) return PLAYER_REFRESH_INTERVAL_MS;
        try {
            return playerRefreshIntervalMs(
                await this.billing.isSupporter(userId),
            );
        } catch {
            return PLAYER_REFRESH_INTERVAL_MS;
        }
    }

    /** Only stages the provider declares exist; persisted extras stay inert. */
    private declaredStages(source: EConnectionType): PlayerSyncStage[] {
        const provider = this.registry.get(source);
        return [
            ...(provider.isPlaytimeImportViable ? (["playtime"] as const) : []),
            ...(provider.isImporterWatchViable ? (["discovery"] as const) : []),
        ];
    }

    private async now(manager: EntityManager): Promise<Date> {
        const [row]: { nowMs: string }[] = await manager.query(
            "SELECT UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS nowMs",
        );
        return new Date(Number(row.nowMs));
    }

    private async connection(
        manager: EntityManager,
        connectionId: number,
        sourceUserId: string,
    ) {
        const connection = await manager
            .getRepository(UserConnection)
            .createQueryBuilder("connection")
            .select([
                "connection.id",
                "connection.profileUserId",
                "connection.sourceUserId",
                "connection.type",
                "connection.authStatus",
            ])
            .where("connection.id = :connectionId", { connectionId })
            .setLock("pessimistic_write")
            .getOne();
        if (!connection || connection.sourceUserId !== sourceUserId)
            throw new PlayerSyncOwnershipLost();
        return connection;
    }

    async findConnection(userId: string, source: EConnectionType) {
        if (!Object.values(EConnectionType).includes(source))
            throw new BadRequestException("Unsupported player source");
        return this.source.getRepository(UserConnection).findOne({
            where: { profileUserId: userId, type: source },
            select: {
                id: true,
                profileUserId: true,
                sourceUserId: true,
                type: true,
            },
        });
    }

    private async assertGameSource(
        manager: EntityManager,
        externalGameId: number,
        source: EConnectionType,
    ) {
        if (!Number.isSafeInteger(externalGameId) || externalGameId <= 0)
            throw new BadRequestException("Invalid external game identity");
        const game = await manager.getRepository(GameExternalGame).findOne({
            where: { id: externalGameId },
            select: { id: true, category: true },
        });
        if (
            !game ||
            ACHIEVEMENT_CONNECTION_SOURCE.get(game.category!) !== source
        )
            throw new BadRequestException(
                "Achievement game does not belong to the requested source",
            );
    }

    async gameStatus(
        userId: string,
        source: EConnectionType,
        externalGameId: number,
    ) {
        const connection = await this.findConnection(userId, source);
        await this.assertGameSource(
            this.source.manager,
            externalGameId,
            source,
        );
        if (!connection)
            return { source, externalGameId, status: "disconnected" as const };
        const state = await this.source
            .getRepository(PlayerGameSync)
            .findOneBy({
                connectionId: connection.id,
                externalGameId,
                sourceUserId: connection.sourceUserId,
            });
        if (!state)
            return {
                source,
                externalGameId,
                status: "unknown" as const,
                outcome: "unknown",
                pending: false,
            };
        const now = await this.now(this.source.manager);
        const pending = !!state.leaseExpiresAt && state.leaseExpiresAt > now;
        return {
            source,
            externalGameId,
            outcome: state.outcome,
            status: pending
                ? "pending"
                : state.nextEligibleAt > now
                  ? "cooldown"
                  : state.retryAt && state.retryAt > now
                    ? "failed"
                    : "eligible",
            pending,
            lastSucceededAt: state.checkedAt,
            nextEligibleAt: state.nextEligibleAt,
            retryAt: state.retryAt,
        };
    }

    async write<T>(owner: PlayerSyncOwner, work: () => Promise<T>) {
        return this.ownedTransaction(owner, async () => work());
    }

    async initialize(
        connectionId: number,
        sourceUserId: string,
        dueAt: Date,
        reset = false,
    ) {
        return runInTransaction(async () => {
            const manager = this.source.manager;
            const connection = await this.connection(
                manager,
                connectionId,
                sourceUserId,
            );
            const repo = manager.getRepository(PlayerConnectionSync);
            const existing = await repo.findOneBy({ connectionId });
            if (existing?.sourceUserId === sourceUserId && !reset)
                return existing;
            await manager.delete(
                PlayerGameSync,
                existing
                    ? { connectionId }
                    : { connectionId, sourceUserId: Not(sourceUserId) },
            );
            if (existing) await repo.delete({ connectionId });
            const due = dueAt.toISOString();
            return repo.save(
                repo.create({
                    connectionId,
                    sourceUserId,
                    nextEligibleAt: dueAt,
                    stages: Object.fromEntries(
                        this.declaredStages(connection.type).map((stage) => [
                            stage,
                            {
                                outcome: "unknown",
                                lastSucceededAt: null,
                                nextEligibleAt: due,
                            },
                        ]),
                    ),
                }),
            );
        });
    }

    /**
     * Clears a failed outcome so the caller can enqueue a manual retry, after the user fixed
     * whatever blocked the provider for example. A live run, a healthy connection or a
     * connection requiring reauthorization is left untouched.
     */
    async resetFailed(
        connectionId: number,
        sourceUserId: string,
    ): Promise<boolean> {
        return this.source.transaction(async (manager) => {
            const connection = await this.connection(
                manager,
                connectionId,
                sourceUserId,
            );
            if (connection.authStatus === EConnectionAuthStatus.REAUTH_REQUIRED)
                return false;
            const repo = manager.getRepository(PlayerConnectionSync);
            const state = await repo.findOne({
                where: { connectionId },
                lock: { mode: "pessimistic_write" },
            });
            const now = await this.now(manager);
            // Nothing stored yet: the caller can initialize and enqueue.
            if (!state || state.sourceUserId !== sourceUserId) return true;
            // A run holding the lease is already doing the work.
            if (state.leaseExpiresAt && state.leaseExpiresAt > now)
                return false;
            const failed = (outcome: PlayerSyncOutcome | undefined) =>
                !!outcome && outcome !== "unknown" && !successful(outcome);
            if (
                !failed(state.stages?.discovery?.outcome) &&
                !failed(state.outcome)
            )
                return false; // Healthy connections keep their normal cooldown.
            state.outcome = "unknown";
            state.retryAt = null;
            state.nextEligibleAt = now;
            for (const stage of Object.values(state.stages ?? {})) {
                if (
                    stage &&
                    stage.outcome !== "unknown" &&
                    !successful(stage.outcome)
                ) {
                    stage.outcome = "unknown";
                    stage.nextEligibleAt = now.toISOString();
                }
            }
            await repo.save(state);
            return true;
        });
    }

    async initializeExisting(
        connectionId: number,
        sourceUserId: string,
        userId: string,
    ) {
        const intervalMs = await this.refreshIntervalMs(userId);
        const now = await this.now(this.source.manager);
        return this.initialize(
            connectionId,
            sourceUserId,
            playerBootstrapAt(connectionId, sourceUserId, now, intervalMs),
        );
    }

    async bootstrapExisting() {
        let cursor = 0;
        const now = await this.now(this.source.manager);
        while (true) {
            const connections = await this.source
                .getRepository(UserConnection)
                .createQueryBuilder("connection")
                .select([
                    "connection.id",
                    "connection.sourceUserId",
                    "connection.profileUserId",
                ])
                .leftJoin(
                    PlayerConnectionSync,
                    "state",
                    "state.connectionId = connection.id AND state.sourceUserId = connection.sourceUserId",
                )
                .where("connection.id > :cursor", { cursor })
                .andWhere("state.connectionId IS NULL")
                .andWhere("connection.type IN (:...sources)", {
                    sources: Object.values(EConnectionType),
                })
                .orderBy("connection.id")
                .take(100)
                .getMany();
            if (!connections.length) return;
            // One entitlement query per page; lookup failures already hide the perk.
            const supporters = this.billing
                ? await this.billing.findSupporterUserIdsIn([
                      ...new Set(
                          connections.map(
                              (connection) => connection.profileUserId,
                          ),
                      ),
                  ])
                : new Set<string>();
            for (const connection of connections) {
                try {
                    await this.initialize(
                        connection.id,
                        connection.sourceUserId,
                        playerBootstrapAt(
                            connection.id,
                            connection.sourceUserId,
                            now,
                            playerRefreshIntervalMs(
                                supporters.has(connection.profileUserId),
                            ),
                        ),
                    );
                } catch (error) {
                    if (!(error instanceof PlayerSyncOwnershipLost))
                        throw error;
                }
            }
            cursor = connections[connections.length - 1].id;
        }
    }

    async due(cursor?: { at: Date; id: number }) {
        const now = await this.now(this.source.manager);
        const query = this.source
            .getRepository(PlayerConnectionSync)
            .createQueryBuilder("state")
            .innerJoin(
                UserConnection,
                "connection",
                "connection.id = state.connectionId",
            )
            .where("state.nextEligibleAt <= :now", { now })
            .andWhere("(state.retryAt IS NULL OR state.retryAt <= :now)")
            .andWhere(
                "(state.leaseExpiresAt IS NULL OR state.leaseExpiresAt <= :now)",
            )
            .andWhere(
                "(connection.authStatus IS NULL OR connection.authStatus != :reauthRequired)",
                { reauthRequired: EConnectionAuthStatus.REAUTH_REQUIRED },
            )
            .andWhere("state.outcome != :reauthOutcome", {
                reauthOutcome: "reauth_required",
            });
        if (cursor)
            query.andWhere(
                "(state.nextEligibleAt > :at OR (state.nextEligibleAt = :at AND state.connectionId > :id))",
                cursor,
            );
        return query
            .orderBy("state.nextEligibleAt")
            .addOrderBy("state.connectionId")
            .take(100)
            .getMany();
    }

    async status(userId: string, source: EConnectionType) {
        const connection = await this.findConnection(userId, source);
        if (!connection) return { source, status: "disconnected" as const };
        const state = await this.source
            .getRepository(PlayerConnectionSync)
            .findOneBy({
                connectionId: connection.id,
                sourceUserId: connection.sourceUserId,
            });
        if (!state)
            return {
                source,
                status: "unknown" as const,
                outcome: "unknown",
                lastSucceededAt: null,
                nextEligibleAt: null,
                pending: false,
            };
        const now = await this.now(this.source.manager);
        const pending =
            !!state.ownerToken &&
            !!state.leaseExpiresAt &&
            state.leaseExpiresAt > now;
        const outcome =
            !pending && state.ownerToken ? "incomplete" : state.outcome;
        const nextEligibleAt = new Date(
            Math.max(
                state.nextEligibleAt.getTime(),
                state.retryAt?.getTime() ?? 0,
            ),
        );
        const stages: Partial<Record<PlayerSyncStage, PlayerStageState>> = {};
        for (const stage of this.declaredStages(source)) {
            const current = state.stages[stage];
            if (current) stages[stage] = current;
        }
        return {
            source,
            status: pending
                ? ("pending" as const)
                : !successful(outcome) && outcome !== "unknown"
                  ? ("failed" as const)
                  : nextEligibleAt > now
                    ? ("cooldown" as const)
                    : ("eligible" as const),
            outcome,
            lastSucceededAt: state.lastSucceededAt,
            nextEligibleAt,
            pending,
            stages,
        };
    }

    async dueStages(owner: PlayerSyncOwner) {
        return this.ownedTransaction(owner, async (_manager, state, now) => {
            if (!(state instanceof PlayerConnectionSync))
                throw new Error("A full refresh owner is required");
            return this.declaredStages(owner.source).filter((stage) => {
                const current = state.stages[stage];
                return (
                    !current ||
                    Date.parse(current.nextEligibleAt) <= now.getTime()
                );
            });
        });
    }

    async failStage(
        owner: PlayerSyncOwner,
        stage: PlayerSyncStage,
        error: ProviderSyncError,
    ) {
        return this.ownedTransaction(owner, async (_manager, state) => {
            if (!(state instanceof PlayerConnectionSync))
                throw new Error("A full refresh owner is required");
            if (!this.declaredStages(owner.source).includes(stage)) return;
            const current = state.stages[stage];
            if (current) current.outcome = error.outcome;
            state.outcome = error.outcome;
        });
    }

    async claim(
        connectionId: number,
        sourceUserId: string,
        externalGameId?: number,
        fingerprint?: string,
    ): Promise<PlayerSyncOwner | null> {
        return this.source.transaction(async (manager) => {
            const connection = await this.connection(
                manager,
                connectionId,
                sourceUserId,
            );
            if (connection.authStatus === EConnectionAuthStatus.REAUTH_REQUIRED)
                return null;
            const now = await this.now(manager);
            let state: PlayerConnectionSync | PlayerGameSync | null;
            if (externalGameId == null)
                state = await manager.findOneBy(PlayerConnectionSync, {
                    connectionId,
                });
            else {
                await this.assertGameSource(
                    manager,
                    externalGameId,
                    connection.type,
                );
                state = await manager.findOneBy(PlayerGameSync, {
                    connectionId,
                    externalGameId,
                });
                if (!state)
                    state = await manager.save(
                        PlayerGameSync,
                        manager.create(PlayerGameSync, {
                            connectionId,
                            externalGameId,
                            sourceUserId,
                            nextEligibleAt: now,
                            reconcileAt: now,
                        }),
                    );
            }
            if (
                !state ||
                state.sourceUserId !== sourceUserId ||
                state.nextEligibleAt > now ||
                (state.retryAt && state.retryAt > now) ||
                (state.leaseExpiresAt && state.leaseExpiresAt > now)
            )
                return null;
            const reason =
                state instanceof PlayerGameSync
                    ? playerGameSelection(state, fingerprint, now)
                    : undefined;
            if (state instanceof PlayerGameSync && !reason) return null;
            state.ownerToken = randomUUID();
            state.attemptStartedAt = null;
            // Admission also covers queue delay; execution switches to a renewable short lease.
            state.leaseExpiresAt = new Date(
                now.getTime() + PLAYER_ATTEMPT_TIMEOUT_MS,
            );
            await manager.save(state);
            return {
                connectionId,
                sourceUserId,
                userId: connection.profileUserId,
                source: connection.type,
                ownerToken: state.ownerToken,
                ...(externalGameId == null ? {} : { externalGameId, reason }),
            };
        });
    }

    private async assertGameSources(
        manager: EntityManager,
        externalGameIds: number[],
        source: EConnectionType,
    ) {
        const ids = [...new Set(externalGameIds)];
        for (const id of ids) {
            if (!Number.isSafeInteger(id) || id <= 0)
                throw new BadRequestException("Invalid external game identity");
        }
        for (let i = 0; i < ids.length; i += GAME_SYNC_READ_BATCH_SIZE) {
            const chunk = ids.slice(i, i + GAME_SYNC_READ_BATCH_SIZE);
            const rows = await manager.getRepository(GameExternalGame).find({
                where: { id: In(chunk) },
                select: { id: true, category: true },
            });
            const validCount = rows.filter(
                (game) =>
                    ACHIEVEMENT_CONNECTION_SOURCE.get(game.category!) ===
                    source,
            ).length;
            if (validCount !== chunk.length)
                throw new BadRequestException(
                    "Achievement game does not belong to the requested source",
                );
        }
    }

    async claimGames(
        connectionId: number,
        sourceUserId: string,
        games: ReadonlyArray<{ externalGameId: number; fingerprint?: string }>,
    ): Promise<Array<{ owner: PlayerSyncOwner; fingerprint?: string }>> {
        if (games.length === 0) return [];
        assertPlayerSyncActive();

        // Pre-filter read-only so cooldown-only libraries avoid locking user_connection altogether.
        const conn = await this.source.getRepository(UserConnection).findOne({
            where: { id: connectionId },
            select: {
                id: true,
                profileUserId: true,
                sourceUserId: true,
                type: true,
                authStatus: true,
            },
        });
        if (!conn || conn.sourceUserId !== sourceUserId)
            throw new PlayerSyncOwnershipLost();
        if (conn.authStatus === EConnectionAuthStatus.REAUTH_REQUIRED)
            return [];

        const uniqueIds = [...new Set(games.map((g) => g.externalGameId))];
        await this.assertGameSources(this.source.manager, uniqueIds, conn.type);
        const preNow = await this.now(this.source.manager);

        const existingById = new Map<number, PlayerGameSync>();
        for (let i = 0; i < uniqueIds.length; i += GAME_SYNC_READ_BATCH_SIZE) {
            const chunk = uniqueIds.slice(i, i + GAME_SYNC_READ_BATCH_SIZE);
            const rows = await this.source.getRepository(PlayerGameSync).find({
                where: { connectionId, externalGameId: In(chunk) },
            });
            for (const row of rows)
                existingById.set(Number(row.externalGameId), row);
        }

        const candidates = games.filter(({ externalGameId, fingerprint }) => {
            const existing = existingById.get(externalGameId);
            if (!existing) return true;
            if (existing.sourceUserId !== sourceUserId) return false;
            return (
                playerGameSelection(existing, fingerprint, preNow) != undefined
            );
        });
        if (candidates.length === 0) return [];

        const claimed: Array<{
            owner: PlayerSyncOwner;
            fingerprint?: string;
        }> = [];
        for (
            let i = 0;
            i < candidates.length;
            i += GAME_SYNC_WRITE_CHUNK_SIZE
        ) {
            assertPlayerSyncActive();
            const chunk = candidates.slice(i, i + GAME_SYNC_WRITE_CHUNK_SIZE);
            const chunkResult = await this.source.transaction(
                async (manager) => {
                    const connection = await this.connection(
                        manager,
                        connectionId,
                        sourceUserId,
                    );
                    if (
                        connection.authStatus ===
                        EConnectionAuthStatus.REAUTH_REQUIRED
                    )
                        return null;
                    const now = await this.now(manager);
                    const chunkIds = [
                        ...new Set(chunk.map((item) => item.externalGameId)),
                    ].sort((a, b) => a - b);
                    const lockedRows = await manager
                        .getRepository(PlayerGameSync)
                        .createQueryBuilder("state")
                        .where("state.connectionId = :connectionId", {
                            connectionId,
                        })
                        .andWhere("state.externalGameId IN (:...ids)", {
                            ids: chunkIds,
                        })
                        .orderBy("state.externalGameId", "ASC")
                        .setLock("pessimistic_write")
                        .getMany();
                    const byId = new Map<number, PlayerGameSync>(
                        lockedRows.map((row) => [
                            Number(row.externalGameId),
                            row,
                        ]),
                    );

                    const toUpsert: Array<Partial<PlayerGameSync>> = [];
                    const chunkClaimed: Array<{
                        owner: PlayerSyncOwner;
                        fingerprint?: string;
                    }> = [];
                    for (const { externalGameId, fingerprint } of chunk) {
                        let state = byId.get(externalGameId);
                        const isNew = !state;
                        if (!state) {
                            state = manager.create(PlayerGameSync, {
                                connectionId,
                                externalGameId,
                                sourceUserId,
                                checkedAt: null,
                                outcome: "unknown",
                                activityFingerprint: null,
                                nextEligibleAt: now,
                                reconcileAt: now,
                                retryAt: null,
                                ownerToken: null,
                                leaseExpiresAt: null,
                                attemptStartedAt: null,
                            });
                        }
                        if (
                            state.sourceUserId !== sourceUserId ||
                            state.nextEligibleAt > now ||
                            (state.retryAt && state.retryAt > now) ||
                            (state.leaseExpiresAt && state.leaseExpiresAt > now)
                        )
                            continue;
                        const reason = playerGameSelection(
                            state,
                            fingerprint,
                            now,
                        );
                        if (!reason) continue;

                        state.ownerToken = randomUUID();
                        state.attemptStartedAt = null;
                        // Admission also covers queue delay; execution switches to a renewable short lease.
                        state.leaseExpiresAt = new Date(
                            now.getTime() + PLAYER_ATTEMPT_TIMEOUT_MS,
                        );
                        if (isNew) byId.set(externalGameId, state);
                        toUpsert.push({
                            connectionId,
                            externalGameId,
                            sourceUserId: state.sourceUserId,
                            checkedAt: state.checkedAt,
                            outcome: state.outcome,
                            activityFingerprint: state.activityFingerprint,
                            nextEligibleAt: state.nextEligibleAt,
                            reconcileAt: state.reconcileAt,
                            retryAt: state.retryAt,
                            ownerToken: state.ownerToken,
                            leaseExpiresAt: state.leaseExpiresAt,
                            attemptStartedAt: state.attemptStartedAt,
                        });
                        chunkClaimed.push({
                            owner: {
                                connectionId,
                                sourceUserId,
                                userId: connection.profileUserId,
                                source: connection.type,
                                ownerToken: state.ownerToken,
                                externalGameId,
                                reason,
                            },
                            fingerprint,
                        });
                    }
                    if (toUpsert.length > 0) {
                        await manager.upsert(PlayerGameSync, toUpsert, [
                            "connectionId",
                            "externalGameId",
                        ]);
                    }
                    return chunkClaimed;
                },
            );
            if (chunkResult === null) return claimed;
            claimed.push(...chunkResult);
        }
        return claimed;
    }

    async enqueueMany(
        items: ReadonlyArray<{
            owner: PlayerSyncOwner;
            name: string;
            data: Record<string, unknown>;
        }>,
        queue: Pick<Queue, "add" | "getJob"> & Partial<Pick<Queue, "addBulk">>,
    ) {
        if (items.length === 0) return [];
        for (let i = 0; i < items.length; i += GAME_SYNC_WRITE_CHUNK_SIZE) {
            const chunk = items.slice(i, i + GAME_SYNC_WRITE_CHUNK_SIZE);
            try {
                await this.assertCurrentGames(chunk.map((item) => item.owner));
                const jobs = chunk.map(({ owner, name, data }) => ({
                    name,
                    data: { ...data, owner },
                    opts: { jobId: `player-sync-${owner.ownerToken}` },
                }));
                if (queue.addBulk) {
                    await queue.addBulk(jobs);
                } else {
                    for (const job of jobs)
                        await queue.add(job.name, job.data, job.opts);
                }
            } catch (error) {
                await this.compensateUnqueued(
                    items.slice(i).map((item) => item.owner),
                    queue,
                );
                throw error;
            }
        }
        return [];
    }

    private async assertCurrentGames(owners: ReadonlyArray<PlayerSyncOwner>) {
        if (owners.length === 0) return;
        assertPlayerSyncActive();
        const first = owners[0];
        await this.source.transaction(async (manager) => {
            const connection = await this.connection(
                manager,
                first.connectionId,
                first.sourceUserId,
            );
            if (
                connection.profileUserId !== first.userId ||
                connection.type !== first.source
            )
                throw new PlayerSyncOwnershipLost();
            const ids = owners
                .map((owner) => owner.externalGameId!)
                .sort((a, b) => a - b);
            const rows = await manager
                .getRepository(PlayerGameSync)
                .createQueryBuilder("state")
                .where("state.connectionId = :connectionId", {
                    connectionId: first.connectionId,
                })
                .andWhere("state.externalGameId IN (:...ids)", { ids })
                .orderBy("state.externalGameId", "ASC")
                .setLock("pessimistic_write")
                .getMany();
            const byId = new Map(
                rows.map((row) => [Number(row.externalGameId), row]),
            );
            const now = await this.now(manager);
            for (const owner of owners) {
                const state = byId.get(owner.externalGameId!);
                if (
                    !state ||
                    state.sourceUserId !== owner.sourceUserId ||
                    state.ownerToken !== owner.ownerToken ||
                    !state.leaseExpiresAt ||
                    state.leaseExpiresAt <= now ||
                    (state.attemptStartedAt &&
                        state.attemptStartedAt.getTime() +
                            PLAYER_ATTEMPT_TIMEOUT_MS <=
                            now.getTime())
                )
                    throw new PlayerSyncOwnershipLost();
            }
            assertPlayerSyncActive();
        });
    }

    private async compensateUnqueued(
        owners: ReadonlyArray<PlayerSyncOwner>,
        queue: Pick<Queue, "getJob">,
    ) {
        if (owners.length === 0) return;
        try {
            const unqueued: PlayerSyncOwner[] = [];
            for (const owner of owners) {
                const jobId = `player-sync-${owner.ownerToken}`;
                if (queue.getJob && (await queue.getJob(jobId))) continue;
                unqueued.push(owner);
            }
            if (unqueued.length === 0) return;
            const first = unqueued[0];
            for (
                let i = 0;
                i < unqueued.length;
                i += GAME_SYNC_WRITE_CHUNK_SIZE
            ) {
                const chunk = unqueued.slice(i, i + GAME_SYNC_WRITE_CHUNK_SIZE);
                await this.source.transaction(async (manager) => {
                    await this.connection(
                        manager,
                        first.connectionId,
                        first.sourceUserId,
                    );
                    const ids = chunk
                        .map((owner) => owner.externalGameId!)
                        .sort((a, b) => a - b);
                    const rows = await manager
                        .getRepository(PlayerGameSync)
                        .createQueryBuilder("state")
                        .where("state.connectionId = :connectionId", {
                            connectionId: first.connectionId,
                        })
                        .andWhere("state.externalGameId IN (:...ids)", { ids })
                        .orderBy("state.externalGameId", "ASC")
                        .setLock("pessimistic_write")
                        .getMany();
                    const byId = new Map(
                        rows.map((row) => [Number(row.externalGameId), row]),
                    );
                    const now = await this.now(manager);
                    const releaseIds: number[] = [];
                    for (const owner of chunk) {
                        const state = byId.get(owner.externalGameId!);
                        if (
                            !state ||
                            state.attemptStartedAt ||
                            state.sourceUserId !== owner.sourceUserId ||
                            state.ownerToken !== owner.ownerToken ||
                            !state.leaseExpiresAt ||
                            state.leaseExpiresAt <= now
                        )
                            continue;
                        releaseIds.push(owner.externalGameId!);
                    }
                    if (releaseIds.length > 0) {
                        await manager
                            .createQueryBuilder()
                            .update(PlayerGameSync)
                            .set({ ownerToken: null, leaseExpiresAt: null })
                            .where("connectionId = :connectionId", {
                                connectionId: first.connectionId,
                            })
                            .andWhere("externalGameId IN (:...releaseIds)", {
                                releaseIds,
                            })
                            .andWhere("attemptStartedAt IS NULL")
                            .execute();
                    }
                });
            }
        } catch {
            // An uncertain enqueue or stale owner recovers through lease expiry.
        }
    }

    private async lockedOwner(manager: EntityManager, owner: PlayerSyncOwner) {
        const connection = await this.connection(
            manager,
            owner.connectionId,
            owner.sourceUserId,
        );
        if (
            connection.profileUserId !== owner.userId ||
            connection.type !== owner.source
        )
            throw new PlayerSyncOwnershipLost();
        if (owner.externalGameId != null)
            await this.assertGameSource(
                manager,
                owner.externalGameId,
                owner.source,
            );
        const state =
            owner.externalGameId == null
                ? await manager.findOne(PlayerConnectionSync, {
                      where: { connectionId: owner.connectionId },
                      lock: { mode: "pessimistic_write" },
                  })
                : await manager.findOne(PlayerGameSync, {
                      where: {
                          connectionId: owner.connectionId,
                          externalGameId: owner.externalGameId,
                      },
                      lock: { mode: "pessimistic_write" },
                  });
        const now = await this.now(manager);
        if (
            !state ||
            state.sourceUserId !== owner.sourceUserId ||
            state.ownerToken !== owner.ownerToken ||
            !state.leaseExpiresAt ||
            state.leaseExpiresAt <= now ||
            (state.attemptStartedAt &&
                state.attemptStartedAt.getTime() + PLAYER_ATTEMPT_TIMEOUT_MS <=
                    now.getTime())
        )
            throw new PlayerSyncOwnershipLost();
        return { state, now };
    }

    async ownedTransaction<T>(
        owner: PlayerSyncOwner,
        work: (
            manager: EntityManager,
            state: PlayerConnectionSync | PlayerGameSync,
            now: Date,
        ) => Promise<T>,
    ): Promise<T> {
        assertPlayerSyncActive();
        return runInTransaction(async () => {
            const manager = this.source.manager;
            const { state, now } = await this.lockedOwner(manager, owner);
            const leaseExpiresAt = state.leaseExpiresAt!;
            const result = await work(manager, state, now);
            assertPlayerSyncActive();
            if (leaseExpiresAt <= (await this.now(manager)))
                throw new PlayerSyncOwnershipLost();
            await manager.save(state);
            return result;
        });
    }

    async start(owner: PlayerSyncOwner) {
        return this.ownedTransaction(owner, async (_manager, state, now) => {
            state.attemptStartedAt ??= now;
            state.leaseExpiresAt = new Date(
                Math.min(
                    now.getTime() + PLAYER_OWNER_LEASE_MS,
                    state.attemptStartedAt.getTime() +
                        PLAYER_ATTEMPT_TIMEOUT_MS,
                ),
            );
        });
    }
    async renew(owner: PlayerSyncOwner) {
        return this.ownedTransaction(owner, async (_manager, state, now) => {
            if (!state.attemptStartedAt) throw new PlayerSyncOwnershipLost();
            state.leaseExpiresAt = new Date(
                Math.min(
                    now.getTime() + PLAYER_OWNER_LEASE_MS,
                    state.attemptStartedAt.getTime() +
                        PLAYER_ATTEMPT_TIMEOUT_MS,
                ),
            );
        });
    }

    async runOwned<T>(
        owner: PlayerSyncOwner,
        work: () => Promise<T>,
    ): Promise<T> {
        await this.start(owner);
        let pending: Promise<unknown> | undefined;
        const timer = setInterval(() => {
            if (!pending)
                pending = this.renew(owner)
                    .catch(() => clearInterval(timer))
                    .finally(() => {
                        pending = undefined;
                    });
        }, PLAYER_OWNER_LEASE_MS / 3);
        try {
            return await runPlayerSyncAttempt(() =>
                runWithPlayerSyncOwner(
                    owner,
                    (work) => this.write(owner, work),
                    work,
                ),
            );
        } finally {
            clearInterval(timer);
            await pending;
        }
    }

    async enqueue(
        owner: PlayerSyncOwner,
        queue: Pick<Queue, "add" | "getJob">,
        name: string,
        data: Record<string, unknown>,
    ) {
        const jobId = `player-sync-${owner.ownerToken}`;
        try {
            await this.assertCurrent(owner);
            return await queue.add(name, { ...data, owner }, { jobId });
        } catch (error) {
            try {
                if (!(await queue.getJob(jobId))) await this.compensate(owner);
            } catch {
                // An uncertain enqueue or stale owner recovers through lease expiry.
            }
            throw error;
        }
    }

    async assertCurrent(owner: PlayerSyncOwner) {
        assertPlayerSyncActive();
        await this.source.transaction(async (manager) => {
            await this.lockedOwner(manager, owner);
            assertPlayerSyncActive();
        });
    }

    async compensate(owner: PlayerSyncOwner) {
        return this.ownedTransaction(owner, async (_manager, state) => {
            if (state.attemptStartedAt) return;
            state.ownerToken = null;
            state.leaseExpiresAt = null;
        });
    }

    async completeStage(
        owner: PlayerSyncOwner,
        stage: PlayerSyncStage,
        outcome: "complete" | "empty",
    ) {
        const intervalMs = await this.refreshIntervalMs(owner.userId);
        return this.ownedTransaction(owner, async (_manager, state, now) => {
            if (!(state instanceof PlayerConnectionSync))
                throw new Error("A full refresh owner is required");
            if (!this.declaredStages(owner.source).includes(stage)) return;
            state.stages[stage] = {
                outcome,
                lastSucceededAt: now.toISOString(),
                nextEligibleAt: new Date(
                    now.getTime() + intervalMs,
                ).toISOString(),
            };
        });
    }

    async finish(owner: PlayerSyncOwner, error?: ProviderSyncError) {
        const intervalMs =
            error || owner.externalGameId != null
                ? PLAYER_REFRESH_INTERVAL_MS
                : await this.refreshIntervalMs(owner.userId);
        return this.ownedTransaction(owner, async (manager, state, now) => {
            if (error) {
                state.outcome = error.outcome;
                state.retryAt =
                    error.outcome === "reauth_required"
                        ? null
                        : new Date(
                              now.getTime() +
                                  Math.max(
                                      60 * 60_000,
                                      error.retryAfterMs ?? 0,
                                  ),
                          );
                if (
                    error.outcome === "reauth_required" &&
                    state instanceof PlayerGameSync
                ) {
                    await manager.update(
                        PlayerConnectionSync,
                        {
                            connectionId: owner.connectionId,
                            sourceUserId: owner.sourceUserId,
                        },
                        { outcome: "reauth_required", retryAt: null },
                    );
                }
            } else if (state instanceof PlayerConnectionSync) {
                const declared = this.declaredStages(owner.source);
                const stages = declared.flatMap((stage) => {
                    const current = state.stages[stage];
                    return current ? [current] : [];
                });
                state.nextEligibleAt = new Date(
                    Math.min(
                        ...stages.map((stage) =>
                            Date.parse(stage.nextEligibleAt),
                        ),
                    ),
                );
                if (stages.every((stage) => successful(stage.outcome))) {
                    state.lastSucceededAt = now;
                    state.nextEligibleAt = new Date(now.getTime() + intervalMs);
                    for (const stage of stages)
                        stage.nextEligibleAt =
                            state.nextEligibleAt.toISOString();
                    state.outcome = stages.every(
                        (stage) => stage.outcome === "empty",
                    )
                        ? "empty"
                        : "complete";
                }
                state.retryAt = null;
            }
            state.ownerToken = null;
            state.leaseExpiresAt = null;
        });
    }

    async completeGame(
        owner: PlayerSyncOwner,
        outcome: "complete" | "empty" | "unsupported",
        fingerprint: string | null,
        transactionManager?: EntityManager,
    ) {
        const intervalMs = await this.refreshIntervalMs(owner.userId);
        const complete = async (
            state: PlayerConnectionSync | PlayerGameSync,
            now: Date,
        ) => {
            if (!(state instanceof PlayerGameSync))
                throw new Error("A game refresh owner is required");
            state.checkedAt = now;
            state.outcome = outcome;
            state.activityFingerprint = fingerprint;
            state.nextEligibleAt = new Date(now.getTime() + intervalMs);
            state.reconcileAt = new Date(
                now.getTime() + PLAYER_RECONCILE_INTERVAL_MS,
            );
            state.retryAt = null;
            state.ownerToken = null;
            state.leaseExpiresAt = null;
        };

        if (transactionManager) {
            assertPlayerSyncActive();
            const { state, now } = await this.lockedOwner(
                transactionManager,
                owner,
            );
            await complete(state, now);
            assertPlayerSyncActive();
            await transactionManager.save(state);
            return;
        }

        return this.ownedTransaction(owner, async (_manager, state, now) =>
            complete(state, now),
        );
    }
}
