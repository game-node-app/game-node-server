import { setCacheManager } from "../../../utils/cacheable";
import { ProviderSyncError } from "../../provider-sync.error";
import { RetroAchievementsService } from "./retroachievements.service";

const GAMES = [{ id: 7, title: "Sonic", hashes: ["a".repeat(32)] }];
const DAY = 24 * 60 * 60 * 1000;

const setup = () => {
    const stored = new Map<string, unknown>();
    const cache = {
        get: jest.fn(async (key: string) => stored.get(key)),
        set: jest.fn(async (key: string, value: unknown) => {
            stored.set(key, JSON.parse(JSON.stringify(value)));
        }),
    };
    setCacheManager(cache as any);
    const sync = { getHashedGames: jest.fn(), getGameProgress: jest.fn() };
    const connections = {
        findOneByUserIdAndType: jest.fn().mockResolvedValue({
            sourceUserId: "01ULID",
            sourceUsername: "Player",
        }),
    };
    const service = new RetroAchievementsService(
        sync as any,
        connections as any,
        cache as any,
    );
    return { service, sync, connections };
};

afterEach(() => jest.restoreAllMocks());

describe("RetroAchievementsService.getConsoleHashes", () => {
    it("asks RetroAchievements once a day, also for requests at the same time", async () => {
        const { service, sync } = setup();
        sync.getHashedGames.mockResolvedValue(GAMES);
        const answers = await Promise.all([
            service.getConsoleHashes(1),
            service.getConsoleHashes(1),
        ]);
        expect(answers).toEqual([{ games: GAMES }, { games: GAMES }]);
        await service.getConsoleHashes(1);
        expect(sync.getHashedGames).toHaveBeenCalledTimes(1);

        const now = Date.now();
        jest.spyOn(Date, "now").mockReturnValue(now + DAY + 1);
        await service.getConsoleHashes(1);
        expect(sync.getHashedGames).toHaveBeenCalledTimes(2);
    });

    it("gives the older table while RetroAchievements does not answer, without asking each time", async () => {
        const { service, sync } = setup();
        sync.getHashedGames.mockResolvedValueOnce(GAMES);
        await service.getConsoleHashes(1);
        const now = Date.now();
        jest.spyOn(Date, "now").mockReturnValue(now + DAY + 1);
        sync.getHashedGames.mockRejectedValue(
            new ProviderSyncError("failed", "down"),
        );
        expect(await service.getConsoleHashes(1)).toEqual({ games: GAMES });
        expect(await service.getConsoleHashes(1)).toEqual({ games: GAMES });
        expect(sync.getHashedGames).toHaveBeenCalledTimes(2);
    });

    it("refuses unknown consoles and reports a failure without a table", async () => {
        const { service, sync } = setup();
        await expect(service.getConsoleHashes(99999)).rejects.toMatchObject({
            status: 404,
        });
        expect(sync.getHashedGames).not.toHaveBeenCalled();
        sync.getHashedGames.mockRejectedValue(
            new ProviderSyncError("failed", "down"),
        );
        await expect(service.getConsoleHashes(1)).rejects.toMatchObject({
            status: 503,
        });
    });
});

describe("RetroAchievementsService.getProgress", () => {
    const progress = {
        numDistinctPlayers: 200,
        achievements: [
            {
                id: "1",
                title: "First",
                description: null,
                points: 5,
                badgeUrl: "https://media.retroachievements.org/Badge/1.png",
                numAwarded: 50,
                obtainedAt: new Date("2026-12-01T10:00:00Z"),
            },
        ],
    };

    it("names the account and shares the answer of the last minute", async () => {
        const { service, sync } = setup();
        sync.getGameProgress.mockResolvedValue(progress);
        const answer = await service.getProgress("user", 7);
        expect(answer).toEqual({
            account: { id: "01ULID", name: "Player" },
            achievements: [
                {
                    id: "1",
                    name: "First",
                    description: null,
                    points: 5,
                    iconUrl: "https://media.retroachievements.org/Badge/1.png",
                    globalPercentage: 25,
                    unlockedAt: "2026-12-01T10:00:00.000Z",
                },
            ],
        });
        expect(await service.getProgress("user", 7)).toEqual(answer);
        expect(sync.getGameProgress).toHaveBeenCalledTimes(1);
        expect(sync.getGameProgress).toHaveBeenCalledWith("01ULID", 7);
    });

    it("answers an empty list for a game without achievements", async () => {
        const { service, sync } = setup();
        sync.getGameProgress.mockResolvedValue({
            numDistinctPlayers: 0,
            achievements: [],
        });
        expect((await service.getProgress("user", 7)).achievements).toEqual([]);
    });

    it("says that no account is connected without a request", async () => {
        const { service, sync, connections } = setup();
        connections.findOneByUserIdAndType.mockResolvedValue(null);
        await expect(service.getProgress("user", 7)).rejects.toMatchObject({
            status: 409,
            response: { code: "not_connected" },
        });
        expect(sync.getGameProgress).not.toHaveBeenCalled();
    });

    it.each([
        [new ProviderSyncError("unsupported", "none"), 404],
        [new ProviderSyncError("failed", "none", undefined, 404), 404],
        [new ProviderSyncError("throttled", "wait", undefined, 429, 7000), 429],
        [new ProviderSyncError("unavailable", "key"), 503],
    ])("translates %s", async (error, status) => {
        const { service, sync } = setup();
        sync.getGameProgress.mockRejectedValue(error);
        await expect(service.getProgress("user", 7)).rejects.toMatchObject({
            status,
            ...(status === 429 ? { retryAfterSeconds: 7 } : {}),
        });
    });

    it("asks to come back when the queue is too long, and keeps the late answer", async () => {
        const { service, sync } = setup();
        (service as any).progressWaitMs = 5;
        let answer!: (value: unknown) => void;
        sync.getGameProgress.mockReturnValue(
            new Promise((resolve) => (answer = resolve)),
        );
        await expect(service.getProgress("user", 7)).rejects.toMatchObject({
            status: 429,
        });
        answer(progress);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(
            (await service.getProgress("user", 7)).achievements,
        ).toHaveLength(1);
        expect(sync.getGameProgress).toHaveBeenCalledTimes(1);
    });
});
