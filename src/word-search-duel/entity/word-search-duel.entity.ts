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
import type { DuelMatch, DuelStatus } from "../duel-rules";

/** One duel: the whole match is in `match`, the columns only serve lookups. */
@Entity("word_search_duel")
export class WordSearchDuel {
    @PrimaryColumn({ type: "varchar", length: 36 })
    id: string;
    @Index("IDX_word_search_duel_host")
    @Column({ type: "varchar", length: 36 })
    hostId: string;
    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "hostId",
        foreignKeyConstraintName: "FK_word_search_duel_host",
    })
    host: Relation<Profile>;
    @Index("IDX_word_search_duel_guest")
    @Column({ type: "varchar", length: 36, nullable: true })
    guestId: string | null;
    @ManyToOne(() => Profile, { onDelete: "CASCADE", nullable: true })
    @JoinColumn({
        name: "guestId",
        foreignKeyConstraintName: "FK_word_search_duel_guest",
    })
    guest: Relation<Profile> | null;
    @Column({ type: "varchar", length: 12 })
    status: DuelStatus;
    @Column({ type: "json" })
    match: DuelMatch;
    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;
}
