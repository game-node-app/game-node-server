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
import { CaptureVisibility } from "../captures.constants";

@Entity("capture_album")
@Index("IDX_capture_album_profile_created", ["profileUserId", "createdAt"])
export class CaptureAlbum {
    @PrimaryGeneratedColumn("uuid")
    id: string;

    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "profileUserId",
        foreignKeyConstraintName: "FK_capture_album_profile",
    })
    profile: Relation<Profile>;

    @Column({ type: "varchar", length: 36 })
    profileUserId: string;

    @Column({ type: "varchar", length: 120 })
    title: string;

    @Column({ type: "varchar", length: 500, nullable: true })
    intro: string | null;

    @Column({
        type: "varchar",
        length: 16,
        default: CaptureVisibility.PUBLIC,
    })
    visibility: CaptureVisibility;

    @CreateDateColumn({ type: "datetime", precision: 6 })
    createdAt: Date;

    @UpdateDateColumn({ type: "datetime", precision: 6 })
    updatedAt: Date;
}
