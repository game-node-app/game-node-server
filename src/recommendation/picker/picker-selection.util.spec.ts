import {
    createSeededRandom,
    fitsPlaytime,
    hashSeed,
    longestQueuedIndexes,
    PICKER_DAILY_QUEUED_WINDOW,
    PICKER_MOOD_IDS,
    pickerWeight,
    pickLongestQueuedIndex,
    weightedRandomIndex,
    weightedRandomIndexes,
} from "./picker-selection.util";

describe("picker selection helpers", () => {
    describe("fitsPlaytime", () => {
        it("splits main story seconds into the spec buckets", () => {
            expect(fitsPlaytime(3_600, "short")).toBe(true);
            expect(fitsPlaytime(10 * 3_600, "short")).toBe(true);
            expect(fitsPlaytime(10 * 3_600 + 1, "short")).toBe(false);
            expect(fitsPlaytime(10 * 3_600 + 1, "medium")).toBe(true);
            expect(fitsPlaytime(30 * 3_600 - 1, "medium")).toBe(true);
            expect(fitsPlaytime(30 * 3_600, "medium")).toBe(false);
            expect(fitsPlaytime(30 * 3_600, "long")).toBe(true);
            expect(fitsPlaytime(30 * 3_600 - 1, "long")).toBe(false);
        });

        it("never matches unknown time-to-beat", () => {
            expect(fitsPlaytime(null, "short")).toBe(false);
            expect(fitsPlaytime(null, "medium")).toBe(false);
            expect(fitsPlaytime(null, "long")).toBe(false);
        });
    });

    describe("pickerWeight", () => {
        const now = new Date("2026-06-01T00:00:00.000Z");
        const daysAgo = (days: number) =>
            new Date(now.getTime() - days * 86_400_000);

        it("starts at the minimum for a game queued today", () => {
            expect(pickerWeight(daysAgo(0), null, false, now)).toBe(1);
        });

        it("grows with time in queue and saturates after 2 years", () => {
            expect(pickerWeight(daysAgo(90), null, false, now)).toBe(1.5);
            expect(pickerWeight(daysAgo(720), null, false, now)).toBe(5);
            expect(pickerWeight(daysAgo(3_650), null, false, now)).toBe(5);
        });

        it("adds affinity and the catalog rating", () => {
            expect(pickerWeight(daysAgo(0), 85, true, now)).toBeCloseTo(3.85);
        });

        it("never goes below the minimum for a future plannedAt", () => {
            expect(
                pickerWeight(
                    new Date(now.getTime() + 86_400_000),
                    null,
                    false,
                    now,
                ),
            ).toBe(1);
        });
    });

    describe("seeded daily random", () => {
        it("hashes the same input to the same seed and different days apart", () => {
            expect(hashSeed("user:2026-06-01")).toBe(
                hashSeed("user:2026-06-01"),
            );
            expect(hashSeed("user:2026-06-01")).not.toBe(
                hashSeed("user:2026-06-02"),
            );
            expect(hashSeed("user-a:2026-06-01")).not.toBe(
                hashSeed("user-b:2026-06-01"),
            );
        });

        it("replays the same sequence for the same seed", () => {
            const first = createSeededRandom(hashSeed("user:2026-06-01"));
            const second = createSeededRandom(hashSeed("user:2026-06-01"));
            const values = Array.from({ length: 8 }, () => first());
            expect(values.every((value) => value >= 0 && value < 1)).toBe(true);
            expect(values).toEqual(Array.from({ length: 8 }, () => second()));
        });

        it("differs between days", () => {
            const today = createSeededRandom(hashSeed("user:2026-06-01"));
            const tomorrow = createSeededRandom(hashSeed("user:2026-06-02"));
            expect(Array.from({ length: 4 }, () => today())).not.toEqual(
                Array.from({ length: 4 }, () => tomorrow()),
            );
        });
    });

    describe("weighted picks", () => {
        it("follows the weights", () => {
            expect(weightedRandomIndex([1, 1_000], () => 0.5)).toBe(1);
            expect(weightedRandomIndex([1_000, 1], () => 0.5)).toBe(0);
            expect(weightedRandomIndex([1], () => 0.999)).toBe(0);
        });

        it("draws without replacement and caps at the input size", () => {
            const picked = weightedRandomIndexes(
                [1, 2, 3, 4, 5],
                3,
                createSeededRandom(42),
            );
            expect(picked).toHaveLength(3);
            expect(new Set(picked).size).toBe(3);
            expect(
                weightedRandomIndexes([1, 1], 8, createSeededRandom(7)),
            ).toHaveLength(2);
        });
    });

    describe("daily longest-queued pick", () => {
        const oldest = new Date("2020-01-01T00:00:00.000Z");
        // Queue time grows with the index, so the first ten entries are the oldest.
        const entries = Array.from({ length: 25 }, (_, index) => ({
            gameId: 1_000 + ((index * 7) % 25),
            plannedAt: new Date(oldest.getTime() + index * 86_400_000),
        }));
        const oldestIds = new Set(
            entries
                .slice(0, PICKER_DAILY_QUEUED_WINDOW)
                .map((entry) => entry.gameId),
        );
        const daySeed = (day: number) =>
            createSeededRandom(
                hashSeed(`user:2026-06-${String(day).padStart(2, "0")}`),
            );
        const pickForDay = (day: number) => {
            const index = pickLongestQueuedIndex(entries, daySeed(day));
            return index === undefined ? undefined : entries[index].gameId;
        };

        it("replays the same pick for the same seeded day", () => {
            expect(pickForDay(1)).toBe(pickForDay(1));
        });

        it("always draws one of the ten longest-queued games", () => {
            for (let day = 1; day <= 31; day++) {
                const gameId = pickForDay(day);
                expect(gameId).toBeDefined();
                expect(oldestIds.has(gameId!)).toBe(true);
            }
        });

        it("varies across day seeds instead of always taking the oldest", () => {
            const picks = new Set(
                Array.from({ length: 31 }, (_, day) => pickForDay(day + 1)),
            );
            expect(picks.size).toBeGreaterThan(1);
        });

        it("breaks plannedAt ties by gameId and tolerates an empty list", () => {
            const tied = [3, 1, 2].map((gameId) => ({
                gameId,
                plannedAt: oldest,
            }));
            expect(longestQueuedIndexes(tied)).toEqual([1, 2, 0]);
            expect(pickLongestQueuedIndex(tied, () => 0, 2)).toBe(1);
            expect(pickLongestQueuedIndex([], () => 0)).toBeUndefined();
        });
    });

    it("maps every mood to catalog ids", () => {
        expect(Object.keys(PICKER_MOOD_IDS).sort()).toEqual([
            "action",
            "challenge",
            "relax",
            "story",
        ]);
        for (const mood of Object.values(PICKER_MOOD_IDS)) {
            expect(mood.genreIds.length + mood.themeIds.length).toBeGreaterThan(
                0,
            );
        }
    });
});
