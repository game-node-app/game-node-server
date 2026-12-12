import {
    DAILY_KEYWORDS_COUNT,
    isUsableDailyKeyword,
    selectDailyKeywords,
    usableKeywordSqlPredicate,
} from "./daily-keywords";
import type { DailyKeywordCandidate } from "./daily-keywords";

describe("isUsableDailyKeyword", () => {
    it.each([
        "digital distribution",
        "steam",
        "steam achievements",
        "steam play",
        "steam greenlight",
        "steam trading cards",
        "retail games with steam activation",
        "cross-save",
        "pax west 2017",
        "game developers choice awards 2015",
        "the game awards - game of the year - winner",
        "available on - pc gamepass",
        "previously on - utomik",
        "box art - real photos",
        "fan translation - portuguese",
        "xbox controller support for pc",
        "playstation trophies",
        "bink video",
        "polygonal 3d",
        "60 fps on consoles",
        "original soundtrack release",
        "downloadable content",
        "elevators that mask loading times",
        "year in the title",
        "death",
        "human",
        "3d",
        "2d",
        null,
        undefined,
        "   ",
    ])("rejects noise keyword %j", (name) => {
        expect(isUsableDailyKeyword(name)).toBe(false);
    });

    it.each([
        "steampunk",
        "teleportation",
        "portals",
        "motorsports",
        "demons",
        "clouds",
        "swordplay",
        "world war ii - ww2",
        "based on - anime",
        "breaking through windows",
        "diplomacy",
        "touchdown",
        "on-the-fly character switching",
        "summoning support",
        "gender exclusive equipment",
        "metroidvania",
        "soulslike",
        "hand-drawn",
        "souls as currency",
        "armed bugs",
        "surrealism",
        "retro future",
    ])("keeps valid gameplay/theme keyword %j", (name) => {
        expect(isUsableDailyKeyword(name)).toBe(true);
    });
});

describe("usableKeywordSqlPredicate", () => {
    it("escapes single quotes and backslashes for MySQL", () => {
        const sql = usableKeywordSqlPredicate("k");
        expect(sql).toContain("'player''s choice'");
        expect(sql).toContain("LOWER(k.name) NOT REGEXP");
        expect(sql).toContain("\\\\b(steam|");
    });
});

describe("selectDailyKeywords", () => {
    const kw = (
        id: number,
        name: string,
        freq: number,
    ): DailyKeywordCandidate => ({
        id,
        name,
        freq,
    });

    it("filters noise, deduplicates overlapping concepts, and orders broad to specific", () => {
        const candidates: DailyKeywordCandidate[] = [
            // Noise that must never appear
            kw(1, "steam", 1678),
            kw(2, "steam achievements", 1238),
            kw(3, "digital distribution", 2783),
            kw(4, "pax west 2017", 224),
            kw(5, "xbox controller support for pc", 478),
            // Overlapping pairs (the more specific phrase should win)
            kw(10, "horse", 183),
            kw(11, "horse riding", 58),
            kw(12, "dragon", 28),
            kw(13, "dragons", 4),
            kw(14, "dual wielding", 188),
            kw(15, "dual wield", 4),
            // Clean varied-frequency clues
            kw(20, "medieval", 315),
            kw(21, "exploration", 527),
            kw(22, "magic", 551),
            kw(23, "undead", 209),
            kw(24, "difficult", 136),
            kw(25, "soulslike", 62),
            kw(26, "parrying", 45),
            kw(27, "interconnected-world", 21),
            kw(28, "lore rich", 16),
            kw(29, "souls as currency", 15),
            kw(30, "old-fashioned english", 15),
        ];

        const selected = selectDailyKeywords(candidates);
        expect(selected).toHaveLength(DAILY_KEYWORDS_COUNT);
        // No noise IDs
        for (const noiseId of [1, 2, 3, 4, 5]) {
            expect(selected).not.toContain(noiseId);
        }
        // Never both items from an overlapping pair
        expect(selected.includes(10) && selected.includes(11)).toBe(false);
        expect(selected.includes(12) && selected.includes(13)).toBe(false);
        expect(selected.includes(14) && selected.includes(15)).toBe(false);
        // Ordered strictly broad -> specific (non-increasing global frequency)
        const byId = new Map(candidates.map((c) => [c.id, c]));
        const freqs = selected.map((id) => byId.get(id)!.freq);
        for (let i = 1; i < freqs.length; i++) {
            expect(freqs[i]).toBeLessThanOrEqual(freqs[i - 1]);
        }
        // Starts broad and ends specific
        expect(freqs[0]).toBeGreaterThan(freqs[freqs.length - 1]);
    });

    it("backfills from deduplicated items if deduplication would drop below 8", () => {
        const candidates: DailyKeywordCandidate[] = [
            kw(1, "dragon", 50),
            kw(2, "dragons", 40),
            kw(3, "horse", 180),
            kw(4, "horse riding", 60),
            kw(5, "metroidvania", 224),
            kw(6, "hand-drawn", 120),
            kw(7, "parrying", 45),
            kw(8, "insects", 30),
            kw(9, "surrealism", 32),
        ];
        const selected = selectDailyKeywords(candidates);
        expect(selected).toHaveLength(DAILY_KEYWORDS_COUNT);
    });
});
