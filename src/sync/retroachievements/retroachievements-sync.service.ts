import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import axios from "axios";
import {
    cancellableProviderCall,
    PlayerLibrarySnapshot,
} from "../player-sync-attempt";
import { providerFailure, ProviderSyncError } from "../provider-sync.error";
import { RETROACHIEVEMENTS_PLATFORM_IDS } from "./retroachievements-platforms";
import type {
    RetroAchievementsAchievement,
    RetroAchievementsGame,
    RetroAchievementsGameProgress,
    RetroAchievementsHashedGame,
    RetroAchievementsProgressEntry,
} from "./retroachievements-sync.types";

const API_BASE = "https://retroachievements.org/API/";
const BADGE_BASE = "https://media.retroachievements.org/Badge/";
const LIBRARY_PAGE_SIZE = 500;
const RECENT_GAMES_LIMIT = 50;
export const RETROACHIEVEMENTS_REQUEST_INTERVAL_MS = 1500;
const USERNAME_PATTERN = /^[A-Za-z0-9_]{2,20}$/;
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
const HASH_PATTERN = /^[0-9a-f]{32}$/i;
const SUBSET_TITLE = "[Subset - ";

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const toFiniteNumber = (value: unknown): number | undefined => {
    if (typeof value === "number")
        return Number.isFinite(value) ? value : undefined;
    if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
};

const toInteger = (value: unknown): number | undefined => {
    const parsed = toFiniteNumber(value);
    return parsed !== undefined && Number.isSafeInteger(parsed)
        ? parsed
        : undefined;
};

const toNonNegativeInt = (value: unknown): number | undefined => {
    const parsed = toInteger(value);
    return parsed !== undefined && parsed >= 0 ? parsed : undefined;
};

const toPositiveInt = (value: unknown): number | undefined => {
    const parsed = toInteger(value);
    return parsed !== undefined && parsed > 0 ? parsed : undefined;
};

const toNonNegativeNumber = (value: unknown): number | undefined => {
    const parsed = toFiniteNumber(value);
    return parsed !== undefined && parsed >= 0 ? parsed : undefined;
};

const parseUtcDate = (value: unknown): Date | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const iso = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso);
    const normalized = hasZone
        ? iso
        : iso.includes("T")
          ? `${iso}Z`
          : `${iso}T00:00:00Z`;
    const date = new Date(normalized);
    return Number.isNaN(date.getTime()) ? null : date;
};

const incomplete = (message: string) =>
    new ProviderSyncError("incomplete", message);

const parseProgressEntry = (raw: unknown): RetroAchievementsProgressEntry => {
    if (!isRecord(raw)) throw incomplete("Incomplete RetroAchievements entry");
    const gameId = toPositiveInt(raw.GameID);
    const title = typeof raw.Title === "string" ? raw.Title : undefined;
    const consoleId = toNonNegativeInt(raw.ConsoleID);
    const consoleName =
        typeof raw.ConsoleName === "string" ? raw.ConsoleName : "";
    const maxPossible = toNonNegativeNumber(raw.MaxPossible);
    const numAwarded = toNonNegativeNumber(raw.NumAwarded);
    const numAwardedHardcore = toNonNegativeNumber(raw.NumAwardedHardcore);
    if (
        gameId === undefined ||
        title === undefined ||
        consoleId === undefined ||
        maxPossible === undefined ||
        numAwarded === undefined ||
        numAwardedHardcore === undefined
    )
        throw incomplete("Incomplete RetroAchievements entry");
    return {
        gameId,
        title,
        consoleId,
        consoleName,
        maxPossible,
        numAwarded,
        numAwardedHardcore,
        lastAwardedAt: parseUtcDate(raw.MostRecentAwardedDate),
    };
};

interface ParsedAchievement extends RetroAchievementsAchievement {
    displayOrder: number;
}

const parseAchievement = (
    raw: unknown,
    key: string | undefined,
    includeObtainedAt: boolean,
): ParsedAchievement => {
    if (!isRecord(raw)) throw incomplete("Incomplete RetroAchievements game");
    let id: string | undefined;
    if (typeof raw.ID === "string" && raw.ID.trim() !== "") id = raw.ID.trim();
    else if (typeof raw.ID === "number" && Number.isFinite(raw.ID))
        id = String(raw.ID);
    else if (key !== undefined && key.trim() !== "") id = key.trim();
    const title = typeof raw.Title === "string" ? raw.Title : undefined;
    if (id === undefined || title === undefined)
        throw incomplete("Incomplete RetroAchievements game");
    const badgeName = typeof raw.BadgeName === "string" ? raw.BadgeName : "";
    return {
        id,
        title,
        description:
            typeof raw.Description === "string" ? raw.Description : null,
        points: toNonNegativeNumber(raw.Points) ?? 0,
        badgeUrl: `${BADGE_BASE}${badgeName}.png`,
        numAwarded: toNonNegativeNumber(raw.NumAwarded) ?? 0,
        obtainedAt: includeObtainedAt
            ? (parseUtcDate(raw.DateEarned) ??
              parseUtcDate(raw.DateEarnedHardcore))
            : null,
        displayOrder: toFiniteNumber(raw.DisplayOrder) ?? 0,
    };
};

const compareIds = (a: string, b: string) => {
    const numberA = Number(a);
    const numberB = Number(b);
    if (
        a.trim() !== "" &&
        b.trim() !== "" &&
        Number.isFinite(numberA) &&
        Number.isFinite(numberB)
    )
        return numberA - numberB;
    return a.localeCompare(b);
};

const parseGame = (
    data: unknown,
    fallbackGameId: string | number | undefined,
    includeObtainedAt: boolean,
): RetroAchievementsGame => {
    if (!isRecord(data)) throw incomplete("Incomplete RetroAchievements game");
    const gameId =
        toPositiveInt(data.GameID) ??
        toPositiveInt(data.ID) ??
        (fallbackGameId !== undefined
            ? toPositiveInt(fallbackGameId)
            : undefined);
    const title = typeof data.Title === "string" ? data.Title : undefined;
    const consoleId = toNonNegativeInt(data.ConsoleID);
    if (gameId === undefined || title === undefined || consoleId === undefined)
        throw incomplete("Incomplete RetroAchievements game");
    const rawAchievements = data.Achievements;
    const entries: Array<[string | undefined, unknown]> = [];
    if (Array.isArray(rawAchievements)) {
        for (const item of rawAchievements) entries.push([undefined, item]);
    } else if (isRecord(rawAchievements)) {
        entries.push(...Object.entries(rawAchievements));
    } else {
        throw incomplete("Incomplete RetroAchievements game");
    }
    const parsed = entries
        .map(([key, raw]) => parseAchievement(raw, key, includeObtainedAt))
        .sort(
            (a, b) => a.displayOrder - b.displayOrder || compareIds(a.id, b.id),
        );
    const achievements: RetroAchievementsAchievement[] = parsed.map((item) => ({
        id: item.id,
        title: item.title,
        description: item.description,
        points: item.points,
        badgeUrl: item.badgeUrl,
        numAwarded: item.numAwarded,
        obtainedAt: item.obtainedAt,
    }));
    return {
        gameId,
        title,
        consoleId,
        numDistinctPlayers: toNonNegativeNumber(data.NumDistinctPlayers) ?? 0,
        achievements,
    };
};

@Injectable()
export class RetroAchievementsSyncService {
    private readonly logger = new Logger(RetroAchievementsSyncService.name);
    private readonly pacingMs = RETROACHIEVEMENTS_REQUEST_INTERVAL_MS;

    constructor(private readonly configService: ConfigService) {
        if (!this.getApiKey())
            this.logger.warn(
                "RETROACHIEVEMENTS_API_KEY not provided. Services related to RetroAchievements Sync will not work.",
            );
    }

    private getApiKey(): string | undefined {
        const key = this.configService.get<string>("RETROACHIEVEMENTS_API_KEY");
        return key?.trim() || undefined;
    }

    private async request<T>(
        endpoint: string,
        params: Record<string, string | number>,
    ): Promise<T> {
        const key = this.getApiKey();
        if (!key)
            throw new ProviderSyncError(
                "unavailable",
                "RetroAchievements API key is not configured",
            );
        return cancellableProviderCall("retroachievements", async (signal) => {
            const startedAt = Date.now();
            try {
                const { data } = await axios.get<T>(`${API_BASE}${endpoint}`, {
                    params: { ...params, y: key },
                    timeout: 30_000,
                    signal,
                });
                return data;
            } catch (cause) {
                const failure = providerFailure("retroachievements", cause);
                if (failure.status === 401 || failure.status === 403)
                    this.logger.error(
                        "RetroAchievements rejected the configured API key",
                    );
                throw new ProviderSyncError(
                    failure.outcome,
                    "RetroAchievements request failed",
                    undefined,
                    failure.status,
                    failure.retryAfterMs,
                );
            } finally {
                await this.waitForPacing(startedAt, signal);
            }
        });
    }

    private async waitForPacing(startedAt: number, signal: AbortSignal) {
        const remaining = this.pacingMs - (Date.now() - startedAt);
        if (remaining <= 0 || signal.aborted) return;
        await new Promise<void>((resolve) => {
            const done = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", done);
                resolve();
            };
            const timer = setTimeout(done, remaining);
            signal.addEventListener("abort", done, { once: true });
        });
    }

    public async resolveUserInfo(
        identifier: string,
    ): Promise<{ userId: string; username: string }> {
        const trimmed = identifier.trim();
        if (!USERNAME_PATTERN.test(trimmed) && !ULID_PATTERN.test(trimmed))
            throw new HttpException(
                "Invalid RetroAchievements username.",
                HttpStatus.BAD_REQUEST,
            );

        let data: unknown;
        try {
            data = await this.request("API_GetUserProfile.php", {
                u: trimmed,
            });
        } catch (error) {
            if (error instanceof ProviderSyncError) {
                if (error.status === 404 || error.status === 422)
                    throw new HttpException(
                        "User not found on RetroAchievements.",
                        HttpStatus.BAD_REQUEST,
                    );
                throw new HttpException(
                    error.outcome === "unavailable"
                        ? "RetroAchievements is unavailable."
                        : "Failed to fetch RetroAchievements user info.",
                    HttpStatus.SERVICE_UNAVAILABLE,
                );
            }
            throw error;
        }
        if (
            !isRecord(data) ||
            typeof data.User !== "string" ||
            data.User.trim() === "" ||
            typeof data.ULID !== "string" ||
            data.ULID.trim() === ""
        )
            throw new HttpException(
                "User not found on RetroAchievements.",
                HttpStatus.BAD_REQUEST,
            );
        return { userId: data.ULID, username: data.User };
    }

    @PlayerLibrarySnapshot()
    public async getLibrary(
        ulid: string,
    ): Promise<RetroAchievementsProgressEntry[]> {
        const entries: RetroAchievementsProgressEntry[] = [];
        const seen = new Set<number>();
        let offset = 0;
        let expectedTotal: number | undefined;
        while (true) {
            const data = await this.request<unknown>(
                "API_GetUserCompletionProgress.php",
                { u: ulid, c: LIBRARY_PAGE_SIZE, o: offset },
            );
            const results = isRecord(data) ? data.Results : undefined;
            if (!isRecord(data) || !Array.isArray(results))
                throw incomplete(
                    "Incomplete RetroAchievements library response",
                );
            const total = toNonNegativeInt(data.Total);
            if (
                total === undefined ||
                (expectedTotal !== undefined && total !== expectedTotal)
            )
                throw incomplete(
                    "Incomplete RetroAchievements library response",
                );
            expectedTotal = total;
            if (results.length === 0) {
                if (offset < total)
                    throw incomplete(
                        "RetroAchievements library pagination made no progress",
                    );
                break;
            }
            for (const raw of results) {
                const entry = parseProgressEntry(raw);
                if (seen.has(entry.gameId)) continue;
                seen.add(entry.gameId);
                if (entry.title.includes(SUBSET_TITLE)) continue;
                if (!RETROACHIEVEMENTS_PLATFORM_IDS[entry.consoleId]) continue;
                entries.push(entry);
            }
            offset += results.length;
            if (offset > total)
                throw incomplete("Invalid RetroAchievements library total");
            if (offset === total) break;
        }
        return entries;
    }

    public async getRecentlyPlayed(ulid: string): Promise<Map<number, Date>> {
        const data = await this.request<unknown>(
            "API_GetUserRecentlyPlayedGames.php",
            { u: ulid, c: RECENT_GAMES_LIMIT },
        );
        if (!Array.isArray(data))
            throw incomplete(
                "Incomplete RetroAchievements recently played response",
            );
        const result = new Map<number, Date>();
        for (const raw of data) {
            if (!isRecord(raw)) continue;
            const gameId = toPositiveInt(raw.GameID);
            const lastPlayed = parseUtcDate(raw.LastPlayed);
            if (gameId !== undefined && lastPlayed)
                result.set(gameId, lastPlayed);
        }
        return result;
    }

    @PlayerLibrarySnapshot()
    public async getGameProgress(
        ulid: string,
        gameId: string | number,
    ): Promise<RetroAchievementsGameProgress> {
        const data = await this.request<unknown>(
            "API_GetGameInfoAndUserProgress.php",
            { u: ulid, g: gameId },
        );
        if (Array.isArray(data)) {
            if (data.length === 0)
                throw new ProviderSyncError(
                    "unsupported",
                    "RetroAchievements game not found",
                );
            throw incomplete(
                "Incomplete RetroAchievements game progress response",
            );
        }
        const game = parseGame(data, gameId, true);
        const playtimeSeconds =
            toNonNegativeNumber(
                isRecord(data) ? data.UserTotalPlaytime : undefined,
            ) ?? 0;
        return { ...game, playtimeSeconds };
    }

    /** Games of a console that have achievements, without subsets, by id. */
    public async getHashedGames(
        consoleId: number,
    ): Promise<RetroAchievementsHashedGame[]> {
        const data = await this.request<unknown>("API_GetGameList.php", {
            i: consoleId,
            f: 1,
            h: 1,
        });
        if (!Array.isArray(data))
            throw incomplete("Incomplete RetroAchievements game list response");
        return data
            .map((raw) => {
                const id = isRecord(raw) ? toPositiveInt(raw.ID) : undefined;
                if (
                    !isRecord(raw) ||
                    id === undefined ||
                    typeof raw.Title !== "string" ||
                    !Array.isArray(raw.Hashes)
                )
                    throw incomplete(
                        "Incomplete RetroAchievements game list response",
                    );
                return {
                    id,
                    title: raw.Title,
                    hashes: raw.Hashes.filter(
                        (hash): hash is string =>
                            typeof hash === "string" && HASH_PATTERN.test(hash),
                    )
                        .map((hash) => hash.toLowerCase())
                        .sort(),
                };
            })
            .filter(
                (game) =>
                    game.hashes.length > 0 &&
                    !game.title.includes(SUBSET_TITLE),
            )
            .sort((a, b) => a.id - b.id);
    }

    public async getGame(
        gameId: string | number,
    ): Promise<RetroAchievementsGame> {
        const data = await this.request<unknown>("API_GetGameExtended.php", {
            i: gameId,
        });
        if (Array.isArray(data)) {
            if (data.length === 0)
                throw new ProviderSyncError(
                    "unsupported",
                    "RetroAchievements game not found",
                );
            throw incomplete("Incomplete RetroAchievements game response");
        }
        return parseGame(data, gameId, false);
    }
}
