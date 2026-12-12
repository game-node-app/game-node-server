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

@Entity("capture_like")
export class CaptureLike {
    @PrimaryColumn({ type: "varchar", length: 36 })
    captureId: string;

    @PrimaryColumn({ type: "varchar", length: 36 })
    profileUserId: string;

    @ManyToOne(() => Capture, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "captureId",
        foreignKeyConstraintName: "FK_capture_like_capture",
    })
    capture: Relation<Capture>;

    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "profileUserId",
        foreignKeyConstraintName: "FK_capture_like_profile",
    })
    profile: Relation<Profile>;

    @CreateDateColumn({ type: "datetime", precision: 6 })
    createdAt: Date;
}
