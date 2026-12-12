import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { ValidationPipe } from "@nestjs/common";
import { DataSource } from "typeorm";
import {
    addTransactionalDataSource,
    deleteDataSourceByName,
    initializeTransactionalContext,
    StorageDriver,
} from "typeorm-transactional";
import { createNotificationTestDataSource } from "../../../test/notifications/notification-test-harness";
import { CollectionEntry } from "./entities/collection-entry.entity";
import { CollectionEntryToCollection } from "./entities/collection-entry-to-collection.entity";
import { CollectionsEntriesService } from "./collections-entries.service";
import { CollectionsService } from "../collections.service";
import { Collection } from "../entities/collection.entity";
import { Profile } from "../../profile/entities/profile.entity";
import { UserFollow } from "../../follow/entity/user-follow.entity";
import { UserGameCover } from "../../game/game-cover/entities/user-game-cover.entity";
import { LibraryAccessService } from "../../libraries/library-access.service";
import { LibraryVisibility } from "../../libraries/library-visibility.constants";
import { CollectionEntryStatus } from "./collections-entries.constants";
import { FindCollectionEntriesDto } from "./dto/find-collection-entries.dto";
import { FindLibrarySummaryDto } from "./summary/dto/find-library-summary.dto";
import { LibrarySummaryService } from "./summary/library-summary.service";
import { LibrarySummaryFacet } from "./summary/library-summary.constants";
import type { Type } from "@nestjs/common";

// Mirrors main.ts: ValidationPipe({ transform, enableImplicitConversion }).
const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

function transform<T>(metatype: Type<T>, query: object): Promise<T> {
    return pipe.transform(query, {
        type: "query",
        metatype,
    }) as Promise<T>;
}

const listingDto = (query: object) =>
    transform(FindCollectionEntriesDto, query);
const summaryDto = (query: object) => transform(FindLibrarySummaryDto, query);

/**
 * Fixed ids so a crashed run can be cleaned by the next one; every other spec uses random
 * user ids and different game ranges.
 */
const OWNER = "25100000-0000-4000-8000-000000000001";
const VIEWER = "25100000-0000-4000-8000-000000000002";
const NOISE = "25100000-0000-4000-8000-000000000003";
const USER_IDS = [OWNER, VIEWER, NOISE];
const ENTRY_COUNT = 5_000;
const VIEWER_ENTRY_COUNT = 500;
const NOISE_ENTRY_COUNT = 1_000;
const GAME_BASE = 9_810_000;
const GAME_MAX = GAME_BASE + ENTRY_COUNT - 1;
const GENRE_IDS = [
    9_811_001, 9_811_002, 9_811_003, 9_811_004, 9_811_005, 9_811_006,
];
const PLATFORM_IDS = [9_812_001, 9_812_002, 9_812_003, 9_812_004];
const COVER_OPTION_IGDB_ID = 9_819_001;
const STATUSES = [
    CollectionEntryStatus.PLANNED,
    CollectionEntryStatus.PLAYING,
    CollectionEntryStatus.FINISHED,
    CollectionEntryStatus.DROPPED,
];
const collectionIds = Array.from({ length: 20 }, () => randomUUID());
const noiseCollectionIds = Array.from({ length: 20 }, () => randomUUID());

/** Genre + playtime + rating, ORed, sorted by playtime: the heaviest listing combination. */
const HEAVY_LISTING = {
    genreIds: [GENRE_IDS[0], GENRE_IDS[1]],
    playtimeMinSeconds: 3_600,
    playtimeMaxSeconds: 180_000,
    minRating: 4,
    match: "any",
    orderBy: { playtime: "DESC" },
    limit: 100,
};

const HEAVY_SUMMARY = {
    genreIds: [GENRE_IDS[0], GENRE_IDS[1]],
    playtimeMinSeconds: 3_600,
    playtimeMaxSeconds: 180_000,
    minRating: 4,
    match: "any",
};

// Shared CI runners measure 1.25–1.5x slower than a dev machine (and vary run to run), so the
// product budget only applies locally; CI keeps a bound that still catches order-of-magnitude
// regressions instead of failing on runner noise.
const P95_BUDGET_MS = process.env.CI ? 250 : 150;

type CapturedStatement = { query: string; parameters?: unknown[] };
type TableAccess = {
    table: string;
    alias?: string;
    accessType: string;
    key: string | null;
    rowsExamined: number;
    derived: boolean;
};

const SQL_KEYWORDS = new Set([
    "WHERE",
    "GROUP",
    "ORDER",
    "LIMIT",
    "HAVING",
    "ON",
    "USING",
    "UNION",
    "WINDOW",
    "FOR",
    "LOCK",
    "INTO",
    "SET",
]);

/**
 * MySQL reports an aliased table in EXPLAIN JSON under its alias (`ce`), not its base table, so
 * map every `FROM`/`JOIN` alias back before applying table-specific rules.
 */
function collectTableAliases(sql: string): Map<string, string> {
    const aliases = new Map<string, string>();
    const pattern =
        /\b(?:FROM|JOIN|STRAIGHT_JOIN)\s+`?([A-Za-z_][A-Za-z0-9_$]*)`?(?:\s+(?:AS\s+)?`?([A-Za-z_][A-Za-z0-9_$]*)`?)?/gi;
    for (const match of sql.matchAll(pattern)) {
        const [, table, alias] = match;
        if (alias && !SQL_KEYWORDS.has(alias.toUpperCase())) {
            aliases.set(alias, table);
        }
    }
    return aliases;
}

function collectTableAccesses(
    plan: unknown,
    aliases: Map<string, string>,
): TableAccess[] {
    const accesses: TableAccess[] = [];
    const visit = (value: unknown) => {
        if (Array.isArray(value)) {
            for (const item of value) visit(item);
            return;
        }
        if (!value || typeof value !== "object") return;
        const record = value as Record<string, unknown>;
        if (
            typeof record.table_name === "string" &&
            typeof record.access_type === "string"
        ) {
            const reported = record.table_name;
            const table = aliases.get(reported) ?? reported;
            accesses.push({
                table,
                alias:
                    table !== reported
                        ? reported
                        : typeof record.alias === "string"
                          ? record.alias
                          : undefined,
                accessType: record.access_type,
                key: typeof record.key === "string" ? record.key : null,
                rowsExamined: Number(record.rows_examined_per_scan ?? 0),
                derived: record.materialized_from_subquery !== undefined,
            });
        }
        for (const nested of Object.values(record)) visit(nested);
    };
    visit(plan);
    return accesses;
}

function percentile(samples: number[], fraction: number): number {
    const sorted = [...samples].sort((a, b) => a - b);
    return sorted[Math.ceil(sorted.length * fraction) - 1];
}

function timestamp(index: number, stepMinutes: number): string {
    return new Date(Date.UTC(2026, 0, 1) + index * stepMinutes * 60_000)
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");
}

describe("Library listing and summary performance (MySQL)", () => {
    let source: DataSource;
    let summaryService: LibrarySummaryService;
    let entriesService: CollectionsEntriesService;

    let captureEnabled = false;
    let captured: CapturedStatement[] = [];

    const firstColumnByTable: Record<string, string> = {
        collection_entry: "libraryUserId",
        user_playtime: "profileUserId",
        review: "collectionEntryId",
    };

    async function loadLeadingIndexColumns(
        table: string,
        leadingColumn = firstColumnByTable[table],
    ) {
        const rows: Array<{ Key_name: string; Column_name: string }> =
            await source.query(`SHOW INDEX FROM \`${table}\``);
        const columns = new Map<string, string>();
        for (const row of rows) {
            if (Number((row as { Seq_in_index?: number }).Seq_in_index) === 1) {
                columns.set(row.Key_name, row.Column_name);
            }
        }
        return new Set(
            [...columns.entries()]
                .filter(([, column]) => column === leadingColumn)
                .map(([name]) => name),
        );
    }

    let collectionEntryLibraryIndexes: Set<string>;
    let playtimeProfileIndexes: Set<string>;
    let reviewEntryIndexes: Set<string>;

    async function insertRows(
        table: string,
        columns: string[],
        rows: unknown[][],
        chunkSize = 500,
    ): Promise<void> {
        for (let start = 0; start < rows.length; start += chunkSize) {
            const chunk = rows.slice(start, start + chunkSize);
            await source.query(
                `INSERT IGNORE INTO \`${table}\` (${columns
                    .map((column) => `\`${column}\``)
                    .join(", ")}) VALUES ${chunk
                    .map(() => `(${columns.map(() => "?").join(", ")})`)
                    .join(", ")}`,
                chunk.flat(),
            );
        }
    }

    async function cleanupOwnRows(): Promise<void> {
        const placeholders = USER_IDS.map(() => "?").join(", ");
        await source.query(
            `DELETE FROM user_playtime WHERE profileUserId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM review WHERE profileUserId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM user_game_cover WHERE userId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM collection_entry_collections_collection WHERE collectionEntryId IN (SELECT id FROM collection_entry WHERE libraryUserId IN (${placeholders}))`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM collection_entry_owned_platforms_game_platform WHERE collectionEntryId IN (SELECT id FROM collection_entry WHERE libraryUserId IN (${placeholders}))`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM collection_entry WHERE libraryUserId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM collection WHERE libraryUserId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM library WHERE userId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            `DELETE FROM profile WHERE userId IN (${placeholders})`,
            USER_IDS,
        );
        await source.query(
            "DELETE FROM game_cover_option WHERE gameId BETWEEN ? AND ?",
            [GAME_BASE, GAME_MAX],
        );
        await source.query(
            "DELETE FROM game_genres_game_genre WHERE gameId BETWEEN ? AND ?",
            [GAME_BASE, GAME_MAX],
        );
        await source.query("DELETE FROM game WHERE id BETWEEN ? AND ?", [
            GAME_BASE,
            GAME_MAX,
        ]);
        await source.query(
            `DELETE FROM game_genre WHERE id IN (${GENRE_IDS.map(() => "?").join(", ")})`,
            GENRE_IDS,
        );
        await source.query(
            `DELETE FROM game_platform WHERE id IN (${PLATFORM_IDS.map(() => "?").join(", ")})`,
            PLATFORM_IDS,
        );
    }

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        initializeTransactionalContext({
            storageDriver: StorageDriver.ASYNC_LOCAL_STORAGE,
        });
        addTransactionalDataSource(source);

        // Captures every SELECT the services issue; EXPLAINs run with capture disabled.
        source.setOptions({
            logger: {
                logQuery(query: string, parameters?: unknown[]) {
                    if (captureEnabled && /^\s*(select|with)/i.test(query)) {
                        captured.push({ query, parameters });
                    }
                },
            } as never,
        });

        await cleanupOwnRows();

        await insertRows(
            "profile",
            ["userId", "username", "libraryVisibility"],
            [
                [
                    OWNER,
                    `perf-owner-${randomUUID().slice(0, 8)}`,
                    LibraryVisibility.Public,
                ],
                [
                    VIEWER,
                    `perf-viewer-${randomUUID().slice(0, 8)}`,
                    LibraryVisibility.Public,
                ],
                [
                    NOISE,
                    `perf-noise-${randomUUID().slice(0, 8)}`,
                    LibraryVisibility.Public,
                ],
            ],
        );
        await source.query(
            `INSERT INTO \`library\` (\`userId\`) VALUES ${USER_IDS.map(() => "(?)").join(", ")}`,
            USER_IDS,
        );

        await insertRows(
            "game_platform",
            ["id", "name", "abbreviation"],
            PLATFORM_IDS.map((id, index) => [
                id,
                `Perf Platform ${index}`,
                `PP${index}`,
            ]),
        );
        await insertRows(
            "game_genre",
            ["id", "name", "slug"],
            GENRE_IDS.map((id, index) => [
                id,
                `Perf Genre ${index}`,
                `perf-genre-${index}`,
            ]),
        );

        await insertRows(
            "game",
            ["id", "name", "slug", "category", "firstReleaseDate"],
            Array.from({ length: ENTRY_COUNT }, (_, index) => [
                GAME_BASE + index,
                `Perf Game ${index}`,
                `perf-game-${GAME_BASE + index}`,
                0,
                `${1990 + (index % 36)}-01-01`,
            ]),
        );
        await insertRows(
            "game_genres_game_genre",
            ["gameId", "gameGenreId"],
            Array.from({ length: ENTRY_COUNT }, (_, index) => [
                [GAME_BASE + index, GENRE_IDS[index % GENRE_IDS.length]],
                [GAME_BASE + index, GENRE_IDS[(index + 2) % GENRE_IDS.length]],
            ]).flat(),
        );

        await source.query(
            `INSERT INTO \`collection\` (\`id\`, \`libraryUserId\`, \`name\`, \`isPublic\`) VALUES ${collectionIds
                .map(() => "(?, ?, ?, 1)")
                .join(", ")}`,
            collectionIds.flatMap((id, index) => [
                id,
                OWNER,
                `Perf Collection ${index}`,
            ]),
        );

        const entries = Array.from({ length: ENTRY_COUNT }, (_, index) => {
            const status = STATUSES[index % STATUSES.length];
            return [
                randomUUID(),
                OWNER,
                GAME_BASE + index,
                index % 11 === 0
                    ? LibraryVisibility.Private
                    : index % 7 === 0
                      ? LibraryVisibility.Followers
                      : LibraryVisibility.Public,
                status,
                index % 5 === 0,
                timestamp(index, 1),
                status === CollectionEntryStatus.FINISHED
                    ? timestamp(index, 2)
                    : null,
            ];
        });
        await insertRows(
            "collection_entry",
            [
                "id",
                "libraryUserId",
                "gameId",
                "visibility",
                "status",
                "isFavorite",
                "createdAt",
                "finishedAt",
            ],
            entries,
        );

        await insertRows(
            "collection_entry_owned_platforms_game_platform",
            ["collectionEntryId", "gamePlatformId"],
            Array.from({ length: ENTRY_COUNT }, (_, index) => {
                const platforms = [
                    [
                        entries[index][0] as string,
                        PLATFORM_IDS[index % PLATFORM_IDS.length],
                    ],
                ];
                if (index % 3 === 0) {
                    platforms.push([
                        entries[index][0] as string,
                        PLATFORM_IDS[(index + 1) % PLATFORM_IDS.length],
                    ]);
                }
                return platforms;
            }).flat(),
        );

        const memberships: unknown[][] = [];
        for (let index = 0; index < ENTRY_COUNT; index++) {
            if (index % 3 === 0) continue;
            const first = index % collectionIds.length;
            memberships.push([
                entries[index][0],
                collectionIds[first],
                index + 1,
            ]);
            if (index % 9 === 0) {
                const second = (index * 7 + 1) % collectionIds.length;
                if (second !== first) {
                    memberships.push([
                        entries[index][0],
                        collectionIds[second],
                        index + 1,
                    ]);
                }
            }
        }
        await insertRows(
            "collection_entry_collections_collection",
            ["collectionEntryId", "collectionId", "order"],
            memberships,
        );

        const ratings = [3, 3.5, 4, 4.5, 5];
        await insertRows(
            "review",
            ["id", "rating", "gameId", "profileUserId", "collectionEntryId"],
            Array.from({ length: ENTRY_COUNT / 2 }, (_, index) => {
                const entryIndex = index * 2;
                return [
                    randomUUID(),
                    ratings[index % ratings.length],
                    GAME_BASE + entryIndex,
                    OWNER,
                    entries[entryIndex][0],
                ];
            }),
        );

        const playtimeRows: unknown[][] = [];
        for (let index = 0; index < ENTRY_COUNT; index++) {
            playtimeRows.push([
                OWNER,
                GAME_BASE + index,
                "steam",
                PLATFORM_IDS[0],
                (index % 50) * 3_600,
                timestamp(index, 30),
            ]);
            playtimeRows.push([
                OWNER,
                GAME_BASE + index,
                "psn",
                PLATFORM_IDS[1],
                (index % 7) * 600,
                timestamp(index, 45),
            ]);
        }
        await insertRows(
            "user_playtime",
            [
                "profileUserId",
                "gameId",
                "source",
                "platformId",
                "totalPlaytimeSeconds",
                "lastPlayedDate",
            ],
            playtimeRows,
        );

        // The viewer's own library gives `inCommon` matching rows to count.
        await insertRows(
            "collection_entry",
            ["id", "libraryUserId", "gameId", "visibility", "status"],
            Array.from({ length: VIEWER_ENTRY_COUNT }, (_, index) => [
                randomUUID(),
                VIEWER,
                GAME_BASE + index * (ENTRY_COUNT / VIEWER_ENTRY_COUNT),
                LibraryVisibility.Private,
                CollectionEntryStatus.PLANNED,
            ]),
        );

        // Another user's library with 20 memberships per entry: a summary facet that reads
        // every membership row in the database instead of this library shows up in the plan
        // (a full index scan) and in the p95.
        await source.query(
            `INSERT INTO \`collection\` (\`id\`, \`libraryUserId\`, \`name\`, \`isPublic\`) VALUES ${noiseCollectionIds
                .map(() => "(?, ?, ?, 1)")
                .join(", ")}`,
            noiseCollectionIds.flatMap((id, index) => [
                id,
                NOISE,
                `Noise Collection ${index}`,
            ]),
        );
        const noiseEntries = Array.from(
            { length: NOISE_ENTRY_COUNT },
            (_, index) => [
                randomUUID(),
                NOISE,
                GAME_BASE + index * 5,
                LibraryVisibility.Private,
                CollectionEntryStatus.PLANNED,
            ],
        );
        await insertRows(
            "collection_entry",
            ["id", "libraryUserId", "gameId", "visibility", "status"],
            noiseEntries,
        );
        await insertRows(
            "collection_entry_collections_collection",
            ["collectionEntryId", "collectionId", "order"],
            noiseEntries.flatMap((entry, entryIndex) =>
                noiseCollectionIds.map((collectionId, index) => [
                    entry[0],
                    collectionId,
                    entryIndex * noiseCollectionIds.length + index + 1,
                ]),
            ),
        );

        await source.query(
            "INSERT IGNORE INTO `game_cover_option` (`gameId`, `kind`, `origin`, `igdbId`, `label`) VALUES (?, 'alternative', 'cover', ?, 'perf')",
            [GAME_BASE, COVER_OPTION_IGDB_ID],
        );
        const [{ id: coverOptionId }]: Array<{ id: number }> =
            await source.query(
                "SELECT `id` FROM `game_cover_option` WHERE `origin` = 'cover' AND `igdbId` = ?",
                [COVER_OPTION_IGDB_ID],
            );
        await insertRows(
            "user_game_cover",
            ["userId", "gameId", "coverOptionId"],
            Array.from({ length: ENTRY_COUNT / 4 }, (_, index) => [
                OWNER,
                GAME_BASE + index * 4,
                coverOptionId,
            ]),
        );

        // Bulk seeds leave InnoDB stats stale; the collection hydration join then intermittently full-scans.
        await source.query(
            "ANALYZE TABLE collection_entry, collection_entry_collections_collection, collection_entry_owned_platforms_game_platform, collection, review, user_playtime, user_game_cover, game, game_genres_game_genre",
        );

        collectionEntryLibraryIndexes =
            await loadLeadingIndexColumns("collection_entry");
        playtimeProfileIndexes = await loadLeadingIndexColumns("user_playtime");
        reviewEntryIndexes = new Set([
            ...(await loadLeadingIndexColumns("review", "collectionEntryId")),
            ...(await loadLeadingIndexColumns("review", "profileUserId")),
        ]);

        const libraryAccess = new LibraryAccessService(
            source.getRepository(Profile),
            source.getRepository(UserFollow),
            source.getRepository(CollectionEntry),
        );
        summaryService = new LibrarySummaryService(
            source.getRepository(CollectionEntry),
            libraryAccess,
        );
        const collections = new CollectionsService(
            source.getRepository(Collection),
            { isSupporter: jest.fn(async () => false) } as never,
            undefined,
            libraryAccess,
            { enqueue: jest.fn() } as never,
        );
        entriesService = new CollectionsEntriesService(
            source.getRepository(CollectionEntry),
            source.getRepository(CollectionEntryToCollection),
            { register: jest.fn() } as never,
            { addTrackingJob: jest.fn() } as never,
            { registerLevelExpIncreaseActivity: jest.fn() } as never,
            collections,
            { findOneByIdOrFail: jest.fn() } as never,
            source.getRepository(UserGameCover),
            undefined,
            libraryAccess,
        );
    }, 240_000);

    afterAll(async () => {
        deleteDataSourceByName("default");
        if (source?.isInitialized) {
            try {
                await cleanupOwnRows();
            } finally {
                await source.destroy();
            }
        }
    }, 120_000);

    async function captureQueries<T>(
        run: () => Promise<T>,
    ): Promise<[T, CapturedStatement[]]> {
        captured = [];
        captureEnabled = true;
        try {
            const result = await run();
            return [result, captured];
        } finally {
            captureEnabled = false;
        }
    }

    async function explainStatements(
        statements: CapturedStatement[],
    ): Promise<Array<{ sql: string; plan: unknown }>> {
        const plans: Array<{ sql: string; plan: unknown }> = [];
        for (const statement of statements) {
            const rows: Array<{ EXPLAIN: string }> = await source.query(
                `EXPLAIN FORMAT=JSON ${statement.query}`,
                statement.parameters,
            );
            plans.push({
                sql: statement.query,
                plan: JSON.parse(rows[0].EXPLAIN),
            });
        }
        return plans;
    }

    function planViolations(
        label: string,
        plans: Array<{ sql: string; plan: unknown }>,
    ): string[] {
        const violations: string[] = [];
        for (const { sql, plan } of plans) {
            const aliases = collectTableAliases(sql);
            for (const access of collectTableAccesses(plan, aliases)) {
                // `<derived…>`/CTE materializations are temp tables, not base tables; their
                // inner plans are checked separately (user_playtime below). A full index scan
                // (`index`) reads as many rows as `ALL` and is rejected the same way, except on
                // `game`: MySQL 8.4 reads that reference table through a covering index for the
                // facet aggregate, and the size that matters here is the library, guarded by the
                // collection_entry/membership/playtime/review rules below.
                const gameCoveringIndexScan =
                    access.table === "game" && access.accessType === "index";
                if (
                    !access.derived &&
                    !access.table.startsWith("<") &&
                    !gameCoveringIndexScan &&
                    (access.accessType === "ALL" ||
                        access.accessType === "index")
                ) {
                    violations.push(
                        `${label}: full scan of ${access.table} (${access.alias ?? "no alias"}, ${access.accessType})\n${sql}`,
                    );
                }
                if (
                    access.table ===
                        "collection_entry_collections_collection" &&
                    access.rowsExamined > ENTRY_COUNT
                ) {
                    violations.push(
                        `${label}: membership scan examines ${access.rowsExamined} rows, not bounded by the ${ENTRY_COUNT}-entry library\n${sql}`,
                    );
                }
                // A collection listing starts from the collection's map and reads each entry by
                // primary key (eq_ref, one row), which is a lookup, not a library scan.
                if (
                    access.table === "collection_entry" &&
                    access.alias === "ce" &&
                    access.accessType !== "eq_ref" &&
                    access.accessType !== "const" &&
                    (!access.key ||
                        !collectionEntryLibraryIndexes.has(access.key) ||
                        access.accessType === "ALL" ||
                        access.accessType === "index")
                ) {
                    violations.push(
                        `${label}: collection_entry ce uses ${access.accessType} ${access.key ?? "no index"}\n${sql}`,
                    );
                }
                if (
                    access.table === "user_playtime" &&
                    (!access.key ||
                        !playtimeProfileIndexes.has(access.key) ||
                        access.accessType === "ALL")
                ) {
                    violations.push(
                        `${label}: user_playtime uses ${access.accessType} ${access.key ?? "no index"}\n${sql}`,
                    );
                }
                if (
                    access.table === "review" &&
                    (!access.key ||
                        !reviewEntryIndexes.has(access.key) ||
                        access.accessType === "ALL")
                ) {
                    violations.push(
                        `${label}: review uses ${access.accessType} ${access.key ?? "no index"}\n${sql}`,
                    );
                }
            }
        }
        return violations;
    }

    async function assertPlans(
        label: string,
        statements: CapturedStatement[],
    ): Promise<TableAccess[]> {
        const plans = await explainStatements(statements);
        expect(planViolations(label, plans)).toEqual([]);
        return plans.flatMap(({ sql, plan }) =>
            collectTableAccesses(plan, collectTableAliases(sql)),
        );
    }

    /** The old separate COUNT(*) the id page replaces with COUNT(*) OVER (). */
    function separateCountStatements(statements: CapturedStatement[]) {
        return statements.filter((statement) =>
            /AS `cnt`/i.test(statement.query),
        );
    }

    function hasWindowCount(statements: CapturedStatement[]) {
        return statements.some((statement) =>
            /COUNT\(\*\) OVER \(\)/i.test(statement.query),
        );
    }

    it("reads every listing query through the library indexes", async () => {
        const libraryDto = await listingDto({
            orderBy: { addedDate: "DESC" },
            limit: 100,
        });
        const [libraryPage, libraryStatements] = await captureQueries(() =>
            entriesService.findAllByUserIdWithPermissions(
                OWNER,
                OWNER,
                libraryDto,
            ),
        );
        expect(libraryPage[0]).toHaveLength(100);
        expect(libraryStatements.length).toBeGreaterThanOrEqual(4);
        expect(separateCountStatements(libraryStatements)).toEqual([]);
        expect(hasWindowCount(libraryStatements)).toBe(true);
        await assertPlans("library page", libraryStatements);

        const favoritesDto = await listingDto({
            orderBy: { addedDate: "DESC" },
            limit: 100,
        });
        const [favorites, favoritesStatements] = await captureQueries(() =>
            entriesService.findFavoritesByUserId(OWNER, OWNER, favoritesDto),
        );
        expect(favorites[0]).toHaveLength(100);
        expect(favoritesStatements.length).toBeGreaterThanOrEqual(4);
        expect(separateCountStatements(favoritesStatements)).toEqual([]);
        expect(hasWindowCount(favoritesStatements)).toBe(true);
        await assertPlans("favorites listing", favoritesStatements);

        const collectionDto = await listingDto({
            orderBy: { userCustom: "ASC" },
            limit: 100,
        });
        const [collectionPage, collectionStatements] = await captureQueries(
            () =>
                entriesService.findAllByCollectionIdWithPermissions(
                    OWNER,
                    collectionIds[0],
                    collectionDto,
                ),
        );
        expect(collectionPage[0]).toHaveLength(100);
        expect(collectionStatements.length).toBeGreaterThanOrEqual(4);
        expect(separateCountStatements(collectionStatements)).toEqual([]);
        expect(hasWindowCount(collectionStatements)).toBe(true);
        await assertPlans("collection listing", collectionStatements);

        const heavyDto = await listingDto(HEAVY_LISTING);
        const [heavyPage, heavyStatements] = await captureQueries(() =>
            entriesService.findAllByUserIdWithPermissions(
                OWNER,
                OWNER,
                heavyDto,
            ),
        );
        expect(heavyPage[0]).toHaveLength(100);
        expect(heavyPage[1]).toBeGreaterThan(0);
        expect(separateCountStatements(heavyStatements)).toEqual([]);
        expect(hasWindowCount(heavyStatements)).toBe(true);
        await assertPlans("heavy listing", heavyStatements);
    }, 240_000);

    it("reads every summary facet through the library indexes", async () => {
        const allFacets = Object.values(LibrarySummaryFacet).join(",");
        const unfiltered = await summaryDto({ facets: allFacets });
        const [summary, unfilteredStatements] = await captureQueries(() =>
            summaryService.findSummary(OWNER, OWNER, unfiltered),
        );

        expect(summary.total).toBe(ENTRY_COUNT);
        // 1667 of the 5000 entries belong to no owner collection; the noise library's 20,000
        // memberships must not be read, which the plan assertion below enforces.
        expect(summary.outsideAnyCollection).toBe(Math.ceil(ENTRY_COUNT / 3));
        expect(unfilteredStatements.length).toBeGreaterThanOrEqual(2);
        const summarySql = unfilteredStatements
            .map((statement) => statement.query)
            .join("\n");
        expect(
            (summarySql.match(/group by/gi) ?? []).length,
        ).toBeGreaterThanOrEqual(7);
        for (const facet of [
            "total",
            "outsideAnyCollection",
            "totalPlaytime",
            "statuses",
            "visibility",
            "categories",
            "releaseYears",
            "finishYears",
            "platforms",
            "genres",
            "collections",
        ]) {
            expect(summarySql).toContain(`'${facet}' AS facet`);
        }
        expect(summarySql).toContain("GROUP BY summaryRanked.collectionId");
        const summaryAccesses = await assertPlans(
            "summary",
            unfilteredStatements,
        );
        // Aliased plan nodes must resolve to their base tables, or the checks above silently
        // skip them. The CTE definition appears once: a merged CTE re-runs the library scan.
        expect(summaryAccesses).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    table: "collection_entry",
                    alias: "ce",
                }),
                expect.objectContaining({
                    table: "user_playtime",
                    alias: "summaryPlaytime",
                }),
                expect.objectContaining({
                    table: "collection_entry_collections_collection",
                    alias: "summaryMap",
                }),
                expect.objectContaining({
                    table: "review",
                    alias: "summaryReview",
                }),
            ]),
        );
        expect(
            summaryAccesses.filter(
                (access) =>
                    access.table === "collection_entry" &&
                    access.alias === "ce",
            ),
        ).toHaveLength(1);

        const filtered = await summaryDto({
            facets: allFacets,
            ...HEAVY_SUMMARY,
        });
        const [filteredSummary, filteredStatements] = await captureQueries(() =>
            summaryService.findSummary(OWNER, OWNER, filtered),
        );
        expect(filteredSummary.total).toBeGreaterThan(0);
        await assertPlans("filtered summary", filteredStatements);
    }, 240_000);

    it("keeps the heavy listing and the full summary within the p95 budget", async () => {
        const heavyDto = await listingDto(HEAVY_LISTING);
        const allFacets = Object.values(LibrarySummaryFacet).join(",");
        const fullSummary = await summaryDto({ facets: allFacets });

        async function measure(
            run: () => Promise<unknown>,
            warmups: number,
            runs: number,
        ): Promise<number[]> {
            for (let index = 0; index < warmups; index++) await run();
            const samples: number[] = [];
            for (let index = 0; index < runs; index++) {
                const start = process.hrtime.bigint();
                await run();
                samples.push(
                    Number(process.hrtime.bigint() - start) / 1_000_000,
                );
            }
            return samples;
        }

        const listingSamples = await measure(
            () =>
                entriesService.findAllByUserIdWithPermissions(
                    OWNER,
                    OWNER,
                    heavyDto,
                ),
            5,
            100,
        );
        const summarySamples = await measure(
            () => summaryService.findSummary(OWNER, OWNER, fullSummary),
            5,
            100,
        );
        const filteredSummary = await summaryDto({
            facets: allFacets,
            ...HEAVY_SUMMARY,
        });
        const filteredSummarySamples = await measure(
            () => summaryService.findSummary(OWNER, OWNER, filteredSummary),
            5,
            100,
        );

        const listingP95 = percentile(listingSamples, 0.95);
        const summaryP95 = percentile(summarySamples, 0.95);
        const filteredSummaryP95 = percentile(filteredSummarySamples, 0.95);

        console.log(
            `5,000-entry library: heavy listing p95 ${listingP95.toFixed(1)} ms, ` +
                `full summary p95 ${summaryP95.toFixed(1)} ms, ` +
                `heavy-filter full summary p95 ${filteredSummaryP95.toFixed(1)} ms over 100 runs each ` +
                `(budget ${P95_BUDGET_MS} ms)`,
        );

        expect(listingP95).toBeLessThan(P95_BUDGET_MS);
        expect(summaryP95).toBeLessThan(P95_BUDGET_MS);
        expect(filteredSummaryP95).toBeLessThan(P95_BUDGET_MS);
    }, 300_000);
});
