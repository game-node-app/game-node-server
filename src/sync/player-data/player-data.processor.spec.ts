import { PlayerDataProcessor } from "./player-data.processor";
import { PLAYER_DATA_JOB } from "./player-data.constants";
import { playerOwner, playerStateFixture } from "./player-sync.fixture";
import { PlayerSyncOwnershipLost } from "./player-sync-state.service";
import { SteamSyncService } from "../steam/steam-sync.service";
import { EConnectionType } from "../../connection/connections.constants";
import { UserPlaytimeSource } from "../../playtime/playtime.constants";

function fixture() {
    const state = playerStateFixture();
    const playtime = {
        updateSteamPlaytimeInfo: jest
            .fn()
            .mockImplementation(async (_job?: any) => ({
                outcome: "complete",
            })),
        updatePsnPlaytimeInfo: jest
            .fn()
            .mockImplementation(async (_job?: any) => ({
                outcome: "complete",
            })),
        updateXboxPlaytimeInfo: jest
            .fn()
            .mockImplementation(async (_job?: any) => ({
                outcome: "complete",
            })),
    };
    Object.assign(playtime, {
        updatePlaytimeInfo: (_source: string, job: any) =>
            playtime.updateSteamPlaytimeInfo(job),
    });
    const importer = { run: jest.fn().mockResolvedValue("empty") };
    const processor = new PlayerDataProcessor(
        state as any,
        playtime as any,
        importer as any,
    );
    const job = {
        name: PLAYER_DATA_JOB,
        data: { userId: "user", source: "steam", owner: playerOwner("user") },
        opts: { attempts: 2 },
        attemptsMade: 0,
    } as any;
    return { state, playtime, importer, processor, job };
}

test("an obsolete owner skips before either stage or provider access", async () => {
    const { state, playtime, importer, processor, job } = fixture();
    state.runOwned.mockRejectedValue(new PlayerSyncOwnershipLost());
    await expect(processor.process(job)).resolves.toEqual({
        outcome: "stale-skip",
    });
    expect(playtime.updateSteamPlaytimeInfo).not.toHaveBeenCalled();
    expect(importer.run).not.toHaveBeenCalled();
});

test("a failed stage logs the underlying error without its request data", async () => {
    const { playtime, processor, job } = fixture();
    const log = jest.spyOn(processor.logger, "error").mockImplementation();
    playtime.updateSteamPlaytimeInfo.mockRejectedValue(
        Object.assign(new TypeError("fixture lookup failure"), {
            config: { headers: { Authorization: "fixture-secret" } },
        }),
    );
    await expect(processor.process(job)).rejects.toMatchObject({
        outcome: "failed",
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]).toEqual([
        expect.stringContaining(
            "Stage playtime failed for steam connection 1: TypeError: fixture lookup failure\n    at ",
        ),
    ]);
    expect(log.mock.calls[0][0]).not.toContain("fixture-secret");
});

test("stages reuse one complete library and a failed stage retries independently", async () => {
    const { state, playtime, importer, processor, job } = fixture();
    const owned = jest.fn().mockResolvedValue([{ game: { id: 1 } }]);
    const recent = jest.fn().mockResolvedValue([]);
    const steam: SteamSyncService = Object.assign(
        Object.create(SteamSyncService.prototype),
        { getAllGames: owned, getRecentlyPlayedGames: recent },
    );
    let failed = false;
    playtime.updateSteamPlaytimeInfo.mockImplementation(async () => {
        await steam.getLibraryGames("account");
        if (!failed) {
            failed = true;
            throw new Error("fixture persistence failure");
        }
        return { outcome: "complete" };
    });
    importer.run.mockImplementation(async () => {
        await steam.getLibraryGames("account");
        return "empty";
    });
    state.dueStages
        .mockResolvedValueOnce(["playtime", "discovery"])
        .mockResolvedValueOnce(["playtime"]);
    await expect(processor.process(job)).rejects.toMatchObject({
        outcome: "failed",
    });
    expect(owned).toHaveBeenCalledTimes(1);
    expect(recent).toHaveBeenCalledTimes(1);
    expect(state.completeStage).toHaveBeenCalledWith(
        job.data.owner,
        "discovery",
        "empty",
    );
    expect(state.failStage).toHaveBeenCalledTimes(1);
    job.attemptsMade = 1;
    await expect(processor.process(job)).resolves.toMatchObject({
        outcome: "complete",
    });
    expect(importer.run).toHaveBeenCalledTimes(1);
    expect(state.finish).toHaveBeenCalledTimes(1);
});

test("a discovery-only provider completes without calling playtime", async () => {
    const { state, playtime, importer, processor, job } = fixture();
    job.data.owner = playerOwner("user", EConnectionType.NINTENDO);
    job.data.source = EConnectionType.NINTENDO;
    state.dueStages.mockResolvedValue(["discovery"]);
    importer.run.mockResolvedValue("empty");
    await expect(processor.process(job)).resolves.toEqual({
        outcome: "complete",
        stages: ["discovery"],
    });
    expect(playtime.updateSteamPlaytimeInfo).not.toHaveBeenCalled();
    expect(state.completeStage).toHaveBeenCalledWith(
        job.data.owner,
        "discovery",
        "empty",
    );
    expect(state.finish).toHaveBeenCalledWith(job.data.owner);
});

test("accepts a job already queued with the old playtime-source payload", async () => {
    const { state, processor, job } = fixture();
    job.data.owner = playerOwner("user", EConnectionType.NINTENDO);
    job.data.source = UserPlaytimeSource.NSWITCH;
    state.dueStages.mockResolvedValue(["discovery"]);
    await expect(processor.process(job)).resolves.toMatchObject({
        outcome: "complete",
    });
});

test.each([
    ["a different provider source", { source: UserPlaytimeSource.PSN }],
    ["a different owner user", { userId: "someone-else" }],
])("rejects a payload with %s", async (_name, data) => {
    const { state, processor, job } = fixture();
    await expect(
        processor.process({ ...job, data: { ...job.data, ...data } }),
    ).rejects.toThrow("Invalid player refresh payload");
    expect(state.runOwned).not.toHaveBeenCalled();
});
