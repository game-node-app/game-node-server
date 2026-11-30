import { getRandomItems } from "../utils/getRandomItems";

/** 3 starting clues + 5 revealed on misses = 8 clues per Keywords puzzle. */
export const DAILY_KEYWORDS_COUNT = 8;

/**
 * Exact lowercase IGDB/GiantBomb keywords that describe distribution, hardware,
 * or ultra-generic structural traits instead of the game itself.
 */
export const NOISE_KEYWORD_EXACT = [
    "digital distribution",
    "polygonal 3d",
    "3d",
    "2d",
    "2.5d",
    "voice acting",
    "death",
    "human",
    "online",
    "sequel",
    "prequel",
    "single-player only",
    "high score",
    "non-player character",
    "difficulty level",
    "unlockables",
    "collectibles",
    "checkpoints",
    "save point",
    "auto-saving",
    "save anytime",
    "save file unlockables",
    "licensed game",
    "tie-in",
    "crowdfunding",
    "crowd funded",
    "free-to-play",
    "free to play",
    "pay-to-play",
    "motion blur",
    "ragdoll physics",
    "linear gameplay",
    "level selection",
    "character select screen",
    "alternate costumes",
    "avatar awards",
    "avatar support",
    "regenerating health",
    "sprinting mechanics",
    "instant kill",
    "moving platforms",
    "unskippable cutscene",
    "cutscene menu",
    "game reference",
    "pop culture reference",
    "voice chat",
    "dead multiplayer",
    "instant replay",
    "subtitled silence",
    "banter during gameplay",
    "meme origin",
    "direct continuation",
    "censored version",
    "banned",
    "demo",
    "free demo",
    "mod support",
    "controller recommendation",
    "off-tv play",
    "multiplayer scoreboard",
    "in-game achievement menu",
    "elevators that mask loading times",
    "bundled with peripherals",
    "multi-monitor support",
    "playable without timed input",
    "video game characters that play video games",
    "fictional world",
    "one-handed gameplay",
    "removed from steam",
    "greatest hits",
    "platinum hits",
    "player's choice",
    "games on demand",
    "original soundtrack release",
    "downloadable content",
    "virtual console",
    "wiiware",
    "backwards compatibility",
    "platform exclusive",
    "pre-order exclusive",
    "timed exclusive",
    "wasd movement",
    "touch controls",
    "motion control",
    "cloud saves",
    "controller support",
] as const;

/**
 * Regex patterns shared between JS and MySQL 8 (ICU REGEXP) on lowercased names.
 * Word boundaries protect valid gameplay terms like `steampunk`, `portals`, `demons`.
 */
export const NOISE_KEYWORD_PATTERNS = [
    "^(available on|previously on|fan translation|box art|crowdfunding|the game awards) - ",
    "\\b(steam|xbox|playstation|ps[1-5]|psn|nintendo|wii|wiiware|eshop|gamepass|game pass|epic games|gog|ea app|origin access|uplay|ubisoft connect|humble bundle|utomik|gamersgate|games with gold|games for windows|windows store|stadia|geforce now|luna plus|luna gog|blacknut|gametap|prime gaming|apple arcade|google play|app store|netflix games|facebook games|kickstarter|indiegogo|patreon|itch\\.io|virtual console|streetpass|mii|kinect|eyetoy|sixaxis|dualshock|dualsense|novint falcon|balance board|gamecube controller)\\b",
    "\\b(pax (east|west|prime|south|aus)|e3 [0-9]{4}|gamescom|tokyo game show|tgs [0-9]{4}|gdc|bafta|awards?|playstation experience|nextfest|summer game fest|indiecade|sxsw|day of the devs|wholesome direct|guerrilla collective)\\b",
    "\\b(achievements?|troph(y|ies)|leaderboards?|cloud saves?|cross-?save|cross-?play|cross-?buy|backwards compatibility|remote play|controller support|motion control|touch controls?|wasd|60 ?fps|120 ?fps|4k|ultra hd|high definition|dolby|bink video|renderware|havok|physx|unreal engine|ray tracing|dlss|hdr|early access|greenlight|microtransactions?|downloadable content|dlc|season pass|loot box|soundtrack release|greatest hits|platinum hits|launch titles?|pre-release|games on demand|in the title|title screen|title announcer|declarative title|acronym titles?|pc to console port|console exclusive|platform exclusive|timed exclusive|pre-order exclusive)\\b",
] as const;

const NOISE_EXACT_SET: ReadonlySet<string> = new Set(NOISE_KEYWORD_EXACT);
const NOISE_REGEXES = NOISE_KEYWORD_PATTERNS.map(
    (pattern) => new RegExp(pattern),
);

const sqlLiteral = (value: string) =>
    `'${value.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;

/** SQL predicate over a `game_keyword` table alias that mirrors `isUsableDailyKeyword`. */
export function usableKeywordSqlPredicate(alias: string): string {
    const exactList = NOISE_KEYWORD_EXACT.map(sqlLiteral).join(", ");
    const regexChecks = NOISE_KEYWORD_PATTERNS.map(
        (pattern) => `LOWER(${alias}.name) NOT REGEXP ${sqlLiteral(pattern)}`,
    ).join(" AND ");
    return `${alias}.name IS NOT NULL AND LOWER(${alias}.name) NOT IN (${exactList}) AND ${regexChecks}`;
}

export function isUsableDailyKeyword(name: string | null | undefined): boolean {
    if (!name) return false;
    const normalized = name.trim().toLowerCase();
    if (!normalized || NOISE_EXACT_SET.has(normalized)) return false;
    return !NOISE_REGEXES.some((regex) => regex.test(normalized));
}

export interface DailyKeywordCandidate {
    id: number;
    name: string;
    /** Number of games sharing this keyword globally (lower = more specific). */
    freq: number;
}

const STOP_TOKENS = new Set([
    "a",
    "an",
    "and",
    "in",
    "of",
    "on",
    "the",
    "to",
    "with",
]);

const stemToken = (token: string): string => {
    if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3);
    if (token.length > 4 && token.endsWith("ies"))
        return `${token.slice(0, -3)}y`;
    if (token.length > 4 && token.endsWith("es")) return token.slice(0, -2);
    if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss"))
        return token.slice(0, -1);
    return token;
};

const keywordTokens = (name: string): string[] =>
    name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter((token) => token.length > 0 && !STOP_TOKENS.has(token))
        .map(stemToken);

const overlapsConcept = (a: string[], b: string[]): boolean => {
    if (!a.length || !b.length) return false;
    const setA = new Set(a);
    const setB = new Set(b);
    const [smaller, larger] =
        setA.size <= setB.size ? [setA, setB] : [setB, setA];
    for (const token of smaller) {
        if (!larger.has(token)) return false;
    }
    return true;
};

/**
 * Picks up to `count` curated keywords ordered from broad context to signature clues.
 * Deduplicates overlapping terms (`dragon`/`dragons`, `horse`/`horse riding`) preferring
 * the more specific phrase, then samples across broad, medium, and specific bands.
 */
export function selectDailyKeywords(
    candidates: readonly DailyKeywordCandidate[],
    count = DAILY_KEYWORDS_COUNT,
): number[] {
    const usable = candidates.filter((item) => isUsableDailyKeyword(item.name));
    if (usable.length <= count) {
        return [...usable]
            .sort((a, b) => b.freq - a.freq || a.id - b.id)
            .map((item) => item.id);
    }

    // Visit more specific terms first so `horse riding` beats bare `horse`.
    const bySpecificity = [...usable].sort(
        (a, b) =>
            a.freq - b.freq || b.name.length - a.name.length || a.id - b.id,
    );
    const unique: DailyKeywordCandidate[] = [];
    const uniqueTokens: string[][] = [];
    const duplicates: DailyKeywordCandidate[] = [];

    for (const item of bySpecificity) {
        const tokens = keywordTokens(item.name);
        if (
            uniqueTokens.some((existing) => overlapsConcept(existing, tokens))
        ) {
            duplicates.push(item);
        } else {
            unique.push(item);
            uniqueTokens.push(tokens);
        }
    }

    const pool =
        unique.length >= count
            ? unique
            : [...unique, ...duplicates.slice(0, count - unique.length)];

    // Broadest (highest freq) -> most specific (lowest freq).
    const sorted = [...pool].sort((a, b) => b.freq - a.freq || a.id - b.id);
    if (sorted.length <= count) return sorted.map((item) => item.id);

    // Prefer keywords shared by at least 2 games for the specific band when enough exist,
    // avoiding one-off typos while still allowing rare `freq=1` gems on smaller lists.
    const multiGame = sorted.filter((item) => item.freq >= 2);
    const ranked = multiGame.length >= count ? multiGame : sorted;

    const broadEnd = Math.max(3, Math.floor(ranked.length * 0.35));
    const midEnd = Math.max(broadEnd + 3, Math.floor(ranked.length * 0.75));
    const broad = ranked.slice(0, broadEnd);
    const medium = ranked.slice(broadEnd, midEnd);
    const specific = ranked.slice(midEnd);

    const picked = [
        ...getRandomItems(broad, Math.min(3, broad.length)),
        ...getRandomItems(medium, Math.min(3, medium.length)),
        ...getRandomItems(specific, Math.min(2, specific.length)),
    ];
    if (picked.length < count) {
        const pickedIds = new Set(picked.map((item) => item.id));
        const rest = ranked.filter((item) => !pickedIds.has(item.id));
        picked.push(...getRandomItems(rest, count - picked.length));
    }

    return picked
        .slice(0, count)
        .sort((a, b) => b.freq - a.freq || a.id - b.id)
        .map((item) => item.id);
}
