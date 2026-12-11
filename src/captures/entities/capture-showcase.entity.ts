import {
    Column,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryColumn,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";
import { ShowcaseLayout } from "../captures.constants";
import { Capture } from "./capture.entity";
import type { CaptureCropData } from "./capture.entity";

export interface ShowcaseSlotData {
    captureId: string;
    crop?: CaptureCropData | null;
}

/**
 * A profile's showcase configuration. Slots are ordered by their array index; captures are
 * joined at read time so a deleted capture just disappears from the render.
 */
@Entity("capture_showcase")
@Index("IDX_capture_showcase_cover", ["coverCaptureId"])
export class CaptureShowcase {
    @PrimaryColumn({ type: "varchar", length: 36 })
    profileUserId: string;

    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "profileUserId",
        foreignKeyConstraintName: "FK_capture_showcase_profile",
    })
    profile: Relation<Profile>;

    @Column({ type: "varchar", length: 24, default: ShowcaseLayout.MOSAIC })
    layout: ShowcaseLayout;

    @Column({ type: "json" })
    slots: ShowcaseSlotData[];

    @ManyToOne(() => Capture, { nullable: true, onDelete: "SET NULL" })
    @JoinColumn({
        name: "coverCaptureId",
        foreignKeyConstraintName: "FK_capture_showcase_cover",
    })
    coverCapture: Relation<Capture> | null;

    @Column({ type: "varchar", length: 36, nullable: true })
    coverCaptureId: string | null;

    @Column({ type: "boolean", default: false })
    heroUsesAsCover: boolean;

    @Column({ type: "boolean", default: false })
    dailyRotation: boolean;

    @Column({ type: "varchar", length: 280, nullable: true })
    heroCaptionOverride: string | null;

    @UpdateDateColumn({ type: "datetime", precision: 6 })
    updatedAt: Date;
}
