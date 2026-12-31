import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { In, LessThan } from "typeorm";
import type {
    DataSource,
    EntityManager,
    EntityTarget,
    FindOptionsSelect,
    Repository,
} from "typeorm";
import {
    DuelError,
    HEARTBEAT_MS,
    joinDuel,
    leaveDuel,
    needsLifecycleTick,
    readyDuel,
} from "./duel-lifecycle";
import type { DuelSeat, DuelShell, DuelStatus } from "./duel-lifecycle";

/** One duel: `match` holds the full state; scalar columns serve lookups, presence and history. */
export interface DuelRow<Match> {
    id: string;
    hostId: string;
    guestId: string | null;
    status: DuelStatus;
    winnerId: string | null;
    reason: string | null;
    hostScore: number | null;
    guestScore: number | null;
    finishedAt: Date | null;
    hostSeenAt: number | null;
    guestSeenAt: number | null;
    match: Match;
    createdAt: Date;
}

export interface DuelHistoryEntry<Row> {
    id: string;
    opponentId: string;
    winnerId: string | null;
    reason: string;
    score: number;
    opponentScore: number;
    finishedAt: Date;
    row: Row;
}

/** How many matches the history goes back. */
const HISTORY_SIZE = 30;

/** How long an invite that never became a match is kept. */
const UNPLAYED_RETENTION_MS = 24 * 60 * 60 * 1000;
/** How long a match stays in the history. */
const RETENTION_MS = 90 * UNPLAYED_RETENTION_MS;
const CLEANUP_BATCH = 200;
const DEADLOCK_RETRIES = 3;

const isDeadlock = (error: any) =>
    error?.code === "ER_LOCK_DEADLOCK" ||
    error?.errno === 1213 ||
    !!error?.message?.includes("Deadlock");

const toHttp = (error: unknown) => {
    if (!(error instanceof DuelError)) return error;
    if (error.code === "not-a-player")
        return new ForbiddenException(error.code);
    if (error.code === "full" || error.code === "closed")
        return new ConflictException(error.code);
    return new BadRequestException(error.code);
};

/** Storage and concurrency of a kind of duel; subclasses bring the rules. */
export abstract class DuelStore<
    Player extends DuelSeat,
    Match extends DuelShell<Player>,
    View,
    Row extends DuelRow<Match> = DuelRow<Match>,
> {
    protected abstract readonly entity: EntityTarget<Row>;

    constructor(protected readonly dataSource: DataSource) {}

    /** Applies everything that time alone decides. */
    protected abstract tick(
        match: Match,
        viewerId: string | null,
        now: number,
    ): void;

    protected abstract newPlayer(
        match: Match,
        userId: string,
        now: number,
    ): Player;

    /** What one player may know. */
    protected abstract view(
        id: string,
        match: Match,
        userId: string,
        now: number,
    ): View;

    protected abstract timeLimit(match: Match): number;

    protected abstract scoreOf(player: Player): number;

    protected extraRowColumns(_match: Match): Partial<Row> {
        return {};
    }

    protected extraHistorySelect(): (keyof Row)[] {
        return [];
    }

    protected needsStateTick(
        match: Match,
        viewerId: string | null,
        now: number,
    ): boolean {
        return needsLifecycleTick(match, viewerId, now, this.timeLimit(match));
    }

    /**
     * Reading is lock-free on the common path: presence is updated in its own
     * scalar column without rewriting `match`, and only a state transition
     * takes a row lock.
     */
    async find(id: string, userId: string): Promise<View> {
        const duel = await this.dataSource
            .getRepository(this.entity)
            .findOneBy({ id } as never);
        if (!duel) throw new NotFoundException("Duel not found");
        this.hydratePresence(duel);
        const now = Date.now();
        if (this.needsStateTick(duel.match, userId, now))
            return this.change(id, userId, () => {});
        const open = duel.status === "waiting" || duel.status === "active";
        if (open) {
            const seatIndex = duel.match.players.findIndex(
                (player) => player.userId === userId,
            );
            if (
                (seatIndex === 0 || seatIndex === 1) &&
                now - duel.match.players[seatIndex].lastSeenAt >= HEARTBEAT_MS
            ) {
                await this.touchSeenAt(id, seatIndex, now);
                duel.match.players[seatIndex].lastSeenAt = now;
            }
        }
        return this.view(id, duel.match, userId, now);
    }

    async join(id: string, userId: string) {
        return this.transaction(async (manager) => {
            await this.lockProfile(manager, userId);
            await this.leaveOpenDuels(manager, userId, id);
            const result = await this.apply(manager, id, userId, (match, now) =>
                joinDuel(match, userId, () =>
                    this.newPlayer(match, userId, now),
                ),
            );
            // Rolling back keeps the player's own invite when the join fails.
            if ("error" in result) throw result.error;
            return result.view;
        });
    }

    async ready(id: string, userId: string) {
        return this.change(id, userId, (match, now) =>
            readyDuel(match, userId, now),
        );
    }

    async leave(id: string, userId: string) {
        return this.change(id, userId, (match, now) =>
            leaveDuel(match, userId, now),
        );
    }

    /** Drops invites nobody played, and matches past the history window. */
    async removeOld(now = Date.now()) {
        const repository = this.dataSource.getRepository(this.entity);
        const unplayed = LessThan(new Date(now - UNPLAYED_RETENTION_MS));
        const expired = LessThan(new Date(now - RETENTION_MS));
        // Separate clauses so MySQL uses (status, createdAt) and (createdAt) indexes without scanning.
        const clauses = [
            { status: "waiting" as DuelStatus, createdAt: unplayed },
            { status: "cancelled" as DuelStatus, createdAt: unplayed },
            { createdAt: expired },
        ];
        // By primary key and in batches, so live matches are never locked.
        for (const where of clauses) {
            for (;;) {
                const old = await repository.find({
                    where: where as never,
                    select: { id: true } as FindOptionsSelect<Row>,
                    take: CLEANUP_BATCH,
                });
                if (old.length)
                    await repository.delete(old.map((duel) => duel.id));
                if (old.length < CLEANUP_BATCH) break;
            }
        }
    }

    /** Opens an invite; the player's earlier unanswered one is withdrawn. */
    protected async open(
        userId: string,
        build: (now: number) => Match,
    ): Promise<View> {
        return this.transaction(async (manager) => {
            await this.lockProfile(manager, userId);
            await this.leaveOpenDuels(manager, userId);
            const now = Date.now();
            const match = build(now);
            const id = randomUUID();
            await this.repository(manager).insert({
                id,
                hostId: userId,
                guestId: null,
                status: match.status,
                winnerId: null,
                reason: null,
                hostScore: null,
                guestScore: null,
                finishedAt: null,
                hostSeenAt: now,
                guestSeenAt: null,
                ...this.extraRowColumns(match),
                match: match as never,
            } as never);
            return this.view(id, match, userId, now);
        });
    }

    /**
     * The player's ended matches, newest first. Reads scalar summary columns
     * without loading `match` JSON for finished rows; only falls back to `match`
     * for an expired active row or pre-migration legacy rows. Nothing is written.
     */
    protected async ended(userId: string): Promise<DuelHistoryEntry<Row>[]> {
        const repository = this.dataSource.getRepository(this.entity);
        const candidates = await this.fetchHistoryCandidates(
            repository,
            userId,
        );

        const byId = new Map<string, Row>();
        const activeIds: string[] = [];
        for (const row of candidates) {
            if (row.status === "active") {
                if (!byId.has(row.id)) activeIds.push(row.id);
                continue;
            }
            byId.set(row.id, row);
        }
        const finished = [...byId.values()]
            .sort(
                (a, b) =>
                    new Date(b.createdAt).getTime() -
                    new Date(a.createdAt).getTime(),
            )
            .slice(0, HISTORY_SIZE);

        // Hydrate `match` only for active rows (0-1 per player) or pre-migration legacy rows.
        const hydrateIds = [
            ...new Set([
                ...activeIds,
                ...finished
                    .filter(
                        (row) =>
                            row.finishedAt === null ||
                            row.hostScore === null ||
                            row.guestScore === null ||
                            row.reason === null,
                    )
                    .map((row) => row.id),
            ]),
        ];
        const fullById = new Map<string, Row>();
        if (hydrateIds.length) {
            const fullRows = await repository.find({
                where: { id: In(hydrateIds) } as never,
            });
            for (const full of fullRows) fullById.set(full.id, full);
        }

        const now = Date.now();
        const entries: { createdAt: number; entry: DuelHistoryEntry<Row> }[] =
            [];

        for (const row of finished) {
            const full = fullById.get(row.id);
            const entry = full
                ? this.historyFromMatch(full, userId)
                : this.historyFromSummary(row, userId);
            if (entry)
                entries.push({
                    createdAt: new Date(row.createdAt).getTime(),
                    entry,
                });
        }

        for (const id of activeIds) {
            if (byId.has(id)) continue;
            const row = fullById.get(id);
            if (!row) continue;
            this.hydratePresence(row);
            this.tick(row.match, null, now);
            if (row.match.status !== "finished") continue;
            this.syncRow(row, row.match);
            const entry = this.historyFromMatch(row, userId);
            if (entry)
                entries.push({
                    createdAt: new Date(row.createdAt).getTime(),
                    entry,
                });
        }

        return entries
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, HISTORY_SIZE)
            .map(({ entry }) => entry);
    }

    /**
     * Fetches up to `HISTORY_SIZE` finished rows per seat plus any active row in
     * a single indexed UNION ALL query (one pool checkout, zero `match` JSON).
     */
    private async fetchHistoryCandidates(
        repository: Repository<Row>,
        userId: string,
    ): Promise<Row[]> {
        const table = repository.metadata?.tableName;
        if (table) {
            const columns = [
                "id",
                "hostId",
                "guestId",
                "status",
                "winnerId",
                "reason",
                "hostScore",
                "guestScore",
                "finishedAt",
                "createdAt",
                ...(this.extraHistorySelect() as string[]),
            ]
                .map((col) => `\`${col}\``)
                .join(", ");
            const sql =
                `(SELECT ${columns} FROM \`${table}\` WHERE \`hostId\` = ? AND \`status\` = 'finished' ORDER BY \`createdAt\` DESC LIMIT ${HISTORY_SIZE})` +
                ` UNION ALL ` +
                `(SELECT ${columns} FROM \`${table}\` WHERE \`guestId\` = ? AND \`status\` = 'finished' ORDER BY \`createdAt\` DESC LIMIT ${HISTORY_SIZE})` +
                ` UNION ALL ` +
                `(SELECT ${columns} FROM \`${table}\` WHERE \`hostId\` = ? AND \`status\` = 'active' LIMIT 5)` +
                ` UNION ALL ` +
                `(SELECT ${columns} FROM \`${table}\` WHERE \`guestId\` = ? AND \`status\` = 'active' LIMIT 5)`;
            return (await this.dataSource.query(sql, [
                userId,
                userId,
                userId,
                userId,
            ])) as Row[];
        }

        // In-memory test double path (no SQL metadata).
        const select: Record<string, boolean> = {
            id: true,
            hostId: true,
            guestId: true,
            status: true,
            winnerId: true,
            reason: true,
            hostScore: true,
            guestScore: true,
            finishedAt: true,
            createdAt: true,
        };
        for (const key of this.extraHistorySelect())
            select[key as string] = true;
        const [finishedHost, finishedGuest, activeDuels] = await Promise.all([
            repository.find({
                select: select as FindOptionsSelect<Row>,
                where: { hostId: userId, status: "finished" } as never,
                order: { createdAt: "DESC" } as never,
                take: HISTORY_SIZE,
            }),
            repository.find({
                select: select as FindOptionsSelect<Row>,
                where: { guestId: userId, status: "finished" } as never,
                order: { createdAt: "DESC" } as never,
                take: HISTORY_SIZE,
            }),
            repository.find({
                select: select as FindOptionsSelect<Row>,
                where: [
                    { hostId: userId, status: "active" },
                    { guestId: userId, status: "active" },
                ] as never,
            }),
        ]);
        return [...finishedHost, ...finishedGuest, ...activeDuels];
    }

    protected async change(
        id: string,
        userId: string,
        action: (match: Match, now: number) => unknown,
    ): Promise<View> {
        const result = await this.transaction((manager) =>
            this.apply(manager, id, userId, action),
        );
        // Thrown after the commit: what the clock decided must stay.
        if ("error" in result) throw result.error;
        return result.view;
    }

    private repository(manager: EntityManager) {
        return manager.getRepository(this.entity) as Repository<Row>;
    }

    /** Copies scalar presence timestamps onto the in-memory match players. */
    private hydratePresence(duel: Row) {
        const [host, guest] = duel.match.players;
        if (host && duel.hostSeenAt !== null && duel.hostSeenAt !== undefined)
            host.lastSeenAt = Math.max(host.lastSeenAt, Number(duel.hostSeenAt));
        if (
            guest &&
            duel.guestSeenAt !== null &&
            duel.guestSeenAt !== undefined
        )
            guest.lastSeenAt = Math.max(
                guest.lastSeenAt,
                Number(duel.guestSeenAt),
            );
    }

    private async touchSeenAt(id: string, seatIndex: 0 | 1, now: number) {
        const column = seatIndex === 0 ? "hostSeenAt" : "guestSeenAt";
        await this.dataSource
            .getRepository(this.entity)
            .createQueryBuilder()
            .update()
            .set({ [column]: now } as never)
            .where("id = :id", { id })
            .andWhere("status IN (:...statuses)", {
                statuses: ["waiting", "active"],
            })
            .andWhere(`(${column} IS NULL OR ${column} < :now)`, { now })
            .execute();
    }

    /** Keeps indexed and history summary columns in sync with `match`. */
    private syncRow(duel: Row, match: Match) {
        duel.match = match;
        duel.status = match.status;
        duel.guestId = match.players[1]?.userId ?? null;
        duel.hostSeenAt = match.players[0]?.lastSeenAt ?? null;
        duel.guestSeenAt = match.players[1]?.lastSeenAt ?? null;
        Object.assign(duel, this.extraRowColumns(match));
        if (match.status === "finished" && match.players.length >= 2) {
            duel.winnerId = match.winnerId;
            duel.reason = match.reason;
            duel.hostScore = this.scoreOf(match.players[0]);
            duel.guestScore = this.scoreOf(match.players[1]);
            duel.finishedAt = this.clampedFinishedAt(match);
        }
    }

    private clampedFinishedAt(match: Match): Date {
        return new Date(
            Math.min(match.finishedAt!, match.startsAt! + this.timeLimit(match)),
        );
    }

    private historyFromSummary(
        row: Row,
        userId: string,
    ): DuelHistoryEntry<Row> | null {
        if (
            !row.guestId ||
            row.finishedAt === null ||
            row.hostScore === null ||
            row.guestScore === null ||
            row.reason === null
        )
            return null;
        const asHost = row.hostId === userId;
        const finishedAt =
            row.finishedAt instanceof Date
                ? row.finishedAt
                : new Date(row.finishedAt);
        return {
            id: row.id,
            opponentId: asHost ? row.guestId : row.hostId,
            winnerId: row.winnerId,
            reason: row.reason,
            score: Number(asHost ? row.hostScore : row.guestScore),
            opponentScore: Number(asHost ? row.guestScore : row.hostScore),
            finishedAt,
            row,
        };
    }

    private historyFromMatch(
        row: Row,
        userId: string,
    ): DuelHistoryEntry<Row> | null {
        const { match } = row;
        const you = match.players.find((p) => p.userId === userId);
        const opponent = match.players.find((p) => p.userId !== userId);
        if (match.status !== "finished" || !you || !opponent) return null;
        Object.assign(row, this.extraRowColumns(match));
        return {
            id: row.id,
            opponentId: opponent.userId,
            winnerId: match.winnerId,
            reason: match.reason!,
            score: this.scoreOf(you),
            opponentScore: this.scoreOf(opponent),
            finishedAt: this.clampedFinishedAt(match),
            row,
        };
    }

    /** Runs again when MySQL picks this transaction as a deadlock victim. */
    private async transaction<T>(
        work: (manager: EntityManager) => Promise<T>,
    ): Promise<T> {
        for (let retries = 0; ; retries++) {
            try {
                return await this.dataSource.transaction(work);
            } catch (error) {
                if (!isDeadlock(error) || retries >= DEADLOCK_RETRIES)
                    throw error;
                await new Promise((resolve) =>
                    setTimeout(resolve, 20 * (retries + 1)),
                );
            }
        }
    }

    /**
     * Runs `action` on the locked row, so both players' moves happen in order.
     * A refused action still saves what `tick` changed.
     */
    private async apply(
        manager: EntityManager,
        id: string,
        userId: string,
        action: (match: Match, now: number) => unknown,
    ): Promise<{ view: View } | { error: unknown }> {
        const repository = this.repository(manager);
        const duel = await repository.findOne({
            where: { id } as never,
            lock: { mode: "pessimistic_write" },
        });
        if (!duel) throw new NotFoundException("Duel not found");
        this.hydratePresence(duel);
        let { match } = duel;
        const before = JSON.stringify(match);
        const now = Date.now();
        let failure: { error: unknown } | undefined;
        this.tick(match, userId, now);
        const ticked = structuredClone(match);
        try {
            action(match, now);
        } catch (error) {
            failure = { error: toHttp(error) };
            match = ticked;
        }
        if (JSON.stringify(match) !== before) {
            this.syncRow(duel, match);
            await repository.save(duel as never);
        }
        return failure ?? { view: this.view(id, match, userId, now) };
    }

    private async lockProfile(manager: EntityManager, userId: string) {
        await manager.query(
            "SELECT userId FROM profile WHERE userId = ? FOR UPDATE",
            [userId],
        );
    }

    /**
     * A player has one invite or match of a kind at a time: an invite gives way,
     * a match doesn't. `keepId` is the duel about to be joined, locked here too
     * so that every transaction takes its rows in the same order.
     */
    private async leaveOpenDuels(
        manager: EntityManager,
        userId: string,
        keepId?: string,
    ) {
        const repository = this.repository(manager);
        const status = In(["waiting", "active"]);
        // No lock on the search: locking the index gaps deadlocks concurrent
        // inserts, and the profile lock already stops this player's own.
        const asHost = await repository.find({
            where: { hostId: userId, status } as never,
            select: { id: true } as FindOptionsSelect<Row>,
        });
        const asGuest = await repository.find({
            where: { guestId: userId, status } as never,
            select: { id: true } as FindOptionsSelect<Row>,
        });
        const ids = new Set([...asHost, ...asGuest].map((duel) => duel.id));
        if (keepId) ids.add(keepId);
        for (const id of [...ids].sort()) {
            const duel = await repository.findOne({
                where: { id } as never,
                lock: { mode: "pessimistic_write" },
            });
            if (!duel || id === keepId) continue;
            if (duel.status !== "waiting" && duel.status !== "active") continue;
            this.hydratePresence(duel);
            const { match } = duel;
            const now = Date.now();
            // No viewer: only the clock applies to a match left behind.
            this.tick(match, null, now);
            if (match.status === "active")
                throw new ConflictException("in-another-duel");
            if (match.status === "waiting") leaveDuel(match, userId, now);
            this.syncRow(duel, match);
            await repository.save(duel as never);
        }
    }
}
