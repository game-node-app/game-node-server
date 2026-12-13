import {
    choosePickerPool,
    createSeededRandom,
    fitsPlaytime,
    hashSeed,
    longestQueuedIndexes,
    PICKER_DAILY_QUEUED_WINDOW,
    PICKER_MOOD_IDS,
    pickerDuelSlots,
    pickerQuality,
    pickerWeight,
    pickLongestQueuedIndex,
    shuffleInPlace,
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

    describe("pickerQuality", () => {
        it("starts at the floor for a game with no signal", () => {
            expect(pickerQuality({})).toBe(0.25);
        });

        it("grows with rating count, owners, TTB submissions and the rating tier", () => {
            expect(
                pickerQuality({
                    totalRating: 90,
                    ratingCount: 5_000,
                    ownersCount: 15,
                    ttbSubmitCount: 30,
                }),
            ).toBeCloseTo(3.65);
        });

        it("caps every popularity signal at its saturation point", () => {
            expect(
                pickerQuality({
                    ratingCount: 5_000,
                    ownersCount: 15,
                    ttbSubmitCount: 30,
                }),
            ).toBe(
                pickerQuality({
                    ratingCount: 50_000,
                    ownersCount: 1_500,
                    ttbSubmitCount: 3_000,
                }),
            );
        });

        it("applies the IGDB rating tier for 75, 80 and 85", () => {
            expect(pickerQuality({ totalRating: 85 })).toBeCloseTo(1.05);
            expect(pickerQuality({ totalRating: 80 })).toBeCloseTo(0.8);
            expect(pickerQuality({ totalRating: 75 })).toBeCloseTo(0.55);
            expect(pickerQuality({ totalRating: 74.9 })).toBeCloseTo(0.25);
        });
    });

    describe("pickerWeight", () => {
        const now = new Date("2026-06-01T00:00:00.000Z");
        const daysAgo = (days: number) =>
            new Date(now.getTime() - days * 86_400_000);
        const obscure = { plannedAt: daysAgo(0) };
        const popular = {
            plannedAt: daysAgo(0),
            totalRating: 90,
            ratingCount: 5_000,
            ownersCount: 15,
            ttbSubmitCount: 30,
        };

        it("starts at the squared quality floor for a game queued today with no signal", () => {
            expect(pickerWeight(obscure, false, now)).toBeCloseTo(0.0625);
        });

        it("rewards quality instead of queue age", () => {
            const recentPopular = pickerWeight(popular, false, now);
            const oldObscure = pickerWeight(
                { plannedAt: daysAgo(3_650) },
                false,
                now,
            );
            const oldPopular = pickerWeight(
                { ...popular, plannedAt: daysAgo(3_650) },
                false,
                now,
            );

            expect(recentPopular).toBeGreaterThan(oldObscure);
            expect(oldPopular).toBeGreaterThan(recentPopular);
        });

        it("separates a known game from a no-signal one by a wide margin", () => {
            expect(
                pickerWeight(popular, false, now) /
                    pickerWeight(obscure, false, now),
            ).toBeGreaterThan(100);
        });

        it("grows with time in queue and saturates after 2 years", () => {
            expect(
                pickerWeight({ plannedAt: daysAgo(90) }, false, now),
            ).toBeCloseTo(0.0625 * 1.2);
            expect(
                pickerWeight({ plannedAt: daysAgo(720) }, false, now),
            ).toBeCloseTo(0.0625 * 2.6);
            expect(
                pickerWeight({ plannedAt: daysAgo(3_650) }, false, now),
            ).toBeCloseTo(0.0625 * 2.6);
        });

        it("doubles the weight for a game with affinity", () => {
            expect(pickerWeight(popular, true, now)).toBeCloseTo(
                2 * pickerWeight(popular, false, now),
            );
        });

        it("never goes below the minimum for a future plannedAt", () => {
            expect(
                pickerWeight(
                    { plannedAt: new Date(now.getTime() + 86_400_000) },
                    false,
                    now,
                ),
            ).toBeCloseTo(0.0625);
        });

        it("gives a game outside the library no queue bonus", () => {
            expect(pickerWeight({ plannedAt: null }, false, now)).toBeCloseTo(
                0.0625,
            );
            expect(pickerWeight({ plannedAt: null }, true, now)).toBeCloseTo(
                0.125,
            );
        });
    });

    describe("pool choice", () => {
        it("picks one of two non-empty pools 50/50", () => {
            expect(choosePickerPool(3, 5, () => 0.49)).toBe("library");
            expect(choosePickerPool(3, 5, () => 0.5)).toBe("external");
            expect(choosePickerPool(3, 5, () => 0)).toBe("library");
            expect(choosePickerPool(3, 5, () => 0.999)).toBe("external");
        });

        it("uses the only non-empty pool and returns null when both are empty", () => {
            expect(choosePickerPool(0, 5, () => 0)).toBe("external");
            expect(choosePickerPool(5, 0, () => 0.999)).toBe("library");
            expect(choosePickerPool(0, 0, () => 0.5)).toBeNull();
        });

        it("keeps the flag-off path on the library pool alone", () => {
            // includeExternal false means the service never fetches the external
            // pool, so the library is the only non-empty one here.
            expect(choosePickerPool(3, 0, () => 0.999)).toBe("library");
        });

        it("splits duel slots 4/4 and lets the other pool fill a shortfall", () => {
            expect(pickerDuelSlots(10, 10, 8)).toEqual({
                library: 4,
                external: 4,
            });
            expect(pickerDuelSlots(2, 10, 8)).toEqual({
                library: 2,
                external: 6,
            });
            expect(pickerDuelSlots(10, 2, 8)).toEqual({
                library: 6,
                external: 2,
            });
            expect(pickerDuelSlots(10, 0, 8)).toEqual({
                library: 8,
                external: 0,
            });
            expect(pickerDuelSlots(0, 10, 8)).toEqual({
                library: 0,
                external: 8,
            });
            expect(pickerDuelSlots(3, 3, 8)).toEqual({
                library: 3,
                external: 3,
            });
        });

        it("shuffles the duel order without dropping or duplicating items", () => {
            const items = [1, 2, 3, 4, 5, 6, 7, 8];
            const shuffled = shuffleInPlace([...items], createSeededRandom(7));
            expect([...shuffled].sort((a, b) => a - b)).toEqual(items);
            expect(shuffled).not.toEqual(items);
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
        const uniform = entries.map(() => 1);
        const daySeed = (day: number) =>
            createSeededRandom(
                hashSeed(`user:2026-06-${String(day).padStart(2, "0")}`),
            );
        const pickForDay = (day: number) => {
            const index = pickLongestQueuedIndex(
                entries,
                uniform,
                daySeed(day),
            );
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

        it("favors the best game inside the window instead of picking uniformly", () => {
            const weights = entries.map(() => 0.25);
            weights[3] = 3.85;

            let best = 0;
            let weakest = 0;
            for (let seed = 0; seed < 400; seed++) {
                const index = pickLongestQueuedIndex(
                    entries,
                    weights,
                    createSeededRandom(seed),
                );
                if (index === 3) best++;
                if (index === 0) weakest++;
            }

            expect(best).toBeGreaterThan(weakest * 3);
        });

        it("breaks plannedAt ties by score, then by gameId, and tolerates an empty list", () => {
            const tied = [3, 1, 2].map((gameId) => ({
                gameId,
                plannedAt: oldest,
            }));
            expect(longestQueuedIndexes(tied)).toEqual([1, 2, 0]);
            expect(
                longestQueuedIndexes(tied, undefined, [3.85, 0.25, 0.5]),
            ).toEqual([0, 2, 1]);
            expect(pickLongestQueuedIndex(tied, [1, 1, 1], () => 0)).toBe(1);
            expect(pickLongestQueuedIndex([], [], () => 0)).toBeUndefined();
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
