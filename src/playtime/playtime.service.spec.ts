const mockCommitCallbacks: Array<() => void> = [];
jest.mock("typeorm-transactional", () => ({
    Transactional:
        () =>
        (_target: object, _name: string, descriptor: PropertyDescriptor) =>
            descriptor,
    runOnTransactionCommit: (callback: () => void) =>
        mockCommitCallbacks.push(callback),
}));

import { PlaytimeService } from "./playtime.service";
import { PlaytimeFiterPeriod, UserPlaytimeSource } from "./playtime.constants";
import { runPlayerSyncAttempt } from "../sync/player-sync-attempt";

const now = new Date("2026-10-25T12:00:00.000Z");
const day = 24 * 60 * 60 * 1000;

function observation(source = UserPlaytimeSource.PSN, recent?: number): any {
    return {
        profileUserId: "user",
        gameId: 1,
        source,
        platformId: 7,
        totalPlaytimeSeconds: 3600.4,
        recentPlaytimeSeconds: recent,
        lastPlayedDate: new Date("2026-10-01T10:20:30.789Z"),
        firstPlayedDate: undefined,
        totalPlayCount: undefined,
    };
}

function makeService(existing?: any) {
    const repository = {
        findOne: jest.fn().mockResolvedValue(existing ?? null),
        save: jest.fn(async (playtime) => ({
            ...playtime,
            totalPlaytimeSeconds: Math.round(
                playtime.totalPlaytimeSeconds ?? 0,
            ),
            recentPlaytimeSeconds: playtime.recentPlaytimeSeconds ?? 0,
            totalPlayCount: Math.round(playtime.totalPlayCount ?? 0),
            lastPlayedDate:
                playtime.lastPlayedDate == null
                    ? null
                    : new Date(
                          Math.floor(playtime.lastPlayedDate.getTime() / 1000) *
                              1000,
                      ),
            firstPlayedDate: playtime.firstPlayedDate ?? null,
            updatedAt: now,
        })),
    };
    const history = {
        save: jest.fn(),
        getTotalPlaytimeForPeriod: jest
            .fn()
            .mockResolvedValue([
                { gameId: 1, totalPlaytimeInPeriodSeconds: 42 },
            ]),
    };
    const guildQueue = { enqueueEvaluation: jest.fn() };
    return {
        service: new PlaytimeService(
            repository as any,
            history as any,
            guildQueue as any,
        ),
        repository,
        history,
        guildQueue,
    };
}

describe("playtime provider checksums", () => {
    beforeEach(() => jest.useFakeTimers().setSystemTime(now));
    afterEach(() => jest.useRealTimers());

    it.each([0, 13, 14, 60])(
        "handles unchanged records aged %i days at the 14-day refresh boundary",
        async (ageInDays) => {
            const initial = makeService();
            const saved = await initial.service.save(observation());
            const existing = {
                ...saved,
                updatedAt: new Date(now.getTime() - ageInDays * day),
            };
            const current = makeService(existing);

            const result = await current.service.save(observation());

            if (ageInDays < 14) {
                expect(result).toBe(existing);
                expect(current.history.save).not.toHaveBeenCalled();
                expect(
                    current.history.getTotalPlaytimeForPeriod,
                ).toHaveBeenCalledTimes(1);
                expect(current.repository.save).not.toHaveBeenCalled();
            } else {
                expect(current.history.save).not.toHaveBeenCalled();
                expect(
                    current.history.getTotalPlaytimeForPeriod,
                ).toHaveBeenCalledTimes(1);
                expect(current.repository.save).toHaveBeenCalledTimes(1);
                expect(current.repository.save).toHaveBeenCalledWith(
                    expect.objectContaining({ recentPlaytimeSeconds: 42 }),
                );
            }
        },
    );

    it("treats values lost to database defaults and datetime precision as unchanged", async () => {
        const initial = makeService();
        const saved = await initial.service.save(observation());
        const existing = {
            ...saved,
            gameId: String(saved.gameId),
            platformId: String(saved.platformId),
            updatedAt: now,
        };
        const current = makeService(existing);
        const equivalent = {
            ...observation(),
            totalPlaytimeSeconds: 3600.3,
            lastPlayedDate: new Date("2026-10-01T10:20:30.000Z"),
            firstPlayedDate: null,
            totalPlayCount: 0,
        };

        await expect(current.service.save(equivalent)).resolves.toBe(existing);

        expect(current.history.save).not.toHaveBeenCalled();
        expect(current.repository.save).not.toHaveBeenCalled();
    });

    it("tracks Steam provider recent totals but excludes derived PSN recent totals", async () => {
        const initial = makeService();
        const saved = await initial.service.save(
            observation(UserPlaytimeSource.STEAM, 120),
        );
        const current = makeService({ ...saved, updatedAt: now });

        await current.service.save(observation(UserPlaytimeSource.STEAM, 180));

        expect(current.history.save).toHaveBeenCalledTimes(1);
        expect(
            current.history.getTotalPlaytimeForPeriod,
        ).not.toHaveBeenCalled();
    });

    it.each([UserPlaytimeSource.PSN, UserPlaytimeSource.XBOX])(
        "expires derived %s recent time even when the current row was just updated",
        async (source) => {
            const initial = makeService();
            const saved = await initial.service.save(observation(source));
            jest.setSystemTime(new Date(now.getTime() + 15 * day));
            const current = makeService({
                ...saved,
                updatedAt: new Date(now.getTime() + 14 * day),
            });
            current.history.getTotalPlaytimeForPeriod.mockResolvedValue([]);

            await current.service.save(observation(source));

            expect(current.history.save).not.toHaveBeenCalled();
            expect(current.repository.save).toHaveBeenCalledWith(
                expect.objectContaining({ recentPlaytimeSeconds: 0 }),
            );
            expect(
                current.history.getTotalPlaytimeForPeriod,
            ).toHaveBeenCalledWith(
                expect.objectContaining({
                    startDate: new Date(now.getTime() + day),
                    endDate: new Date(now.getTime() + 15 * day),
                }),
            );
        },
    );

    it("uses the attempt observation window independently of old played dates", async () => {
        const current = makeService();

        await runPlayerSyncAttempt(() => current.service.save(observation()));

        expect(current.history.save).toHaveBeenCalledWith(
            expect.objectContaining({
                lastPlayedDate: new Date("2026-10-01T10:20:30.789Z"),
            }),
            now,
        );
        expect(current.history.getTotalPlaytimeForPeriod).toHaveBeenCalledWith(
            expect.objectContaining({
                startDate: new Date("2026-10-11T12:00:00.000Z"),
                endDate: now,
            }),
        );
    });
});

test("import lookup chunks unique IDs and save uses the known rows without another read", async () => {
    const current = makeService();
    const findBy = jest.fn().mockResolvedValue([]);
    Object.assign(current.repository, { findBy });
    const ids = Array.from({ length: 1001 }, (_, index) => index + 1);
    const existing = await current.service.findForImport(
        "user",
        UserPlaytimeSource.STEAM,
        [...ids, 1],
    );
    expect(findBy).toHaveBeenCalledTimes(3);
    expect(
        findBy.mock.calls.map(([where]) => where.gameId.value.length),
    ).toEqual([500, 500, 1]);
    await current.service.saveImported(
        [observation(UserPlaytimeSource.STEAM, 120)],
        existing,
    );
    expect(current.repository.findOne).not.toHaveBeenCalled();
    expect(current.repository.save).toHaveBeenCalledTimes(1);
});

test("a multi-game import aggregates each derived window once after inserting all changed observations", async () => {
    const current = makeService();
    const playtimes = [1, 2, 3].map((gameId) => ({ ...observation(), gameId }));
    await current.service.saveImported(playtimes, new Map());
    expect(current.history.save).toHaveBeenCalledTimes(3);
    expect(current.history.getTotalPlaytimeForPeriod).toHaveBeenCalledTimes(1);
    expect(
        Math.max(...current.history.save.mock.invocationCallOrder),
    ).toBeLessThan(
        current.history.getTotalPlaytimeForPeriod.mock.invocationCallOrder[0],
    );
    expect(current.repository.save).toHaveBeenCalledTimes(3);
    expect(current.repository.findOne).not.toHaveBeenCalled();
});

test("identical manual retries preserve legacy counts and omitted provider dates", async () => {
    const existing = {
        ...observation(),
        totalPlaytimeSeconds: 3600,
        lastPlayedDate: new Date("2026-10-01T10:20:30.000Z"),
        totalPlayCount: 7,
        recentPlaytimeSeconds: 42,
        firstPlayedDate: new Date("2020-01-01T00:00:00Z"),
        updatedAt: new Date(),
    };
    const current = makeService(existing);
    const saved = await current.service.submit("user", {
        gameId: existing.gameId,
        source: existing.source,
        platformId: existing.platformId,
        totalPlaytimeSeconds: existing.totalPlaytimeSeconds,
        lastPlayedDate: undefined,
    });
    expect(saved).toBe(existing);
    expect(current.history.save).not.toHaveBeenCalled();
    expect(current.repository.save).not.toHaveBeenCalled();
});

describe("guild contract evaluation hook", () => {
    test("schedules evaluation after imported playtime commits", async () => {
        const current = makeService();
        mockCommitCallbacks.length = 0;

        await current.service.saveImported([observation()], new Map());

        expect(current.guildQueue.enqueueEvaluation).not.toHaveBeenCalled();
        for (const callback of mockCommitCallbacks.splice(0)) callback();
        expect(current.guildQueue.enqueueEvaluation).toHaveBeenCalledWith(
            "user",
            "playtime",
        );
    });

    test("schedules evaluation after a submitted playtime commits", async () => {
        const current = makeService();
        mockCommitCallbacks.length = 0;

        await current.service.submit("user", {
            gameId: 1,
            source: UserPlaytimeSource.PSN,
            platformId: 7,
            totalPlaytimeSeconds: 120,
            lastPlayedDate: undefined,
        });

        expect(current.guildQueue.enqueueEvaluation).not.toHaveBeenCalled();
        for (const callback of mockCommitCallbacks.splice(0)) callback();
        expect(current.guildQueue.enqueueEvaluation).toHaveBeenCalledWith(
            "user",
            "playtime",
        );
    });

    test("does not wait for the evaluation queue before committing", async () => {
        const current = makeService();
        mockCommitCallbacks.length = 0;
        current.guildQueue.enqueueEvaluation.mockReturnValue(
            new Promise(() => {}),
        );

        await expect(
            current.service.saveImported([observation()], new Map()),
        ).resolves.toHaveLength(1);

        for (const callback of mockCommitCallbacks.splice(0)) callback();
        expect(current.guildQueue.enqueueEvaluation).toHaveBeenCalledTimes(1);
    });
});

describe("accumulated session count", () => {
    function accumulatedFixture(
        playtimes: Array<{ totalPlayCount: number }>,
        observedSessions: number,
    ) {
        const history = {
            countSessionsForUserAndGame: jest
                .fn()
                .mockResolvedValue(observedSessions),
        };
        const service = new PlaytimeService({} as any, history as any);
        jest.spyOn(service, "findAllByUserIdAndGameId").mockResolvedValue(
            playtimes as any,
        );
        return { service, history };
    }

    it("uses observed history deltas when they exceed the stored play count", async () => {
        const { service, history } = accumulatedFixture(
            [{ totalPlayCount: 2 }],
            5,
        );

        await expect(
            service.findAccumulatedForUserIdAndGameId("user", 1),
        ).resolves.toMatchObject({ totalPlayCount: 2, sessionCount: 5 });
        expect(history.countSessionsForUserAndGame).toHaveBeenCalledWith(
            "user",
            1,
        );
    });

    it("keeps the stored play count when it is larger", async () => {
        const { service } = accumulatedFixture([{ totalPlayCount: 7 }], 3);

        await expect(
            service.findAccumulatedForUserIdAndGameId("user", 1),
        ).resolves.toMatchObject({ totalPlayCount: 7, sessionCount: 7 });
    });

    it("returns zero sessions without querying history when the game has no playtime", async () => {
        const { service, history } = accumulatedFixture([], 9);

        await expect(
            service.findAccumulatedForUserIdAndGameId("user", 1),
        ).resolves.toMatchObject({ sessionCount: 0 });
        expect(history.countSessionsForUserAndGame).not.toHaveBeenCalled();
    });
});

describe("playtime filter ordering", () => {
    it("passes only known columns and ASC/DESC to the query builder", async () => {
        const qb: any = new Proxy(
            {},
            {
                get: (target: any, prop) =>
                    prop in target
                        ? target[prop]
                        : prop === "getManyAndCount"
                          ? async () => [[], 0]
                          : (...args: unknown[]) => {
                                if (prop === "orderBy") target.order = args[0];
                                return qb;
                            },
            },
        );
        const service = new PlaytimeService(
            { createQueryBuilder: () => qb } as any,
            {} as any,
        );

        await service.findAllByUserIdWithFilters("user", {
            period: PlaytimeFiterPeriod.ALL,
            orderBy: {
                totalPlaytimeSeconds: "ASC",
                "(SELECT SLEEP(5))": "ASC",
                lastPlayedDate: "DESC, (SELECT SLEEP(5))",
            } as any,
        });

        expect(qb.order).toEqual({
            "up.totalPlaytimeSeconds": "ASC",
            "up.lastPlayedDate": "DESC",
        });
    });
});
