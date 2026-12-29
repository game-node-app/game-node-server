import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    Unique,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";
import { DailyPuzzle } from "./daily-puzzle.entity";
import { DailyStatus } from "../daily.constants";
import type { WordSearchDifficulty } from "../daily.constants";
import type { WordSearchRuns } from "../daily-word-search-runs";

@Entity()
@Unique("UQ_daily_result_user_puzzle", ["userId", "puzzleId"])
export class DailyResult {
    @PrimaryGeneratedColumn()
    id: number;
    @Column({ type: "varchar", length: 36 })
    userId: string;
    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "userId",
        foreignKeyConstraintName: "FK_daily_result_profile",
    })
    profile: Relation<Profile>;
    @Column({ type: "int" })
    puzzleId: number;
    @ManyToOne(() => DailyPuzzle, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "puzzleId",
        foreignKeyConstraintName: "FK_daily_result_puzzle",
    })
    puzzle: Relation<DailyPuzzle>;
    /** Guessed game ids in order, `null` for a skip. */
    @Column({ type: "json" })
    guesses: (number | null)[];
    /** Specs only: how many guesses existed when the hint was used. */
    @Column({ type: "int", nullable: true })
    hintAt: number | null;
    @Column({ type: "varchar", length: 16 })
    status: DailyStatus;
    /** Whether the result counts for the ranking; fixed when it finishes. */
    @Column({ type: "boolean", default: false })
    ranked: boolean;
    /** Ranking points in tenths, only for ranked daily results. */
    @Column({ type: "smallint", unsigned: true, default: 0 })
    points: number;
    @Column({ type: "int" })
    attempts: number;
    /** Word search only: the board the player chose. */
    @Column({ type: "varchar", length: 8, nullable: true })
    difficulty: WordSearchDifficulty | null;
    @Column({ type: "datetime", nullable: true })
    finishedAt: Date | null;
    /**
     * Word search only: one play per difficulty. The columns above mirror the
     * first one won (or the first started), and `points` is the sum of all.
     */
    @Column({ type: "json", nullable: true })
    runs?: WordSearchRuns | null;
    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;
}
