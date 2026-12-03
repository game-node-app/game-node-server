import { HttpException, HttpStatus } from "@nestjs/common";
import { TimeToBeatService } from "./time-to-beat.service";
import { GameTimeToBeat } from "../../guild/entities/game-time-to-beat.entity";
import { IGDBTimeToBeatPlaytime } from "../../sync/igdb/igdb.types";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("TimeToBeatService", () => {
    const createFixture = (
        cachedRows: Partial<GameTimeToBeat>[] = [],
        existingGameIds: number[] = [],
        igdbRows: IGDBTimeToBeatPlaytime[] = [],
    ) => {
        const igdb = {
            getTimesToBeat: jest.fn().mockResolvedValue(igdbRows),
        };
        const ttbRepo = {
            find: jest.fn().mockResolvedValue(cachedRows),
            create: jest.fn((row) => row),
            upsert: jest.fn().mockResolvedValue({}),
        };
        const gameRepo = {
            find: jest
                .fn()
                .mockResolvedValue(existingGameIds.map((id) => ({ id }))),
        };
        const service = new TimeToBeatService(
            igdb as any,
            ttbRepo as any,
            gameRepo as any,
        );
        return { service, igdb, ttbRepo, gameRepo };
    };

    it("serves fresh positive cache hits directly from game_time_to_beat without calling IGDB", async () => {
        const now = new Date();
        const { service, igdb } = createFixture([
            {
                gameId: 100,
                igdbId: 999,
                hastilySeconds: 3600,
                normallySeconds: 7200,
                completelySeconds: 14400,
                submitCount: 15,
                igdbCreatedAt: new Date("2025-01-01T00:00:00Z"),
                igdbUpdatedAt: new Date("2025-06-01T00:00:00Z"),
                fetchedAt: now,
            },
        ]);

        const dto = await service.findOneForGameId(100);

        expect(dto).toEqual({
            id: 999,
            gameId: 100,
            main: 3600,
            mainPlusSides: 7200,
            completionist: 14400,
            submitCount: 15,
            createdAt: new Date("2025-01-01T00:00:00Z"),
            updatedAt: new Date("2025-06-01T00:00:00Z"),
        });
        expect(igdb.getTimesToBeat).not.toHaveBeenCalled();
    });

    it("serves fresh negative cache hits as 404 without calling IGDB", async () => {
        const { service, igdb } = createFixture([
            {
                gameId: 200,
                igdbId: null,
                hastilySeconds: null,
                normallySeconds: null,
                completelySeconds: null,
                submitCount: 0,
                fetchedAt: new Date(),
            },
        ]);

        await expect(service.findOneForGameId(200)).rejects.toMatchObject({
            status: HttpStatus.NOT_FOUND,
        });
        expect(igdb.getTimesToBeat).not.toHaveBeenCalled();
    });

    it("serves positive cache hits inside the 30-day TTL without calling IGDB", async () => {
        const { service, igdb } = createFixture([
            {
                gameId: 150,
                igdbId: 998,
                hastilySeconds: 3600,
                normallySeconds: 7200,
                completelySeconds: 14400,
                submitCount: 15,
                fetchedAt: new Date(Date.now() - 29 * DAY_MS),
            },
        ]);

        const dto = await service.findOneForGameId(150);

        expect(dto).toMatchObject({ id: 998, gameId: 150, main: 3600 });
        expect(igdb.getTimesToBeat).not.toHaveBeenCalled();
    });

    it("refetches a negative cache hit older than one day", async () => {
        const igdbRow: IGDBTimeToBeatPlaytime = {
            id: 502,
            game_id: 400,
            hastily: 1800,
            normally: 3600,
            completely: 7200,
            count: 4,
            created_at: 1700000000,
            updated_at: 1700000100,
            checksum: "abc",
        };
        const { service, igdb, ttbRepo } = createFixture(
            [
                {
                    gameId: 400,
                    igdbId: null,
                    hastilySeconds: null,
                    normallySeconds: null,
                    completelySeconds: null,
                    submitCount: 0,
                    fetchedAt: new Date(Date.now() - 2 * DAY_MS),
                },
            ],
            [400],
            [igdbRow],
        );

        const result = await service.findAllForGameIds([400]);

        expect(igdb.getTimesToBeat).toHaveBeenCalledWith([400]);
        expect(result[0]).toMatchObject({ id: 502, gameId: 400, main: 1800 });
        expect(ttbRepo.upsert).toHaveBeenCalledTimes(1);
    });

    it("fetches misses and pre-migration positive rows from IGDB and persists only existing games", async () => {
        const igdbRow: IGDBTimeToBeatPlaytime = {
            id: 501,
            game_id: 10,
            hastily: 1800,
            normally: 3600,
            completely: 7200,
            count: 4,
            created_at: 1700000000,
            updated_at: 1700000100,
            checksum: "abc",
        };
        const { service, igdb, ttbRepo } = createFixture(
            [
                // Pre-migration positive row without igdbId forces one backfill fetch.
                {
                    gameId: 10,
                    igdbId: null,
                    hastilySeconds: 1800,
                    normallySeconds: 3600,
                    completelySeconds: 7200,
                    submitCount: 4,
                    fetchedAt: new Date(),
                },
            ],
            [10, 20],
            [igdbRow],
        );

        const result = await service.findAllForGameIds([10, 20, 999999]);

        expect(igdb.getTimesToBeat).toHaveBeenCalledWith([10, 20, 999999]);
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({ id: 501, gameId: 10, main: 1800 });
        expect(ttbRepo.upsert).toHaveBeenCalledTimes(1);
        const upserted = ttbRepo.upsert.mock.calls[0][0];
        expect(upserted.map((r: any) => r.gameId)).toEqual([10, 20]);
        expect(upserted[0]).toMatchObject({ gameId: 10, igdbId: 501 });
        expect(upserted[1]).toMatchObject({
            gameId: 20,
            igdbId: null,
            hastilySeconds: null,
            normallySeconds: null,
            completelySeconds: null,
        });
    });

    it("throws 404 when findOneForGameId gets no IGDB match and caches the negative entry", async () => {
        const { service, ttbRepo } = createFixture([], [300], []);

        await expect(service.findOneForGameId(300)).rejects.toBeInstanceOf(
            HttpException,
        );
        expect(ttbRepo.upsert).toHaveBeenCalledWith(
            [
                expect.objectContaining({
                    gameId: 300,
                    igdbId: null,
                    normallySeconds: null,
                }),
            ],
            ["gameId"],
        );
    });
});
