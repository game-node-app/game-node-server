import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryColumn,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";
import type { DuelStatus } from "../../duel/duel-lifecycle";
import type {
    DailyDuelMatch,
    DailyDuelMode,
    DailyDuelReason,
} from "../daily-duel-rules";

const bigintNumber = {
    to: (value: number | null | undefined) => value ?? null,
    from: (value: string | number | null | undefined) =>
        value === null || value === undefined ? null : Number(value),
};

/** One duel: `match` holds the full state; scalar columns serve lookups, presence and history. */
@Entity("daily_duel")
@Index("IDX_daily_duel_host_status_created", ["hostId", "status", "createdAt"])
@Index("IDX_daily_duel_guest_status_created", [
    "guestId",
    "status",
    "createdAt",
])
@Index("IDX_daily_duel_status_created", ["status", "createdAt"])
@Index("IDX_daily_duel_created", ["createdAt"])
export class DailyDuel {
    @PrimaryColumn({ type: "varchar", length: 36 })
    id: string;
    @Column({ type: "varchar", length: 36 })
    hostId: string;
    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "hostId",
        foreignKeyConstraintName: "FK_daily_duel_host",
    })
    host: Relation<Profile>;
    @Column({ type: "varchar", length: 36, nullable: true })
    guestId: string | null;
    @ManyToOne(() => Profile, { onDelete: "CASCADE", nullable: true })
    @JoinColumn({
        name: "guestId",
        foreignKeyConstraintName: "FK_daily_duel_guest",
    })
    guest: Relation<Profile> | null;
    @Column({ type: "varchar", length: 12 })
    status: DuelStatus;
    @Column({ type: "varchar", length: 16 })
    mode: DailyDuelMode;
    @Column({ type: "varchar", length: 36, nullable: true })
    winnerId: string | null;
    @Column({ type: "varchar", length: 16, nullable: true })
    reason: DailyDuelReason | null;
    @Column({ type: "smallint", unsigned: true, nullable: true })
    hostScore: number | null;
    @Column({ type: "smallint", unsigned: true, nullable: true })
    guestScore: number | null;
    @Column({ type: "datetime", precision: 6, nullable: true })
    finishedAt: Date | null;
    @Column({ type: "bigint", nullable: true, transformer: bigintNumber })
    hostSeenAt: number | null;
    @Column({ type: "bigint", nullable: true, transformer: bigintNumber })
    guestSeenAt: number | null;
    @Column({ type: "json" })
    match: DailyDuelMatch;
    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;
}
