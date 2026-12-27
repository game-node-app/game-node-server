import cards from "./cards.json";
import {
    DAILY_CARDS_HAND_SIZE,
    dealHand,
    nextPair,
    pairKey,
    promptIndex,
} from "./daily-cards";

const ids = cards.prompts[0].answers.map((card) => card.id);

describe("daily cards", () => {
    it("deals a stable hand of distinct cards per player and day", () => {
        const hand = dealHand("2026-12-27", "user-a", ids);
        expect(new Set(hand).size).toBe(DAILY_CARDS_HAND_SIZE);
        expect(dealHand("2026-12-27", "user-a", ids)).toEqual(hand);
        expect(dealHand("2026-12-27", "user-b", ids)).not.toEqual(hand);
        expect(dealHand("2026-12-28", "user-a", ids)).not.toEqual(hand);
    });

    it("moves to the next prompt each day and wraps around", () => {
        const first = promptIndex("2026-12-27", 90);
        expect(promptIndex("2026-12-28", 90)).toBe((first + 1) % 90);
    });

    it("never repeats a duel and runs out", () => {
        const voted = new Set<string>();
        for (let i = 0; i < 3; i++) {
            const pair = nextPair([1, 2, 3], voted);
            expect(voted.has(pairKey(...pair!))).toBe(false);
            voted.add(pairKey(...pair!));
        }
        expect(nextPair([1, 2, 3], voted)).toBeNull();
        expect(nextPair([1], new Set())).toBeNull();
    });

    it("has well formed content", () => {
        const answerIds = cards.prompts.flatMap((p) =>
            p.answers.map((a) => a.id),
        );
        expect(new Set(answerIds).size).toBe(answerIds.length);
        for (const prompt of cards.prompts) {
            expect(prompt.answers.length).toBeGreaterThan(
                DAILY_CARDS_HAND_SIZE,
            );
            expect(prompt.en.split("______")).toHaveLength(2);
            expect(prompt.pt.split("______")).toHaveLength(2);
            expect(prompt.answers.every((a) => a.en && a.pt)).toBe(true);
        }
    });
});
