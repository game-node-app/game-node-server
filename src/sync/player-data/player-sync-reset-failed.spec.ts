import { PlayerSyncStateService } from "./player-sync-state.service";
import { PlayerConnectionSync } from "./entity/player-connection-sync.entity";
import { EConnectionAuthStatus } from "../../connection/connections.constants";

const now = new Date("2026-10-25T12:00:00Z");

function connectionState() {
    const state = new PlayerConnectionSync();
    state.connectionId = 1;
    state.sourceUserId = "account";
    state.nextEligibleAt = new Date(now.getTime() + 60 * 60_000);
    state.retryAt = new Date(now.getTime() + 60 * 60_000);
    state.stages = {
        playtime: {
            outcome: "unknown",
            lastSucceededAt: "2026-10-24T12:00:00.000Z",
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

function fixture(
    state: PlayerConnectionSync | null,
    authStatus: EConnectionAuthStatus = EConnectionAuthStatus.CONNECTED,
) {
    const save = jest.fn(async (entity: unknown) => entity);
    const repo = { findOne: jest.fn(async () => state), save };
    const manager = { getRepository: jest.fn(() => repo) };
    const source = {
        transaction: jest.fn((work: (manager: unknown) => unknown) =>
            work(manager),
        ),
    };
    const service = new PlayerSyncStateService(source as any);
    jest.spyOn(service as any, "connection").mockResolvedValue({ authStatus });
    jest.spyOn(service as any, "now").mockResolvedValue(now);
    return { service, save, repo };
}

test("resets a failed sync so the caller can enqueue it again", async () => {
    const state = connectionState();
    state.outcome = "failed";
    state.stages.discovery!.outcome = "unavailable";
    state.stages.playtime!.outcome = "empty";
    const { service, save, repo } = fixture(state);

    await expect(service.resetFailed(1, "account")).resolves.toBe(true);

    expect(repo.findOne).toHaveBeenCalledWith({
        where: { connectionId: 1 },
        lock: { mode: "pessimistic_write" },
    });
    expect(state.outcome).toBe("unknown");
    expect(state.retryAt).toBeNull();
    expect(state.nextEligibleAt).toEqual(now);
    expect(state.stages.discovery).toMatchObject({
        outcome: "unknown",
        nextEligibleAt: now.toISOString(),
    });
    // A healthy stage keeps its last success so its normal cadence stands.
    expect(state.stages.playtime).toMatchObject({
        outcome: "empty",
        lastSucceededAt: "2026-10-24T12:00:00.000Z",
        nextEligibleAt: now.toISOString(),
    });
    expect(save).toHaveBeenCalledWith(state);
});

test("leaves a healthy sync on its normal cooldown", async () => {
    const state = connectionState();
    state.outcome = "complete";
    state.stages.discovery!.outcome = "empty";
    const before = { ...state };
    const { service, save, repo } = fixture(state);

    await expect(service.resetFailed(1, "account")).resolves.toBe(false);

    expect(save).not.toHaveBeenCalled();
    expect(state.nextEligibleAt).toEqual(before.nextEligibleAt);
    expect(state.outcome).toBe("complete");
    expect(repo.findOne).toHaveBeenCalledTimes(1);
});

test("does not disturb a run that still holds the lease", async () => {
    const state = connectionState();
    state.outcome = "failed";
    state.leaseExpiresAt = new Date(now.getTime() + 30_000);
    const { service, save } = fixture(state);

    await expect(service.resetFailed(1, "account")).resolves.toBe(false);

    expect(save).not.toHaveBeenCalled();
    expect(state.outcome).toBe("failed");
});

test("refuses to retry a connection that needs reauthorization", async () => {
    const state = connectionState();
    state.outcome = "reauth_required";
    const { service, save } = fixture(
        state,
        EConnectionAuthStatus.REAUTH_REQUIRED,
    );

    await expect(service.resetFailed(1, "account")).resolves.toBe(false);

    expect(save).not.toHaveBeenCalled();
});

test("lets the caller initialize a connection without stored state", async () => {
    const { service, save } = fixture(null);

    await expect(service.resetFailed(1, "account")).resolves.toBe(true);

    expect(save).not.toHaveBeenCalled();
});

test("ignores state left by another account of the connection", async () => {
    const state = connectionState();
    state.sourceUserId = "previous";
    state.outcome = "failed";
    const { service, save } = fixture(state);

    await expect(service.resetFailed(1, "account")).resolves.toBe(true);

    expect(save).not.toHaveBeenCalled();
    expect(state.outcome).toBe("failed");
});
