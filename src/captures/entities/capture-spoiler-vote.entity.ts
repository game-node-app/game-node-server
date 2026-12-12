import {
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    PrimaryColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";
import { Capture } from "./capture.entity";

/** One viewer's "this spoils the game" vote; a capture shows the flag past the threshold. */
@Entity("capture_spoiler_vote")
export class CaptureSpoilerVote {
    @PrimaryColumn({ type: "varchar", length: 36 })
    captureId: string;

    @PrimaryColumn({ type: "varchar", length: 36 })
    profileUserId: string;

    @ManyToOne(() => Capture, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "captureId",
        foreignKeyConstraintName: "FK_capture_spoiler_vote_capture",
    })
    capture: Relation<Capture>;

    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "profileUserId",
        foreignKeyConstraintName: "FK_capture_spoiler_vote_profile",
    })
    profile: Relation<Profile>;

    @CreateDateColumn({ type: "datetime", precision: 6 })
    createdAt: Date;
}
