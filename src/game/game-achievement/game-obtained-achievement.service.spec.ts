import { GameObtainedAchievementService } from "./game-obtained-achievement.service";
import { GameAchievementService } from "./game-achievement.service";
import { RetroAchievementsSyncService } from "../../sync/retroachievements/retroachievements-sync.service";
import { EGameExternalGameCategory } from "../game-repository/game-repository.constants";
import { EConnectionType } from "../../connection/connections.constants";
import { ProviderSyncError } from "../../sync/provider-sync.error";
import { ConnectionProviderRegistry } from "../../connection/connection-provider.registry";
import { runPlayerSyncAttempt } from "../../sync/player-sync-attempt";

describe("RetroAchievements obtained achievements", () => {
    const externalGame = {
        id: 5,
        gameId: 10,
        uid: "1441",
        category: EGameExternalGameCategory.RetroAchievements,
    };
    const build = (
        retro: { getGameProgress: jest.Mock },
        connection: unknown = { sourceUserId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" },
    ) => {
        const connections = {
            findOneByUserIdAndType: jest.fn().mockResolvedValue(connection),
        };
        const service = new GameObtainedAchievementService(
            {} as any,
            {
                findOneByIdOrFail: jest.fn().mockResolvedValue(externalGame),
            } as any,
            {} as any,
            {} as any,
            {} as any,
            connections as any,
            {} as any,
            new ConnectionProviderRegistry(),
            {} as any,
            undefined,
            retro as any,
        );
        return { service, connections };
    };

    it("maps unlocks with softcore dates and untouched achievements as not obtained", async () => {
        const date = new Date("2026-12-01T10:20:30Z");
        const getGameProgress = jest.fn().mockResolvedValue({
            gameId: 1441,
            title: "Sonic",
            consoleId: 1,
            numDistinctPlayers: 100,
            playtimeSeconds: 3600,
            achievements: [
                {
                    id: "1",
                    title: "Softcore",
                    description: null,
                    points: 10,
                    badgeUrl: "https://media.retroachievements.org/Badge/1.png",
                    numAwarded: 25,
                    obtainedAt: date,
                },
                {
                    id: "2",
                    title: "Not obtained",
                    description: null,
                    points: 5,
                    badgeUrl: "https://media.retroachievements.org/Badge/2.png",
                    numAwarded: 3,
                    obtainedAt: null,
                },
            ],
        });
        const { service, connections } = build({ getGameProgress });

        const result = await service.fetchObtainedByExternalGameId("user", 5);

        expect(connections.findOneByUserIdAndType).toHaveBeenCalledWith(
            "user",
            EConnectionType.RETROACHIEVEMENTS,
        );
        expect(getGameProgress).toHaveBeenCalledWith(
            "01ARZ3NDEKTSV4RRFFQ69G5FAV",
            "1441",
        );
        expect(result).toEqual([
            {
                externalId: "1",
                externalGameId: 5,
                gameId: 10,
                source: EGameExternalGameCategory.RetroAchievements,
                isObtained: true,
                obtainedAt: date,
            },
            {
                externalId: "2",
                externalGameId: 5,
                gameId: 10,
                source: EGameExternalGameCategory.RetroAchievements,
                isObtained: false,
                obtainedAt: null,
            },
        ]);
    });

    it("reports a missing RetroAchievements connection as unavailable", async () => {
        const getGameProgress = jest.fn();
        const { service } = build({ getGameProgress }, null);

        await expect(
            service.fetchObtainedByExternalGameId("user", 5),
        ).rejects.toBeInstanceOf(ProviderSyncError);
        await expect(
            service.fetchObtainedByExternalGameId("user", 5),
        ).rejects.toMatchObject({ outcome: "unavailable" });
        expect(getGameProgress).not.toHaveBeenCalled();
    });

    it("shares one game progress call between catalogue and unlocks in a sync attempt", async () => {
        const rawProgress = {
            ID: 1441,
            Title: "Sonic",
            ConsoleID: 1,
            NumDistinctPlayers: "100",
            UserTotalPlaytime: "3600",
            Achievements: {
                1: {
                    ID: 1,
                    Title: "Ring collector",
                    Description: "Collect 100 rings",
                    Points: 10,
                    BadgeName: "1",
                    NumAwarded: 25,
                    DateEarned: "2026-12-01 10:20:30",
                },
            },
        };
        const retro = new RetroAchievementsSyncService({
            get: (name: string) =>
                name === "RETROACHIEVEMENTS_API_KEY" ? "key" : undefined,
        } as any);
        const request = jest.fn().mockResolvedValue(rawProgress);
        (retro as any).request = request;

        const connections = {
            findOneByUserIdAndType: jest
                .fn()
                .mockResolvedValue({ sourceUserId: "ULID" }),
        };
        const obtained = new GameObtainedAchievementService(
            {} as any,
            {
                findOneByIdOrFail: jest.fn().mockResolvedValue(externalGame),
            } as any,
            {} as any,
            {} as any,
            {} as any,
            connections as any,
            {} as any,
            new ConnectionProviderRegistry(),
            {} as any,
            undefined,
            retro,
        );
        const catalogue = new GameAchievementService(
            {
                findOneByIdOrFail: jest.fn().mockResolvedValue(externalGame),
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {
                getGamePlatformsMap: jest.fn().mockResolvedValue(new Map()),
            } as any,
            {} as any,
            connections as any,
            {
                findOneBy: jest.fn().mockResolvedValue(null),
                upsert: jest.fn(),
            } as any,
            retro,
        );

        const [catalogueResult, unlocks] = await runPlayerSyncAttempt(() =>
            Promise.all([
                catalogue.findAllByExternalGameIdForSync(5, "user"),
                obtained.fetchObtainedByExternalGameId("user", 5),
            ]),
        );

        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][0]).toBe(
            "API_GetGameInfoAndUserProgress.php",
        );
        expect(request.mock.calls[0][1]).toEqual({ u: "ULID", g: "1441" });
        expect(catalogueResult[0]).toMatchObject({
            externalId: "1",
            name: "Ring collector",
            platformIds: [29],
            retroAchievementsDetails: { points: 10, globalPercentage: 25 },
        });
        expect(unlocks).toEqual([
            expect.objectContaining({
                externalId: "1",
                isObtained: true,
                obtainedAt: new Date("2026-12-01T10:20:30Z"),
            }),
        ]);
    });
});
