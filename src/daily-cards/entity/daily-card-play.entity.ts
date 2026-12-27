import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    PrimaryColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";

/** The answer card a player put on the table that day. */
@Entity("daily_card_play")
export class DailyCardPlay {
    @PrimaryColumn({ type: "date" })
    date: string;
    @PrimaryColumn({ type: "varchar", length: 36 })
    userId: string;
    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "userId",
        foreignKeyConstraintName: "FK_daily_card_play_profile",
    })
    profile: Relation<Profile>;
    @Column({ type: "int" })
    cardId: number;
    @CreateDateColumn()
    createdAt: Date;
}
