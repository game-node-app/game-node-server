import {
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    PrimaryColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";

/**
 * Games a user has ever reviewed, so deleting and re-creating a review earns no XP.
 * Append-only: rows outlive the review.
 */
@Entity()
export class ReviewHistory {
    @ManyToOne(() => Profile, { nullable: false, onDelete: "CASCADE" })
    @JoinColumn({
        name: "profileUserId",
        foreignKeyConstraintName: "FK_review_history_profile",
    })
    profile: Relation<Profile>;

    @PrimaryColumn({ type: "varchar", length: 36 })
    profileUserId: string;

    /** No FK, so catalog cleanup keeps the history. */
    @PrimaryColumn({ type: "bigint" })
    gameId: number;

    @CreateDateColumn()
    createdAt: Date;
}
