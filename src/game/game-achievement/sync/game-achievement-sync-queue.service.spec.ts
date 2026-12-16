import {
    playerStateFixture,
    playerOwner,
} from "../../../sync/player-data/player-sync.fixture";
import { GameAchievementSyncQueueService } from "./game-achievement-sync-queue.service";
import { EConnectionType } from "../../../connection/connections.constants";
import { Logger } from "@nestjs/common";
import {
    playerGameSelection,
    PLAYER_REFRESH_INTERVAL_MS,
    PLAYER_RECONCILE_INTERVAL_MS,
} from "../../../sync/player-data/player-sync-policy";
import {
    GAME_ACHIEVEMENT_PLAYSTATION_JOB_NAME,
    GAME_ACHIEVEMENT_RETROACHIEVEMENTS_JOB_NAME,
    GAME_ACHIEVEMENT_STEAM_JOB_NAME,
    GAME_ACHIEVEMENT_XBOX_JOB_NAME,
} from "./game-achievement-sync.constants";

describe("achievement queue admission", () => {
    it("does not schedule account-specific jobs on repeated construction", () => {
        const add = jest.fn();
        new GameAchievementSyncQueueService(
            { add } as any,
            playerStateFixture() as any,
        );
        new GameAchievementSyncQueueService(
            { add } as any,
            playerStateFixture() as any,
        );
        expect(add).not.toHaveBeenCalled();
    });

    it.each([
        EConnectionType.STEAM,
        EConnectionType.PSN,
        EConnectionType.XBOX,
        EConnectionType.GOG,
        EConnectionType.RETROACHIEVEMENTS,
    ])("propagates rejected Redis writes for %s", async (source) => {
        const failure = new Error("Redis unavailable");
        const service = new GameAchievementSyncQueueService(
            {
                add: jest.fn().mockRejectedValue(failure),
            } as any,
            playerStateFixture() as any,
        );
        await expect(
            service.addUserSyncJob("test-user", 1, source),
        ).rejects.toBe(failure);
    });

    it("adds a job only after per-game selection admits an owner", async () => {
        const queue = { add: jest.fn() };
        const state = playerStateFixture();
        const owner = {
            ...playerOwner("test-user", EConnectionType.STEAM, 1),
            reason: "reconciliation" as const,
        };
        state.claim
            .mockResolvedValueOnce(null as any)
            .mockResolvedValueOnce(owner);
        const service = new GameAchievementSyncQueueService(
            queue as any,
            state as any,
        );

        await service.addUserSyncJob(
            "test-user",
            1,
            EConnectionType.STEAM,
            "same-activity",
        );
        expect(queue.add).not.toHaveBeenCalled();

        await service.addUserSyncJob(
            "test-user",
            1,
            EConnectionType.STEAM,
            "same-activity",
        );
        expect(queue.add).toHaveBeenCalledTimes(1);
        expect(queue.add.mock.calls[0][1]).toMatchObject({
            activityFingerprint: "same-activity",
            owner: { reason: "reconciliation" },
        });
    });

    it("uses the RetroAchievements job name for a RetroAchievements connection", async () => {
        const queue = { add: jest.fn().mockResolvedValue(undefined) };
        const state = playerStateFixture();
        const service = new GameAchievementSyncQueueService(
            queue as any,
            state as any,
        );

        await service.addUserSyncJob(
            "test-user",
            1,
            EConnectionType.RETROACHIEVEMENTS,
        );

        expect(queue.add).toHaveBeenCalledTimes(1);
        expect(queue.add.mock.calls[0][0]).toBe(
            GAME_ACHIEVEMENT_RETROACHIEVEMENTS_JOB_NAME,
        );
        expect(queue.add.mock.calls[0][1].owner.source).toBe(
            EConnectionType.RETROACHIEVEMENTS,
        );
    });

    it("keeps provider/game identities distinct in compact jobs", async () => {
        const sources = [
            EConnectionType.STEAM,
            EConnectionType.PSN,
            EConnectionType.XBOX,
        ];
        const ids = new Map(
            sources.map((source, index) => [source, index + 1]),
        );
        const state = {
            findConnection: jest.fn(async (userId, source) => ({
                id: ids.get(source),
                profileUserId: userId,
                sourceUserId: `account-${source}`,
                type: source,
            })),
            claim: jest.fn(
                async (connectionId, sourceUserId, externalGameId) => ({
                    connectionId,
                    sourceUserId,
                    userId: "test-user",
                    source: sources[connectionId - 1],
                    ownerToken: `owner-${connectionId}-${externalGameId}`,
                    externalGameId,
                    reason: "activity" as const,
                }),
            ),
            enqueue: jest.fn((owner, queue, name, data) =>
                queue.add(
                    name,
                    { ...data, owner },
                    { jobId: `player-sync-${owner.ownerToken}` },
                ),
            ),
        };
        const queue = { add: jest.fn().mockResolvedValue(undefined) };
        const service = new GameAchievementSyncQueueService(
            queue as any,
            state as any,
        );

        await service.addUserSyncJob(
            "test-user",
            101,
            EConnectionType.STEAM,
            "a",
        );
        await service.addUserSyncJob(
            "test-user",
            102,
            EConnectionType.STEAM,
            "b",
        );
        await service.addUserSyncJob(
            "test-user",
            201,
            EConnectionType.PSN,
            "c",
        );
        await service.addUserSyncJob(
            "test-user",
            301,
            EConnectionType.XBOX,
            "d",
        );

        expect(queue.add.mock.calls.map(([name]) => name)).toEqual([
            GAME_ACHIEVEMENT_STEAM_JOB_NAME,
            GAME_ACHIEVEMENT_STEAM_JOB_NAME,
            GAME_ACHIEVEMENT_PLAYSTATION_JOB_NAME,
            GAME_ACHIEVEMENT_XBOX_JOB_NAME,
        ]);
        expect(
            queue.add.mock.calls.map(([, data]) => [
                data.externalGameId,
                data.owner.connectionId,
                data.owner.source,
                data.owner.reason,
            ]),
        ).toEqual([
            [101, 1, EConnectionType.STEAM, "activity"],
            [102, 1, EConnectionType.STEAM, "activity"],
            [201, 2, EConnectionType.PSN, "activity"],
            [301, 3, EConnectionType.XBOX, "activity"],
        ]);
        for (const [, data] of queue.add.mock.calls)
            expect(Object.keys(data).sort()).toEqual([
                "activityFingerprint",
                "externalGameId",
                "owner",
                "userId",
            ]);
    });
});

test("a 1,001-game library selects only five changed games on its second eligible run", async () => {
    const logging = jest
        .spyOn(Logger.prototype, "log")
        .mockImplementation(() => undefined);
    const games = new Map<number, any>();
    let now = new Date("2026-10-25T00:00:00Z");
    let pendingFingerprint = "";
    const queue = { add: jest.fn() };
    const state = {
        findConnection: jest
            .fn()
            .mockResolvedValue({ id: 1, sourceUserId: "account" }),
        claim: jest.fn(async (_id, _account, gameId, fingerprint) => {
            const reason = playerGameSelection(
                games.get(gameId),
                fingerprint,
                now,
            );
            pendingFingerprint = fingerprint;
            return reason ? { externalGameId: gameId, reason } : null;
        }),
        enqueue: jest.fn(async (owner, queue, name, payload) => {
            await queue.add(name, payload);
            games.set(owner.externalGameId, {
                checkedAt: now,
                outcome: "complete",
                activityFingerprint: pendingFingerprint,
                nextEligibleAt: new Date(
                    now.getTime() + PLAYER_REFRESH_INTERVAL_MS,
                ),
                reconcileAt: new Date(
                    now.getTime() + PLAYER_RECONCILE_INTERVAL_MS,
                ),
            });
        }),
    };
    const service = new GameAchievementSyncQueueService(
        queue as any,
        state as any,
    );
    try {
        for (let id = 1; id <= 1001; id++)
            await service.addUserSyncJob(
                "user",
                id,
                EConnectionType.STEAM,
                "100:0",
            );
        expect(queue.add).toHaveBeenCalledTimes(1001);
        queue.add.mockClear();
        state.claim.mockClear();
        now = new Date(now.getTime() + PLAYER_REFRESH_INTERVAL_MS);
        for (let id = 1; id <= 1001; id++)
            await service.addUserSyncJob(
                "user",
                id,
                EConnectionType.STEAM,
                id <= 5 ? "110:10" : "100:0",
            );
        expect(queue.add).toHaveBeenCalledTimes(5);
        expect(state.claim).toHaveBeenCalledTimes(1001);
        expect(games.size).toBe(1001);
        expect(
            [...games.values()].filter(
                (game) => game.activityFingerprint === "110:10",
            ),
        ).toHaveLength(5);
    } finally {
        logging.mockRestore();
    }
});

describe("batched achievement queue admission", () => {
    it("claims and bulk-enqueues only eligible games in one connection lookup", async () => {
        const logging = jest
            .spyOn(Logger.prototype, "log")
            .mockImplementation(() => undefined);
        const queue = {
            add: jest.fn(),
            addBulk: jest.fn().mockResolvedValue([]),
            getJob: jest.fn().mockResolvedValue(null),
        };
        const state = playerStateFixture();
        state.claimGames.mockResolvedValueOnce([
            {
                owner: {
                    ...playerOwner("test-user", EConnectionType.STEAM, 101),
                    reason: "activity" as const,
                },
                fingerprint: "changed",
            },
            {
                owner: {
                    ...playerOwner("test-user", EConnectionType.STEAM, 103),
                    reason: "initial" as const,
                },
                fingerprint: "new",
            },
        ]);
        const service = new GameAchievementSyncQueueService(
            queue as any,
            state as any,
        );

        try {
            const result = await service.addUserSyncJobs(
                "test-user",
                EConnectionType.STEAM,
                [
                    { externalGameId: 101, activityFingerprint: "changed" },
                    { externalGameId: 102, activityFingerprint: "unchanged" },
                    { externalGameId: 103, activityFingerprint: "new" },
                ],
            );

            expect(result).toEqual({ status: "queued", queued: 2 });
            expect(state.findConnection).toHaveBeenCalledTimes(1);
            expect(state.claimGames).toHaveBeenCalledTimes(1);
            expect(state.enqueueMany).toHaveBeenCalledTimes(1);
            expect(queue.addBulk).toHaveBeenCalledTimes(1);
            expect(queue.add).not.toHaveBeenCalled();
            expect(
                queue.addBulk.mock.calls[0][0].map((job: any) => [
                    job.name,
                    job.data.externalGameId,
                    job.data.activityFingerprint,
                    job.data.owner.reason,
                ]),
            ).toEqual([
                [GAME_ACHIEVEMENT_STEAM_JOB_NAME, 101, "changed", "activity"],
                [GAME_ACHIEVEMENT_STEAM_JOB_NAME, 103, "new", "initial"],
            ]);
        } finally {
            logging.mockRestore();
        }
    });

    it("skips enqueue when every game is in cooldown and rejects invalid game ids", async () => {
        const queue = { add: jest.fn(), addBulk: jest.fn() };
        const state = playerStateFixture();
        state.claimGames.mockResolvedValueOnce([]);
        const service = new GameAchievementSyncQueueService(
            queue as any,
            state as any,
        );

        await expect(
            service.addUserSyncJobs("test-user", EConnectionType.STEAM, [
                { externalGameId: 101, activityFingerprint: "same" },
            ]),
        ).resolves.toEqual({ status: "pending-or-cooldown" });
        expect(state.enqueueMany).not.toHaveBeenCalled();
        expect(queue.addBulk).not.toHaveBeenCalled();

        await expect(
            service.addUserSyncJobs("test-user", EConnectionType.STEAM, [
                { externalGameId: 0, activityFingerprint: "bad" },
            ]),
        ).rejects.toThrow("Invalid external game identity");
    });
});
