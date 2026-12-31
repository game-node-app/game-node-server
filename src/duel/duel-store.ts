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
    Repository,
} from "typeorm";
import { DuelError, joinDuel, leaveDuel, readyDuel } from "./duel-lifecycle";
import type { DuelSeat, DuelShell, DuelStatus } from "./duel-lifecycle";

/** One duel: the whole match is in `match`, the columns only serve lookups. */
export interface DuelRow<Match> {
    id: string;
    hostId: string;
    guestId: string | null;
    status: DuelStatus;
    match: Match;
    createdAt: Date;
}

/** How many matches the history goes back. */
const HISTORY_SIZE = 30;

/** How long an invite that never became a match is kept. */
const UNPLAYED_RETENTION_MS = 24 * 60 * 60 * 1000;
/** How long a match stays in the history. */
const RETENTION_MS = 90 * UNPLAYED_RETENTION_MS;
const CLEANUP_BATCH = 500;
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
> {
    protected abstract readonly entity: EntityTarget<DuelRow<Match>>;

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

    /** Reading is also what keeps a player present, so clients poll it. */
    async find(id: string, userId: string) {
        return this.change(id, userId, () => {});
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
        const where = [
            { status: In(["waiting", "cancelled"]), createdAt: unplayed },
            { createdAt: LessThan(new Date(now - RETENTION_MS)) },
        ];
        // By primary key and in batches, so live matches are never locked.
        for (;;) {
            const old = await repository.find({
                where,
                select: { id: true },
                take: CLEANUP_BATCH,
            });
            if (old.length) await repository.delete(old.map((duel) => duel.id));
            if (old.length < CLEANUP_BATCH) return;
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
                match: match as never,
            });
            return this.view(id, match, userId, now);
        });
    }

    /** The player's ended matches, newest first. Nothing is written. */
    protected async ended(userId: string) {
        // A match nobody read after its clock ran out is still "active".
        const status = In(["finished", "active"]);
        const duels = await this.dataSource.getRepository(this.entity).find({
            where: [
                { hostId: userId, status },
                { guestId: userId, status },
            ],
            order: { createdAt: "DESC" },
            take: HISTORY_SIZE,
        });
        const now = Date.now();
        return duels.flatMap(({ id, match }) => {
            this.tick(match, null, now);
            const you = match.players.find((p) => p.userId === userId);
            const opponent = match.players.find((p) => p.userId !== userId);
            return match.status === "finished" && you && opponent
                ? [{ id, match, you, opponent }]
                : [];
        });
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
        return manager.getRepository(this.entity) as Repository<DuelRow<Match>>;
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
            where: { id },
            lock: { mode: "pessimistic_write" },
        });
        if (!duel) throw new NotFoundException("Duel not found");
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
            duel.match = match;
            duel.status = match.status;
            duel.guestId = match.players[1]?.userId ?? null;
            await repository.save(duel);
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
        const open = await repository.find({
            where: [
                { hostId: userId, status },
                { guestId: userId, status },
            ],
            select: { id: true },
        });
        const ids = new Set(open.map((duel) => duel.id));
        if (keepId) ids.add(keepId);
        for (const id of [...ids].sort()) {
            const duel = await repository.findOne({
                where: { id },
                lock: { mode: "pessimistic_write" },
            });
            if (!duel || id === keepId) continue;
            if (duel.status !== "waiting" && duel.status !== "active") continue;
            const { match } = duel;
            const now = Date.now();
            // No viewer: only the clock applies to a match left behind.
            this.tick(match, null, now);
            if (match.status === "active")
                throw new ConflictException("in-another-duel");
            if (match.status === "waiting") leaveDuel(match, userId, now);
            duel.status = match.status;
            await repository.save(duel);
        }
    }
}
