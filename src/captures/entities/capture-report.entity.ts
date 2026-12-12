import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";
import { Capture } from "./capture.entity";
import { CaptureReportCategory } from "../captures.constants";

@Entity("capture_report")
export class CaptureReport {
    @PrimaryGeneratedColumn("uuid")
    id: string;

    @ManyToOne(() => Capture, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "captureId",
        foreignKeyConstraintName: "FK_capture_report_capture",
    })
    capture: Relation<Capture>;

    @Column({ type: "varchar", length: 36 })
    captureId: string;

    @ManyToOne(() => Profile, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "reporterUserId",
        foreignKeyConstraintName: "FK_capture_report_profile",
    })
    reporter: Relation<Profile>;

    @Column({ type: "varchar", length: 36 })
    reporterUserId: string;

    @Column({ type: "varchar", length: 32 })
    category: CaptureReportCategory;

    @Column({ type: "varchar", length: 500, nullable: true })
    reason: string | null;

    @CreateDateColumn({ type: "datetime", precision: 6 })
    createdAt: Date;
}
