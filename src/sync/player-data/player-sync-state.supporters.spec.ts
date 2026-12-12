import { PlayerSyncStateService } from "./player-sync-state.service";
import { PlayerConnectionSync } from "./entity/player-connection-sync.entity";
import { PlayerGameSync } from "./entity/player-game-sync.entity";
import { playerOwner } from "./player-sync.fixture";
import {
    PLAYER_RECONCILE_INTERVAL_MS,
    PLAYER_REFRESH_INTERVAL_MS,
    PLAYER_SUPPORTER_REFRESH_INTERVAL_MS,
    playerBootstrapAt,
} from "./player-sync-policy";
import { EConnectionType } from "../../connection/connections.constants";

const now = new Date("2026-10-25T12:00:00Z");
const supporterInterval = PLAYER_SUPPORTER_REFRESH_INTERVAL_MS;

function stageState() {
    const state = new PlayerConnectionSync();
    state.connectionId = 1;
    state.sourceUserId = "account";
    state.nextEligibleAt = now;
    state.stages = {
        playtime: {
            outcome: "unknown",
            lastSucceededAt: null,
            nextEligibleAt: now.toISOString(),
        },
        discovery: {
            outcome: "unknown",
            lastSucceededAt: null,
            nextEligibleAt: now.toISOString(),
        },
    };
    return state;
}

function gameState() {
    const state = new PlayerGameSync();
    state.connectionId = 1;
    state.externalGameId = 1;
    state.sourceUserId = "account";
    state.nextEligibleAt = now;
    state.reconcileAt = now;
    return state;
}

function stubTransaction(
    service: PlayerSyncStateService,
    state: PlayerConnectionSync | PlayerGameSync,
) {
    jest.spyOn(service, "ownedTransaction").mockImplementation(((
        _owner: any,
        work: any,
    ) => work({}, state, now)) as any);
}

function bootstrapSource(pages: unknown[][]) {
    const getMany = jest.fn(async () => pages.shift() ?? []);
    const builder: any = {
        select: jest.fn(() => builder),
        leftJoin: jest.fn(() => builder),
        where: jest.fn(() => builder),
        andWhere: jest.fn(() => builder),
        orderBy: jest.fn(() => builder),
        take: jest.fn(() => builder),
        getMany,
    };
    return {
        manager: {},
        getRepository: () => ({ createQueryBuilder: () => builder }),
    };
}

test("supporter stages and finish use the hourly cadence", async () => {
    const billing = { isSupporter: jest.fn().mockResolvedValue(true) };
    const service = new PlayerSyncStateService(
        {} as any,
        undefined,
        billing as any,
    );
    const state = stageState();
    stubTransaction(service, state);
    const owner = playerOwner("supporter");

    await service.completeStage(owner, "playtime", "empty");
    expect(state.stages.playtime?.nextEligibleAt).toBe(
        new Date(now.getTime() + supporterInterval).toISOString(),
    );

    await service.completeStage(owner, "discovery", "empty");
    await service.finish(owner);
    expect(state.nextEligibleAt).toEqual(
        new Date(now.getTime() + supporterInterval),
    );
    expect(billing.isSupporter).toHaveBeenCalledWith("supporter");
});

test("supporter game checks use the hourly cadence and keep weekly reconciliation", async () => {
    const billing = { isSupporter: jest.fn().mockResolvedValue(true) };
    const service = new PlayerSyncStateService(
        {} as any,
        undefined,
        billing as any,
    );
    const state = gameState();
    stubTransaction(service, state);

    await service.completeGame(
        playerOwner("supporter", EConnectionType.STEAM, 1),
        "empty",
        "fingerprint",
    );

    expect(state.nextEligibleAt).toEqual(
        new Date(now.getTime() + supporterInterval),
    );
    expect(state.reconcileAt).toEqual(
        new Date(now.getTime() + PLAYER_RECONCILE_INTERVAL_MS),
    );
});

test("absent or failing billing keeps the daily cadence", async () => {
    const failing = {
        isSupporter: jest.fn().mockRejectedValue(new Error("billing down")),
    };
    const services = [
        new PlayerSyncStateService({} as any),
        new PlayerSyncStateService({} as any, undefined, {
            isSupporter: jest.fn().mockResolvedValue(false),
        } as any),
        new PlayerSyncStateService({} as any, undefined, failing as any),
    ];

    for (const service of services) {
        const state = stageState();
        stubTransaction(service, state);
        await service.completeStage(
            playerOwner("non-supporter"),
            "playtime",
            "empty",
        );
        expect(state.stages.playtime?.nextEligibleAt).toBe(
            new Date(now.getTime() + PLAYER_REFRESH_INTERVAL_MS).toISOString(),
        );
    }
});

test("supporter bootstrap lands inside the next hour", async () => {
    const billing = { isSupporter: jest.fn().mockResolvedValue(true) };
    const service = new PlayerSyncStateService(
        {} as any,
        undefined,
        billing as any,
    );
    jest.spyOn(service as any, "now").mockResolvedValue(now);
    const initialize = jest
        .spyOn(service, "initialize")
        .mockResolvedValue(undefined as any);

    await service.initializeExisting(1, "account", "supporter");

    const dueAt = initialize.mock.calls[0][2];
    expect(dueAt!.getTime()).toBeGreaterThanOrEqual(now.getTime());
    expect(dueAt!.getTime()).toBeLessThan(now.getTime() + supporterInterval);
    expect(billing.isSupporter).toHaveBeenCalledWith("supporter");
});

test("bootstrap resolves supporter ids once per page and stamps matching intervals", async () => {
    const source = bootstrapSource([
        [
            { id: 1, sourceUserId: "a", profileUserId: "supporter" },
            { id: 2, sourceUserId: "b", profileUserId: "standard" },
        ],
    ]);
    const billing = {
        isSupporter: jest.fn(),
        findSupporterUserIdsIn: jest
            .fn()
            .mockResolvedValue(new Set(["supporter"])),
    };
    const service = new PlayerSyncStateService(
        source as any,
        undefined,
        billing as any,
    );
    jest.spyOn(service as any, "now").mockResolvedValue(now);
    const initialize = jest
        .spyOn(service, "initialize")
        .mockResolvedValue(undefined as any);

    await service.bootstrapExisting();

    expect(billing.findSupporterUserIdsIn).toHaveBeenCalledTimes(1);
    expect(billing.findSupporterUserIdsIn).toHaveBeenCalledWith([
        "supporter",
        "standard",
    ]);
    expect(initialize.mock.calls[0][2]).toEqual(
        playerBootstrapAt(1, "a", now, supporterInterval),
    );
    expect(initialize.mock.calls[1][2]).toEqual(
        playerBootstrapAt(2, "b", now, PLAYER_REFRESH_INTERVAL_MS),
    );
});

test("bootstrap without billing stamps the daily interval", async () => {
    const source = bootstrapSource([
        [{ id: 1, sourceUserId: "a", profileUserId: "standard" }],
    ]);
    const service = new PlayerSyncStateService(source as any);
    jest.spyOn(service as any, "now").mockResolvedValue(now);
    const initialize = jest
        .spyOn(service, "initialize")
        .mockResolvedValue(undefined as any);

    await service.bootstrapExisting();

    expect(initialize.mock.calls[0][2]).toEqual(
        playerBootstrapAt(1, "a", now, PLAYER_REFRESH_INTERVAL_MS),
    );
});
