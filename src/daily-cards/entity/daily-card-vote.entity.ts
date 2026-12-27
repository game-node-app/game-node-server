import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";

/** One judged duel of the round `date`; the card pair is stored sorted so it can be judged once. */
@Entity("daily_card_vote")
export class DailyCardVote {
    @PrimaryColumn({ type: "date" })
    date: string;
    @PrimaryColumn({ type: "varchar", length: 36 })
    userId: string;
    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "userId",
        foreignKeyConstraintName: "FK_daily_card_vote_profile",
    })
    profile: Relation<Profile>;
    @PrimaryColumn({ type: "int" })
    lowCardId: number;
    @PrimaryColumn({ type: "int" })
    highCardId: number;
    @Column({ type: "int" })
    winnerCardId: number;
}
