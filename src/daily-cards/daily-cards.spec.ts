import cards from "./cards.json";
import retired from "./retired-cards.json";
import {
    DAILY_CARDS_HAND_SIZE,
    dealHand,
    nextPair,
    pairKey,
    promptIndex,
    roundOf,
} from "./daily-cards";
import { DailyCardsService } from "./daily-cards.service";
import { setCacheManager } from "../utils/cacheable";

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

    it("lets a played card decide the round", () => {
        const current = roundOf("2026-12-27");
        expect(cards.prompts).toContain(current);
        expect(roundOf("2026-12-28", current.answers[0].id)).toBe(current);
        expect(roundOf("2026-12-27", 400)).toBe(
            retired.prompts.find((p) => p.id === 4)!,
        );
    });

    it("keeps answer ids apart between the decks", () => {
        const oldIds = new Set(
            retired.prompts.flatMap((p) => p.answers.map((a) => a.id)),
        );
        const newIds = cards.prompts.flatMap((p) => p.answers.map((a) => a.id));
        expect(newIds.some((id) => oldIds.has(id))).toBe(false);
    });

    it("has well formed content in both decks", () => {
        for (const deck of [retired, cards]) {
            const answerIds = deck.prompts.flatMap((p) =>
                p.answers.map((a) => a.id),
            );
            expect(new Set(answerIds).size).toBe(answerIds.length);
            for (const prompt of deck.prompts) {
                expect(prompt.answers.length).toBeGreaterThan(
                    DAILY_CARDS_HAND_SIZE,
                );
                expect(prompt.en.split("______")).toHaveLength(2);
                expect(prompt.pt.split("______")).toHaveLength(2);
                expect(prompt.answers.every((a) => a.en && a.pt)).toBe(true);
            }
        }
    });

    describe("when the deck changes", () => {
        const today = "2026-12-27";
        const yesterday = "2026-12-26";
        const [oldRound, olderRound] = retired.prompts;
        const [a, b] = olderRound.answers;
        const text = ({ id, en, pt }: typeof a) => ({ id, en, pt });
        let plays: any[];
        let votes: any[];
        let service: DailyCardsService;

        beforeEach(() => {
            jest.useFakeTimers();
            // Noon in São Paulo.
            jest.setSystemTime(new Date(`${today}T15:00:00Z`));
            const cache = new Map<string, unknown>();
            setCacheManager({
                get: async (key: string) => cache.get(key),
                set: async (key: string, value: unknown) =>
                    cache.set(key, value),
            } as any);
            // Yesterday was played with the replaced deck.
            plays = [
                { date: yesterday, userId: "me", cardId: a.id },
                { date: yesterday, userId: "other", cardId: b.id },
            ];
            votes = [];
            const matches = (where: any) => (row: any) =>
                Object.entries(where).every(([key, v]) => row[key] === v);
            const repository = (rows: any[]) =>
                ({
                    findOne: async ({ where }: any) =>
                        rows.find(matches(where)) ?? null,
                    findOneBy: async (where: any) =>
                        rows.find(matches(where)) ?? null,
                    find: async ({ where }: any) => rows.filter(matches(where)),
                    findBy: async (where: any) => rows.filter(matches(where)),
                    insert: async (row: any) => rows.push(row),
                }) as any;
            service = new DailyCardsService(
                repository(plays),
                repository(votes),
                { getLockedUserIds: async () => [] } as any,
            );
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it("keeps today's round once someone has played it", async () => {
            plays.push({
                date: today,
                userId: "other",
                cardId: oldRound.answers[0].id,
            });

            for (const viewer of ["me", undefined]) {
                const { prompt } = await service.findToday(viewer);
                expect(prompt).toMatchObject({ en: oldRound.en });
            }
            const { hand } = await service.findToday("me");
            const oldIds = oldRound.answers.map((card) => card.id);
            expect(hand.every((card) => oldIds.includes(card.id))).toBe(true);
            const { playedCard } = await service.play("me", hand[0].id);
            expect(playedCard).toEqual(hand[0]);
        });

        it("deals the current deck when nobody has played today", async () => {
            const round = await service.findToday("me");

            expect(round.prompt.en).toBe(roundOf(today).en);
            const ids = roundOf(today).answers.map((card) => card.id);
            expect(round.hand).toHaveLength(DAILY_CARDS_HAND_SIZE);
            expect(round.hand.every((card) => ids.includes(card.id))).toBe(
                true,
            );
        });

        it("still judges and shows yesterday's replaced round", async () => {
            const before = await service.findToday("voter");
            expect(before.yesterday.prompt.en).toBe(olderRound.en);
            expect(before.yesterday.pair).toHaveLength(2);

            const { yesterday: round } = await service.vote(
                "voter",
                a.id,
                b.id,
            );
            expect(round.votesLeft).toBe(9);
            expect(round.results!.map((result) => result.card)).toEqual([
                text(a),
                text(b),
            ]);
            const mine = await service.findToday("me");
            expect(mine.yesterday.playedCard).toEqual(text(a));
        });
    });
});
