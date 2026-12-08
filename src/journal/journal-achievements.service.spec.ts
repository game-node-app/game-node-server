import { gunzipSync } from "node:zlib";
import { EGameExternalGameCategory } from "../game/game-repository/game-repository.constants";
import { setCacheManager } from "../utils/cacheable";
import { JournalAchievementsService } from "./journal-achievements.service";

jest.mock("../utils/redis-semaphore", () => ({
    limiterRedis: () => ({}),
    waitForSlot: jest.fn(async () => "slot-1"),
    releaseSlot: jest.fn(async () => undefined),
}));

describe("JournalAchievementsService", () => {
    let cacheStore: Map<string, unknown>;

    beforeEach(() => {
        cacheStore = new Map();
        setCacheManager({
            get: async (key: string) => cacheStore.get(key),
            set: async (key: string, value: unknown) => {
                cacheStore.set(key, value);
            },
        } as never);
    });

    it("batches catalog reads, filters unobtained definitions, and caches gzipped JSON", async () => {
        const obtained = Array.from({ length: 120 }, (_, i) => ({
            externalGameId: i + 1,
            externalId: `ach_${i + 1}`,
            obtainedAt: new Date(i < 60 ? 2025 : 2024, i % 2, 15),
            isObtained: true,
            source: EGameExternalGameCategory.Steam,
            gameId: (i + 1) * 10,
        }));
        const findAllObtainedByUserId = jest
            .fn()
            .mockResolvedValue([obtained, obtained.length]);
        const findAllByExternalGameIds = jest.fn(
            async (ids: number[]) =>
                new Map(
                    ids.map((id) => [
                        id,
                        [
                            {
                                externalGameId: id,
                                gameId: id * 10,
                                source: EGameExternalGameCategory.Steam,
                                externalId: `ach_${id}`,
                                name: `Earned ${id}`,
                                description: null,
                                iconUrl: "icon",
                                platformIds: [6],
                            },
                            {
                                externalGameId: id,
                                gameId: id * 10,
                                source: EGameExternalGameCategory.Steam,
                                externalId: `unearned_${id}`,
                                name: `Unearned ${id}`,
                                description: null,
                                iconUrl: "icon",
                                platformIds: [6],
                            },
                        ],
                    ]),
                ),
        );

        const service = new JournalAchievementsService(
            { findAllByExternalGameIds } as never,
            { findAllObtainedByUserId } as never,
        );

        const gz = await service.buildObtainedAchievementsJournalGzip("user-1");
        const parsed = JSON.parse(gunzipSync(gz).toString("utf8"));

        expect(
            findAllByExternalGameIds.mock.calls.map(([ids]) => ids.length),
        ).toEqual([50, 50, 20]);
        expect(parsed.years).toHaveLength(2);
        expect(parsed.years[0].totalObtained).toBe(60);
        expect(parsed.years[1].totalObtained).toBe(60);
        expect(parsed.years[0].months[0].games[0].isComplete).toBe(false);
        expect(parsed.years[0].months[0].games[0].achievements).toHaveLength(1);
        expect(
            parsed.years[0].months[0].games[0].achievements[0].externalId,
        ).toBe("ach_1");

        // Cache stores a compressed base64 string, and a second call serves from cache without querying.
        expect(cacheStore.size).toBe(1);
        const [cachedValue] = cacheStore.values();
        expect(typeof cachedValue).toBe("string");

        const cachedJournal =
            await service.buildObtainedAchievementsJournal("user-1");
        expect(cachedJournal).toEqual(parsed);
        expect(findAllObtainedByUserId).toHaveBeenCalledTimes(1);
        expect(findAllByExternalGameIds).toHaveBeenCalledTimes(3);
    });

    it("computes completion and platinum once per game across multiple months", async () => {
        const obtained = [
            {
                externalGameId: 10,
                externalId: "plat",
                obtainedAt: new Date(2025, 1, 10),
                isObtained: true,
                source: EGameExternalGameCategory.PlaystationStoreUs,
                gameId: 100,
            },
            {
                externalGameId: 10,
                externalId: "bronze",
                obtainedAt: new Date(2025, 0, 10),
                isObtained: true,
                source: EGameExternalGameCategory.PlaystationStoreUs,
                gameId: 100,
            },
        ];
        const service = new JournalAchievementsService(
            {
                findAllByExternalGameIds: jest.fn(
                    async () =>
                        new Map([
                            [
                                10,
                                [
                                    {
                                        externalGameId: 10,
                                        gameId: 100,
                                        source: EGameExternalGameCategory.PlaystationStoreUs,
                                        externalId: "plat",
                                        name: "Platinum",
                                        description: null,
                                        iconUrl: "icon",
                                        platformIds: [167],
                                        psnDetails: {
                                            trophyType: "platinum",
                                            trophyIcon: "icon",
                                            trophyGroupId: "default",
                                        },
                                    },
                                    {
                                        externalGameId: 10,
                                        gameId: 100,
                                        source: EGameExternalGameCategory.PlaystationStoreUs,
                                        externalId: "bronze",
                                        name: "Bronze",
                                        description: null,
                                        iconUrl: "icon",
                                        platformIds: [167],
                                        psnDetails: {
                                            trophyType: "bronze",
                                            trophyIcon: "icon",
                                            trophyGroupId: "default",
                                        },
                                    },
                                ],
                            ],
                        ]),
                ),
            } as never,
            {
                findAllObtainedByUserId: jest.fn(async () => [obtained, 2]),
            } as never,
        );

        const result =
            await service.buildObtainedAchievementsJournal("psn-user");
        expect(result.years).toHaveLength(1);
        expect(result.years[0].months).toHaveLength(2);
        for (const month of result.years[0].months) {
            expect(month.games[0].isComplete).toBe(true);
            expect(month.games[0].isPlatinum).toBe(true);
        }
    });
});
