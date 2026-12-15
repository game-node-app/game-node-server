import { HttpStatus } from "@nestjs/common";
import type { Response } from "express";
import type { Repository } from "typeorm";
import type { IgdbPlaytimeSyncService } from "../../sync/igdb/playtime/igdb-playtime-sync.service";
import { GameTimeToBeat } from "../entity/game-time-to-beat.entity";
import { TimeToBeatController } from "./time-to-beat.controller";
import { TimeToBeatService } from "./time-to-beat.service";

describe("TimeToBeatService", () => {
    const services: TimeToBeatService[] = [];

    afterEach(() => {
        while (services.length > 0) services.pop()!.onModuleDestroy();
    });

    const createFixture = (rows: GameTimeToBeat[] = []) => {
        const find = jest.fn(
            async (options?: { where?: { gameId?: { value?: number[] } } }) => {
                const ids = options?.where?.gameId?.value ?? [];
                return rows.filter((row) => ids.includes(Number(row.gameId)));
            },
        );
        const getTimesToBeat = jest.fn();
        const service = new TimeToBeatService(
            { find } as unknown as Repository<GameTimeToBeat>,
            { getTimesToBeat } as unknown as IgdbPlaytimeSyncService,
        );
        services.push(service);
        return { service, find, getTimesToBeat };
    };

    it("maps positive cache rows to DTOs and omits negative or missing games without calling IGDB", async () => {
        const { service, find, getTimesToBeat } = createFixture([
            {
                gameId: 100,
                igdbId: 999,
                hastilySeconds: 3600,
                normallySeconds: 7200,
                completelySeconds: 14400,
                submitCount: 15,
                igdbCreatedAt: new Date("2025-01-01T00:00:00Z"),
                igdbUpdatedAt: new Date("2025-06-01T00:00:00Z"),
                fetchedAt: new Date("2026-01-01T00:00:00Z"),
            } as GameTimeToBeat,
            {
                gameId: 200,
                igdbId: null,
                hastilySeconds: null,
                normallySeconds: null,
                completelySeconds: null,
                submitCount: 0,
                igdbCreatedAt: null,
                igdbUpdatedAt: null,
                fetchedAt: new Date("2026-01-01T00:00:00Z"),
            } as GameTimeToBeat,
        ]);

        const result = await service.findAllForGameIds([200, 999, 100, 100]);

        expect(result).toEqual([
            {
                id: 999,
                gameId: 100,
                main: 3600,
                mainPlusSides: 7200,
                completionist: 14400,
                submitCount: 15,
                createdAt: new Date("2025-01-01T00:00:00Z"),
                updatedAt: new Date("2025-06-01T00:00:00Z"),
            },
        ]);
        expect(find).toHaveBeenCalledTimes(1);
        expect(getTimesToBeat).not.toHaveBeenCalled();
    });

    it("throws 404 when the cache has no positive row", async () => {
        const { service } = createFixture([
            {
                gameId: 300,
                igdbId: null,
                hastilySeconds: null,
                normallySeconds: null,
                completelySeconds: null,
                submitCount: 0,
                igdbCreatedAt: null,
                igdbUpdatedAt: null,
                fetchedAt: new Date("2026-01-01T00:00:00Z"),
            } as GameTimeToBeat,
        ]);

        await expect(service.findOneForGameId(300)).rejects.toMatchObject({
            status: HttpStatus.NOT_FOUND,
        });
    });

    it("falls back to fetchedAt when IGDB timestamps are missing", async () => {
        const fetchedAt = new Date("2026-02-01T00:00:00Z");
        const { service } = createFixture([
            {
                gameId: 400,
                igdbId: 501,
                hastilySeconds: 1800,
                normallySeconds: 3600,
                completelySeconds: 7200,
                submitCount: 4,
                igdbCreatedAt: null,
                igdbUpdatedAt: null,
                fetchedAt,
            } as GameTimeToBeat,
        ]);

        const dto = await service.findOneForGameId(400);

        expect(dto.createdAt).toBe(fetchedAt);
        expect(dto.updatedAt).toBe(fetchedAt);
    });

    it("returns an empty list for empty or invalid ids without touching the repository", async () => {
        const { service, find } = createFixture();

        await expect(service.findAllForGameIds([])).resolves.toEqual([]);
        await expect(
            service.findAllForGameIds([0, -1, Number.NaN]),
        ).resolves.toEqual([]);
        expect(find).not.toHaveBeenCalled();
    });

    it("sets public Cache-Control on 200 responses and omits it on 404", async () => {
        const { service } = createFixture([
            {
                gameId: 500,
                igdbId: 777,
                hastilySeconds: 3600,
                normallySeconds: 7200,
                completelySeconds: 14400,
                submitCount: 10,
                igdbCreatedAt: new Date("2025-01-01T00:00:00Z"),
                igdbUpdatedAt: new Date("2025-06-01T00:00:00Z"),
                fetchedAt: new Date("2026-01-01T00:00:00Z"),
            } as GameTimeToBeat,
        ]);
        const controller = new TimeToBeatController(service);
        const setHeader = jest.fn();
        const res = { setHeader } as unknown as Response;

        await controller.findOneForGameId(500, res);
        expect(setHeader).toHaveBeenCalledWith(
            "Cache-Control",
            "public, max-age=300, stale-while-revalidate=3600",
        );

        setHeader.mockClear();
        await expect(
            controller.findOneForGameId(999, res),
        ).rejects.toMatchObject({ status: HttpStatus.NOT_FOUND });
        expect(setHeader).not.toHaveBeenCalled();
    });
});
