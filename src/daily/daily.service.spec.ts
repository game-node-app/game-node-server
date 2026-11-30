import sharp from "sharp";
import { DailyService } from "./daily.service";
import { DailyMode, DailyStatus, dailyToday } from "./daily.constants";
import { signDailyImageToken } from "./daily-image-token";

function fixture(status: DailyStatus) {
    const puzzle = {
        id: 1,
        number: 1,
        date: dailyToday(),
        kind: "daily",
        mode: DailyMode.COVER,
        gameId: 10,
        meta: {},
    };
    const manager = {
        query: jest.fn().mockResolvedValue([]),
        getRepository: jest.fn(() => ({
            findOneBy: jest.fn().mockResolvedValue(null),
            upsert: jest.fn(),
        })),
    };
    const dataSource = {
        transaction: jest.fn(async (action: (manager: unknown) => unknown) =>
            action(manager),
        ),
    };
    const ranking = {
        recompute: jest.fn(),
        summaryAfterPlay: jest.fn(),
        weeklyEntry: jest.fn(),
    };
    const guildQueue = { enqueueEvaluation: jest.fn() };
    const service = new DailyService(
        { findOneBy: jest.fn().mockResolvedValue(puzzle) } as any,
        { findOneBy: jest.fn().mockResolvedValue(null) } as any,
        dataSource as any,
        {} as any,
        { getOrThrow: () => "secret" } as any,
        ranking as any,
        guildQueue as any,
    );
    jest.spyOn(service as any, "evaluate").mockResolvedValue({
        status,
        attempts: 1,
    });
    jest.spyOn(service as any, "rankingSummary").mockResolvedValue(undefined);
    jest.spyOn(service as any, "toPlayResponse").mockResolvedValue({
        ok: true,
    });
    return { service, guildQueue, dataSource };
}

const play = (service: DailyService) =>
    service.play("user", 1, { guesses: [10] } as any);

describe("DailyService guild contract evaluation hook", () => {
    it("schedules evaluation after a winning Daily finish commits", async () => {
        const { service, guildQueue, dataSource } = fixture(DailyStatus.WON);

        await play(service);

        expect(guildQueue.enqueueEvaluation).toHaveBeenCalledWith(
            "user",
            "daily",
        );
        expect(dataSource.transaction.mock.invocationCallOrder[0]).toBeLessThan(
            guildQueue.enqueueEvaluation.mock.invocationCallOrder[0],
        );
    });

    it("does not schedule evaluation for a lost Daily finish", async () => {
        const { service, guildQueue } = fixture(DailyStatus.LOST);

        await play(service);

        expect(guildQueue.enqueueEvaluation).not.toHaveBeenCalled();
    });

    it("does not schedule evaluation when the Daily transaction rolls back", async () => {
        const { service, guildQueue, dataSource } = fixture(DailyStatus.WON);
        const failure = new Error("deadlock");
        dataSource.transaction.mockRejectedValue(failure);

        await expect(play(service)).rejects.toBe(failure);
        expect(guildQueue.enqueueEvaluation).not.toHaveBeenCalled();
    });

    it("does not wait for the evaluation queue before answering", async () => {
        const { service, guildQueue } = fixture(DailyStatus.WON);
        guildQueue.enqueueEvaluation.mockReturnValue(new Promise(() => {}));

        await expect(play(service)).resolves.toEqual({ ok: true });
        expect(guildQueue.enqueueEvaluation).toHaveBeenCalledTimes(1);
    });
});

describe("DailyService.getImage caching and stampede protection", () => {
    const originalFetch = global.fetch;

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it("coalesces concurrent misses and reuses the IGDB source buffer across levels", async () => {
        const png = await sharp({
            create: {
                width: 264,
                height: 352,
                channels: 3,
                background: { r: 60, g: 120, b: 190 },
            },
        })
            .png()
            .toBuffer();

        const fetchMock = jest.fn(async () => ({
            ok: true,
            status: 200,
            arrayBuffer: async () =>
                png.buffer.slice(
                    png.byteOffset,
                    png.byteOffset + png.byteLength,
                ),
        }));
        global.fetch = fetchMock as any;

        const store = new Map<string, string>();
        const cache = {
            get: jest.fn(async (k: string) => store.get(k)),
            set: jest.fn(async (k: string, v: string) => {
                store.set(k, v);
            }),
        };
        const puzzle = {
            id: 42,
            mode: DailyMode.COVER,
            gameId: 99,
            meta: {},
        };
        const dataSource = {
            getRepository: jest.fn(() => ({
                findOneBy: jest.fn().mockResolvedValue({
                    url: "//images.igdb.com/igdb/image/upload/t_thumb/co1234.jpg",
                }),
            })),
        };
        const service = new DailyService(
            { findOneBy: jest.fn().mockResolvedValue(puzzle) } as any,
            {} as any,
            dataSource as any,
            cache as any,
            { getOrThrow: () => "secret" } as any,
            {} as any,
        );

        const token0 = signDailyImageToken(
            { p: 42, k: "cover", l: 0 },
            "secret",
        );
        const token1 = signDailyImageToken(
            { p: 42, k: "cover", l: 1 },
            "secret",
        );

        // 10 simultaneous requests for L0 should coalesce to 1 IGDB fetch
        const results = await Promise.all(
            Array.from({ length: 10 }, () => service.getImage(token0)),
        );
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(results.every((buf) => buf.equals(results[0]))).toBe(true);

        // Next level L1 should reuse the cached IGDB source buffer (0 extra fetches)
        const level1 = await service.getImage(token1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(level1.length).toBeGreaterThan(0);
    });
});
