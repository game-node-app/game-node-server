import {
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";
import { Capture } from "./capture.entity";

@Entity("capture_save")
// Saved list: SELECT ... FROM capture_save WHERE profileUserId = ? ORDER BY createdAt DESC, captureId DESC
@Index("IDX_capture_save_profile_created", [
    "profileUserId",
    "createdAt",
    "captureId",
])
export class CaptureSave {
    @PrimaryColumn({ type: "varchar", length: 36 })
    captureId: string;

    @PrimaryColumn({ type: "varchar", length: 36 })
    profileUserId: string;

    @ManyToOne(() => Capture, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "captureId",
        foreignKeyConstraintName: "FK_capture_save_capture",
    })
    capture: Relation<Capture>;

    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "profileUserId",
        foreignKeyConstraintName: "FK_capture_save_profile",
    })
    profile: Relation<Profile>;

    @CreateDateColumn({ type: "datetime", precision: 6 })
    createdAt: Date;
}
