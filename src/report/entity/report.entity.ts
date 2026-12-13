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
import {
    ReportCategory,
    ReportContentAction,
    ReportSourceType,
    ReportUserAction,
} from "../report.constants";
import type { ReportTargetSnapshot } from "../report.constants";

@Entity()
// The staff queue groups by target: WHERE sourceType = ? AND isClosed = ? GROUP BY targetId.
@Index("IDX_report_source_target", ["sourceType", "targetId"])
export class Report {
    @PrimaryGeneratedColumn()
    id: number;

    @Column({
        type: String,
        nullable: false,
    })
    sourceType: ReportSourceType;

    @Column({
        type: String,
        nullable: false,
    })
    category: ReportCategory;

    /**
     * Id of the reported content in its own table. No foreign key on purpose: a deleted target
     * keeps its reports, and the snapshot still describes it.
     */
    @Column({
        type: "varchar",
        length: 36,
        nullable: false,
    })
    targetId: string;

    /**
     * Content as it was when reported. Null only for reports filed before it was stored.
     */
    @Column({
        type: "json",
        nullable: true,
    })
    targetSnapshot: ReportTargetSnapshot | null;

    /**
     * User-submitted reason for report.
     */
    @Column({
        type: "longtext",
        nullable: true,
    })
    reason: string | null;

    /**
     * Author of the reported content.
     */
    @ManyToOne(() => Profile, {
        nullable: false,
        onDelete: "CASCADE",
    })
    targetProfile: Relation<Profile>;
    @Column({
        nullable: false,
    })
    targetProfileUserId: string;

    /**
     * User responsible for report.
     */
    @ManyToOne(() => Profile, {
        nullable: false,
        onDelete: "CASCADE",
    })
    profile: Relation<Profile>;
    @Column()
    profileUserId: string;

    /**
     * User responsible for closing this report. Kept as evidence when their account is deleted.
     */
    @ManyToOne(() => Profile, {
        nullable: true,
        onDelete: "SET NULL",
    })
    @JoinColumn({
        name: "closeProfileUserId",
        foreignKeyConstraintName: "FK_report_close_profile",
    })
    closeProfile: Relation<Profile> | null;
    @Column({
        nullable: true,
    })
    closeProfileUserId: string | null;

    @Column({
        nullable: false,
        default: false,
    })
    isClosed: boolean;

    /**
     * Decision taken on the content when closing this report. Null while open.
     */
    @Column({
        nullable: true,
        type: "varchar",
        length: 16,
    })
    contentAction: ReportContentAction | null;

    /**
     * Decision taken on the author when closing this report. Null while open.
     */
    @Column({
        nullable: true,
        type: "varchar",
        length: 16,
    })
    userAction: ReportUserAction | null;

    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;
}
