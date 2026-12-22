import {
    CaptureProcessingStatus,
    CaptureVisibility,
} from "../captures/captures.constants";

export interface FollowingFeedCursor {
    createdAt: string;
    id: string;
}

export interface CaptureFollowingQueryOptions {
    authorIds: string[];
    viewerUserId?: string;
    /** The viewer's own private captures are part of the feed. */
    ownPrivateAllowed: boolean;
    excludeCapturesInPosts: boolean;
    cursor?: FollowingFeedCursor | null;
    limit: number;
}

export interface PostFollowingQueryOptions {
    authorIds: string[];
    cursor?: FollowingFeedCursor | null;
    excludePostId?: string | null;
    gameId?: number;
    limit: number;
}

export interface CaptureFollowingRow {
    id: string;
    profileUserId: string;
    gameId: number | null;
    capturedAt: Date | string | null;
    createdAt: Date | string;
    createdAtCursor: string;
}

export interface PostFollowingRow {
    id: string;
    createdAtCursor: string;
}

type QueryExecutor = (sql: string, params: unknown[]) => Promise<any[]>;

interface Clause {
    sql: string;
    params: unknown[];
}

/** One index prefix to read newest-first: a value for each probe column. */
type Probe = Array<string | number>;

interface ProbeScan {
    table: "capture" | "post";
    index: string;
    /**
     * `=` columns of the index in front of `createdAt`; each has one value per probe.
     * An `IS NULL` column stays out: MySQL already treats it as constant, and sorts when it is listed.
     */
    prefix: string[];
    /** Equality columns taken from the probe, with their JSON_TABLE type. */
    probeColumns: Array<[column: string, type: string]>;
    filters: Clause[];
    /** Extra columns read from the row (`d`), only for the rows that are returned. */
    details?: string;
}

interface ProbeRow {
    probe: number;
    id: string;
    createdAtCursor: string;
}

const TEXT = (length: number) =>
    `VARCHAR(${length}) COLLATE utf8mb4_0900_ai_ci`;
const CURSOR_FORMAT = "'%Y-%m-%d %H:%i:%s.%f'";

/** Newest `limit` rows over all probes, reading at most `perProbe` index rows of each probe. */
export function buildProbeQuery(
    scan: ProbeScan,
    probes: Probe[],
    cursor: FollowingFeedCursor | null,
    perProbe: number,
    limit: number,
): Clause {
    const where: Clause[] = [
        ...scan.probeColumns.map(([column]) => ({
            sql: `t.${column} = probes.${column}`,
            params: [],
        })),
        ...scan.filters,
    ];
    if (cursor) {
        where.push({
            sql: "t.createdAt <= ? AND (t.createdAt < ? OR t.id < ?)",
            params: [cursor.createdAt, cursor.createdAt, cursor.id],
        });
    }
    // The prefix is constant per probe, but MySQL only knows that for literals: without
    // it in ORDER BY, every probe sorts the author's whole history instead of stopping at LIMIT.
    const order = [...scan.prefix, "createdAt", "id"]
        .map((column) => `t.${column} DESC`)
        .join(", ");
    const columns = scan.probeColumns
        .map(([column, type], index) => `${column} ${type} PATH '$[${index}]'`)
        .join(", ");
    const page = `SELECT probes.probe, r.id, r.createdAt
        FROM JSON_TABLE(?, '$[*]' COLUMNS(probe FOR ORDINALITY, ${columns})) AS probes
        CROSS JOIN LATERAL (
            SELECT t.id, t.createdAt
            FROM ${scan.table} t FORCE INDEX (${scan.index})
            WHERE ${where.map((clause) => clause.sql).join(" AND ")}
            ORDER BY ${order}
            LIMIT ?
        ) AS r
        ORDER BY r.createdAt DESC, r.id DESC
        LIMIT ?`;
    return {
        sql: `SELECT page.probe AS probe, page.id AS id,
                DATE_FORMAT(page.createdAt, ${CURSOR_FORMAT}) AS createdAtCursor${scan.details ? `, ${scan.details}` : ""}
            FROM (${page}) AS page
            ${scan.details ? `STRAIGHT_JOIN ${scan.table} d ON d.id = page.id` : ""}
            ORDER BY page.createdAt DESC, page.id DESC`,
        params: [
            JSON.stringify(probes),
            ...where.flatMap((clause) => clause.params),
            perProbe,
            limit,
        ],
    };
}

/** Each pass multiplies the rows read per open probe by this. */
const SAMPLE_GROWTH = 8;

/**
 * Newest `limit` rows over many index prefixes, at a cost that does not depend
 * on how active the authors are. The first pass reads only a few rows of each
 * prefix. A prefix with a sampled row outside the returned page is finished: its
 * remaining rows are older still. Only a prefix whose whole sample was returned
 * can have more rows in the page; there are at most `limit / sample` of them, and
 * the next pass reads a larger sample of just those. So every pass after the
 * first reads at most `limit * SAMPLE_GROWTH` rows.
 *
 * shortcut: an index lookup inside LATERAL cannot seek to the cursor, so a deep
 * page also walks the authors' newer index entries. If one feed grows to several
 * hundred thousand rows in front of a cursor, denormalize the feed per follower.
 */
async function findNewestAcrossProbes<Row extends ProbeRow>(
    query: QueryExecutor,
    scan: ProbeScan,
    probes: Probe[],
    cursor: FollowingFeedCursor | null,
    limit: number,
): Promise<Row[]> {
    if (limit <= 0) return [];
    const finished: Row[] = [];
    let open = probes;
    // One author has at most 4 probes: read the whole page at once. For more, this size
    // measured best; a smaller sample leaves more probes for a second walk.
    let sample =
        probes.length <= 4
            ? limit
            : Math.ceil(limit / (2 * Math.sqrt(probes.length)));
    while (open.length > 0) {
        const { sql, params } = buildProbeQuery(
            scan,
            open,
            cursor,
            sample,
            limit,
        );
        const rows: Row[] = await query(sql, params);
        const returned = new Map<number, number>();
        for (const row of rows) {
            const probe = Number(row.probe);
            returned.set(probe, (returned.get(probe) ?? 0) + 1);
        }
        const isOpen = (probe: number) =>
            sample < limit && returned.get(probe) === sample;
        finished.push(...rows.filter((row) => !isOpen(Number(row.probe))));
        open = open.filter((_, index) => isOpen(index + 1));
        sample = Math.min(sample * SAMPLE_GROWTH, limit);
    }
    return finished
        .sort((left, right) => {
            const key: keyof ProbeRow =
                left.createdAtCursor === right.createdAtCursor
                    ? "id"
                    : "createdAtCursor";
            return left[key] < right[key] ? 1 : -1;
        })
        .slice(0, limit);
}

export function captureFollowingScan(options: CaptureFollowingQueryOptions): {
    scan: ProbeScan;
    probes: Probe[];
} {
    const { viewerUserId, ownPrivateAllowed, excludeCapturesInPosts } = options;
    const inLivePost = excludeCapturesInPosts ? [0] : [0, 1];
    const probe = (authorId: string, visibility: CaptureVisibility): Probe[] =>
        inLivePost.map((live) => [authorId, live, visibility]);
    const probes = [...new Set(options.authorIds)].flatMap((authorId) => [
        ...probe(authorId, CaptureVisibility.PUBLIC),
        ...probe(authorId, CaptureVisibility.FOLLOWERS),
    ]);
    if (ownPrivateAllowed && viewerUserId) {
        probes.push(...probe(viewerUserId, CaptureVisibility.PRIVATE));
    }
    return {
        probes,
        scan: {
            table: "capture",
            index: "IDX_capture_profile_inlive_created",
            prefix: [
                "profileUserId",
                "inLivePost",
                "visibility",
                "processingStatus",
            ],
            probeColumns: [
                ["profileUserId", TEXT(36)],
                ["inLivePost", "TINYINT"],
                ["visibility", TEXT(16)],
            ],
            filters: [
                {
                    sql: "t.processingStatus = ?",
                    params: [CaptureProcessingStatus.READY],
                },
            ],
            details:
                "d.profileUserId AS profileUserId, d.gameId AS gameId, d.capturedAt AS capturedAt, d.createdAt AS createdAt",
        },
    };
}

/** Newest captures of the authors that the viewer may see, older than the cursor. */
export function findFollowingCaptures(
    query: QueryExecutor,
    options: CaptureFollowingQueryOptions,
): Promise<CaptureFollowingRow[]> {
    const { scan, probes } = captureFollowingScan(options);
    return findNewestAcrossProbes<CaptureFollowingRow & ProbeRow>(
        query,
        scan,
        probes,
        options.cursor ?? null,
        options.limit,
    );
}

export function postFollowingScan(options: PostFollowingQueryOptions): {
    scan: ProbeScan;
    probes: Probe[];
} {
    const filters: Clause[] = [{ sql: "t.deletedAt IS NULL", params: [] }];
    if (options.excludePostId) {
        filters.push({ sql: "t.id <> ?", params: [options.excludePostId] });
    }
    if (options.gameId) {
        filters.push({ sql: "t.gameId = ?", params: [options.gameId] });
    }
    return {
        probes: [...new Set(options.authorIds)].map((authorId) => [authorId]),
        scan: {
            table: "post",
            index: "IDX_post_profile_deleted_created_id",
            prefix: ["profileUserId"],
            probeColumns: [["profileUserId", TEXT(36)]],
            filters,
        },
    };
}

/** Newest live posts of the authors, older than the cursor. */
export function findFollowingPosts(
    query: QueryExecutor,
    options: PostFollowingQueryOptions,
): Promise<PostFollowingRow[]> {
    const { scan, probes } = postFollowingScan(options);
    return findNewestAcrossProbes<ProbeRow>(
        query,
        scan,
        probes,
        options.cursor ?? null,
        options.limit,
    );
}
