import type { CreateUserPlaytimeDto } from "./dto/create-user-playtime.dto";
import { UserPlaytimeSource } from "./playtime.constants";

export interface PlaytimeStreamAliasObservation {
    aliasKey: string;
    platformId: number;
    totalPlaytimeSeconds: number;
    firstPlayedDate?: Date | null;
    lastPlayedDate?: Date | null;
}

export interface PlaytimeStreamObservation {
    streamKey: string;
    gameId: number;
    platformId: number;
    totalPlaytimeSeconds: number;
    firstPlayedDate?: Date | null;
    lastPlayedDate?: Date | null;
    recentPlaytimeSeconds?: number;
    totalPlayCount?: number;
    aliases: PlaytimeStreamAliasObservation[];
}

export interface RawPlaytimeStreamEntry {
    streamKey: string;
    aliasKey?: string;
    gameId: number;
    platformId: number;
    totalPlaytimeSeconds: number;
    firstPlayedDate?: Date | null;
    lastPlayedDate?: Date | null;
    recentPlaytimeSeconds?: number;
    totalPlayCount?: number;
}

export type ImportedUserPlaytime = CreateUserPlaytimeDto & {
    streams?: PlaytimeStreamObservation[];
    noStreamObservation?: boolean;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const time = (date: Date | null | undefined) =>
    date instanceof Date && !Number.isNaN(date.getTime())
        ? date.getTime()
        : null;

const minDate = (...dates: Array<Date | null | undefined>) => {
    const valid = dates.filter((date): date is Date => time(date) != null);
    return valid.length
        ? new Date(Math.min(...valid.map((date) => date.getTime())))
        : null;
};

const maxDate = (...dates: Array<Date | null | undefined>) => {
    const valid = dates.filter((date): date is Date => time(date) != null);
    return valid.length
        ? new Date(Math.max(...valid.map((date) => date.getTime())))
        : null;
};

/** Two provider records look like copies/continuations of the same counter. */
function continuationEvidence(
    a: RawPlaytimeStreamEntry,
    b: RawPlaytimeStreamEntry,
) {
    const aFirst = time(a.firstPlayedDate);
    const bFirst = time(b.firstPlayedDate);
    if (aFirst == null || bFirst == null) return false;
    if (Math.abs(aFirst - bFirst) <= HOUR_MS) return true;
    const aLast = time(a.lastPlayedDate) ?? aFirst;
    const bLast = time(b.lastPlayedDate) ?? bFirst;
    const overlap = Math.min(aLast, bLast) - Math.max(aFirst, bFirst);
    // shortcut: boundary-day overlaps are not continuity; upgrade if providers drop start dates.
    return overlap > DAY_MS;
}

function clearlyIndependent(
    a: RawPlaytimeStreamEntry,
    b: RawPlaytimeStreamEntry,
) {
    const aFirst = time(a.firstPlayedDate);
    const bFirst = time(b.firstPlayedDate);
    if (aFirst == null || bFirst == null) return false;
    return !continuationEvidence(a, b);
}

const sumDefined = (a: number | undefined, b: number | undefined) =>
    a == null && b == undefined ? undefined : (a ?? 0) + (b ?? 0);

const maxDefined = (values: Array<number | undefined>) => {
    const defined = values.filter(
        (value): value is number => value != null && Number.isFinite(value),
    );
    return defined.length ? Math.max(...defined) : undefined;
};

type NormalizedEntry = RawPlaytimeStreamEntry & { aliasKey: string };

function normalizeEntries(rawEntries: RawPlaytimeStreamEntry[]) {
    const map = new Map<string, NormalizedEntry>();
    for (const entry of rawEntries) {
        const aliasKey = entry.aliasKey ?? entry.streamKey;
        const key = `${entry.streamKey}\u0000${entry.platformId}\u0000${aliasKey}`;
        const previous = map.get(key);
        if (!previous) {
            map.set(key, {
                ...entry,
                aliasKey,
                totalPlaytimeSeconds: Math.max(
                    0,
                    Math.floor(Number(entry.totalPlaytimeSeconds) || 0),
                ),
            });
            continue;
        }
        map.set(key, {
            ...previous,
            totalPlaytimeSeconds:
                previous.totalPlaytimeSeconds +
                Math.max(
                    0,
                    Math.floor(Number(entry.totalPlaytimeSeconds) || 0),
                ),
            recentPlaytimeSeconds: sumDefined(
                previous.recentPlaytimeSeconds,
                entry.recentPlaytimeSeconds,
            ),
            totalPlayCount: sumDefined(
                previous.totalPlayCount,
                entry.totalPlayCount,
            ),
            firstPlayedDate: minDate(
                previous.firstPlayedDate,
                entry.firstPlayedDate,
            ),
            lastPlayedDate: maxDate(
                previous.lastPlayedDate,
                entry.lastPlayedDate,
            ),
        });
    }
    return [...map.values()];
}

class UnionFind<T> {
    private readonly parent = new Map<T, T>();
    constructor(items: T[]) {
        for (const item of items) this.parent.set(item, item);
    }
    find(item: T): T {
        const parent = this.parent.get(item)!;
        if (parent === item) return item;
        const root = this.find(parent);
        this.parent.set(item, root);
        return root;
    }
    union(a: T, b: T) {
        const rootA = this.find(a);
        const rootB = this.find(b);
        if (rootA !== rootB) this.parent.set(rootB, rootA);
    }
}

/**
 * Turns provider-level counters into logical streams. A provider identity is
 * one stream; records with dates are merged only when they look like a copied or
 * continued history, otherwise additive histories stay separate.
 */
export function resolvePlaytimeStreams(
    source: UserPlaytimeSource,
    rawEntries: RawPlaytimeStreamEntry[],
): PlaytimeStreamObservation[] {
    const entries = normalizeEntries(rawEntries);
    if (entries.length === 0) return [];

    const streamGroups = Map.groupBy(entries, (entry) => entry.streamKey);
    type Cluster = {
        baseStreamKey: string;
        entries: NormalizedEntry[];
        splitByPlatform: boolean;
    };
    const clusters: Cluster[] = [];

    for (const [baseStreamKey, group] of streamGroups) {
        if (source === UserPlaytimeSource.XBOX || group.length === 1) {
            clusters.push({
                baseStreamKey,
                entries: group,
                splitByPlatform: false,
            });
            continue;
        }
        const union = new UnionFind(group);
        for (let i = 0; i < group.length; i++) {
            for (let j = i + 1; j < group.length; j++) {
                if (!clearlyIndependent(group[i], group[j]))
                    union.union(group[i], group[j]);
            }
        }
        const partitions = Map.groupBy(group, (entry) => union.find(entry));
        const split = partitions.size > 1;
        for (const partition of partitions.values()) {
            clusters.push({
                baseStreamKey,
                entries: partition,
                splitByPlatform: split,
            });
        }
    }

    // Different provider title ids can still be copies/continuations of one
    // concept across generations (e.g. PS4/PS5). Dated evidence merges them.
    const allEntries = clusters.flatMap((cluster) => cluster.entries);
    const crossUnion = new UnionFind(allEntries);
    for (const cluster of clusters) {
        for (const entry of cluster.entries.slice(1)) {
            crossUnion.union(cluster.entries[0], entry);
        }
    }
    for (let i = 0; i < allEntries.length; i++) {
        for (let j = i + 1; j < allEntries.length; j++) {
            const a = allEntries[i];
            const b = allEntries[j];
            if (a.gameId !== b.gameId) continue;
            if (a.streamKey === b.streamKey) continue;
            if (continuationEvidence(a, b)) crossUnion.union(a, b);
        }
    }
    const mergedClusters = new Map<NormalizedEntry, NormalizedEntry[]>();
    for (const cluster of clusters) {
        for (const entry of cluster.entries) {
            const root = crossUnion.find(entry);
            const merged = mergedClusters.get(root) ?? [];
            merged.push(entry);
            mergedClusters.set(root, merged);
        }
    }

    const splitBaseKeys = new Set(
        clusters
            .filter((cluster) => cluster.splitByPlatform)
            .map((cluster) => cluster.baseStreamKey),
    );
    const streams: PlaytimeStreamObservation[] = [];
    for (const groupEntries of mergedClusters.values()) {
        const baseKeys = [
            ...new Set(groupEntries.map((entry) => entry.streamKey)),
        ].sort();
        const baseStreamKey = baseKeys[0];
        const platforms = new Set(
            groupEntries.map((entry) => entry.platformId),
        );
        let streamKey = baseStreamKey;
        if (baseKeys.length === 1 && splitBaseKeys.has(baseStreamKey)) {
            streamKey = `${baseStreamKey}@${[...platforms].sort((a, b) => a - b).join(",")}`;
        }

        const aliasKeyCounts = new Map<string, number>();
        for (const entry of groupEntries) {
            aliasKeyCounts.set(
                entry.aliasKey,
                (aliasKeyCounts.get(entry.aliasKey) ?? 0) + 1,
            );
        }
        const aliases: PlaytimeStreamAliasObservation[] = groupEntries.map(
            (entry) => ({
                aliasKey:
                    (aliasKeyCounts.get(entry.aliasKey) ?? 0) > 1
                        ? `${entry.aliasKey}@${entry.platformId}`
                        : entry.aliasKey,
                platformId: entry.platformId,
                totalPlaytimeSeconds: entry.totalPlaytimeSeconds,
                firstPlayedDate: entry.firstPlayedDate ?? null,
                lastPlayedDate: entry.lastPlayedDate ?? null,
            }),
        );

        let canonical = aliases[0];
        for (const alias of aliases.slice(1)) {
            const canonicalTime = time(canonical.lastPlayedDate);
            const aliasTime = time(alias.lastPlayedDate);
            if (
                aliasTime != null &&
                (canonicalTime == null || aliasTime >= canonicalTime)
            )
                canonical = alias;
        }

        streams.push({
            streamKey,
            gameId: groupEntries[0].gameId,
            platformId: canonical.platformId,
            totalPlaytimeSeconds: Math.max(
                ...aliases.map((alias) => alias.totalPlaytimeSeconds),
            ),
            firstPlayedDate: minDate(
                ...aliases.map((alias) => alias.firstPlayedDate),
            ),
            lastPlayedDate: maxDate(
                ...aliases.map((alias) => alias.lastPlayedDate),
            ),
            recentPlaytimeSeconds: maxDefined(
                groupEntries.map((entry) => entry.recentPlaytimeSeconds),
            ),
            totalPlayCount: maxDefined(
                groupEntries.map((entry) => entry.totalPlayCount),
            ),
            aliases,
        });
    }
    return streams;
}
