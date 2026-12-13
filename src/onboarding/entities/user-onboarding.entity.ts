import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    OneToOne,
    PrimaryColumn,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";
import {
    OnboardingFocusMode,
    OnboardingStatus,
    OnboardingStep,
} from "../onboarding.constants";

/**
 * One row per user who started onboarding; a missing row means a user from before the flow exists.
 */
@Entity("user_onboarding")
export class UserOnboarding {
    @PrimaryColumn({ type: "varchar", length: 36 })
    profileUserId: string;

    @OneToOne(() => Profile, { nullable: false, onDelete: "CASCADE" })
    @JoinColumn({
        name: "profileUserId",
        referencedColumnName: "userId",
        foreignKeyConstraintName: "FK_user_onboarding_profile",
    })
    profile: Relation<Profile>;

    @Column({
        type: "varchar",
        length: 16,
        default: OnboardingStatus.NOT_STARTED,
    })
    status: OnboardingStatus;

    @Column({ type: "varchar", length: 16, default: OnboardingStep.WELCOME })
    step: OnboardingStep;

    @Column({ type: "json" })
    focusModes: OnboardingFocusMode[];

    @Column({ type: "datetime", nullable: true, default: null })
    completedAt: Date | null;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;
}
