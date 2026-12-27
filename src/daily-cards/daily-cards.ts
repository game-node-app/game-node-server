import { createHash } from "node:crypto";
import cards from "./cards.json";

export const DAILY_CARDS_HAND_SIZE = 7;
export const DAILY_CARDS_MAX_VOTES = 10;

export type CardPair = [number, number];

/** The prompt rotates through the list, one per day. */
export const promptIndex = (date: string, total: number) =>
    (Date.parse(`${date}T00:00:00Z`) / 86_400_000) % total;

/** The day's prompt and the answers written for it. */
export const roundOf = (date: string) =>
    cards.prompts[promptIndex(date, cards.prompts.length)];

/** Distinct answer ids for one player and day; stable, so nothing is stored until they play. */
export const dealHand = (
    date: string,
    userId: string,
    cardIds: readonly number[],
) => {
    const pool = [...cardIds];
    return Array.from({ length: DAILY_CARDS_HAND_SIZE }, (_, i) => {
        const seed = createHash("sha256")
            .update(`${date}:${userId}:${i}`)
            .digest()
            .readUInt32BE(0);
        return pool.splice(seed % pool.length, 1)[0];
    });
};

export const pairKey = (a: number, b: number) =>
    `${Math.min(a, b)}:${Math.max(a, b)}`;

/** A random duel between played cards that this voter has not judged yet. */
export const nextPair = (
    cardIds: readonly number[],
    voted: ReadonlySet<string>,
    random: () => number = Math.random,
): CardPair | null => {
    const open: CardPair[] = [];
    cardIds.forEach((a, i) =>
        cardIds.slice(i + 1).forEach((b) => {
            if (!voted.has(pairKey(a, b))) open.push([a, b]);
        }),
    );
    if (!open.length) return null;
    const [a, b] = open[Math.floor(random() * open.length)];
    return random() < 0.5 ? [a, b] : [b, a];
};
