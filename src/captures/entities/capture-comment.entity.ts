import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";
import { Capture } from "./capture.entity";

@Entity("capture_comment")
@Index("IDX_capture_comment_capture_created", ["captureId", "createdAt"])
export class CaptureComment {
    @PrimaryGeneratedColumn("uuid")
    id: string;

    @ManyToOne(() => Capture, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "captureId",
        foreignKeyConstraintName: "FK_capture_comment_capture",
    })
    capture: Relation<Capture>;

    @Column({ type: "varchar", length: 36 })
    captureId: string;

    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "profileUserId",
        foreignKeyConstraintName: "FK_capture_comment_profile",
    })
    profile: Relation<Profile>;

    @Column({ type: "varchar", length: 36 })
    profileUserId: string;

    @Column({ type: "text" })
    content: string;

    @CreateDateColumn({ type: "datetime", precision: 6 })
    createdAt: Date;

    @UpdateDateColumn({ type: "datetime", precision: 6 })
    updatedAt: Date;
}
