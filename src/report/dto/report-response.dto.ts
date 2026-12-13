import { ApiProperty } from "@nestjs/swagger";
import {
    ReportCategory,
    ReportContentAction,
    ReportSourceType,
    ReportUserAction,
} from "../report.constants";

/**
 * Reported content as it was when the report was filed. Fields absent for a type are also
 * absent here, and a migrated report can have no snapshot at all.
 */
export class ReportTargetSnapshotDto {
    @ApiProperty({ type: String, nullable: true, required: false })
    text?: string | null;

    @ApiProperty({ type: String, nullable: true, required: false })
    username?: string | null;

    @ApiProperty({ type: [String], required: false })
    images?: string[];

    @ApiProperty({ type: Number, nullable: true, required: false })
    gameId?: number | null;

    @ApiProperty({ type: String, nullable: true, required: false })
    rootId?: string | null;
}

/** One row of the staff queue: the newest report on a target plus how many reports it has. */
export class ReportQueueEntryDto {
    @ApiProperty({ description: "Id of the representative report." })
    id: number;

    @ApiProperty()
    reportCount: number;

    @ApiProperty({ enum: ReportSourceType })
    sourceType: ReportSourceType;

    @ApiProperty()
    targetId: string;

    @ApiProperty({
        type: () => ReportTargetSnapshotDto,
        nullable: true,
        description:
            "Null only for reports filed before snapshots were stored.",
    })
    targetSnapshot: ReportTargetSnapshotDto | null;

    @ApiProperty({ description: "Author of the reported content." })
    targetProfileUserId: string;

    @ApiProperty({ enum: ReportCategory })
    category: ReportCategory;

    @ApiProperty({ type: String, nullable: true })
    reason: string | null;

    @ApiProperty({ description: "User who filed the representative report." })
    profileUserId: string;

    @ApiProperty()
    isClosed: boolean;

    @ApiProperty()
    createdAt: Date;
}

/** One report in a detail response, sharing the target and open/closed state. */
export class ReportTargetReportDto {
    @ApiProperty()
    id: number;

    @ApiProperty({ description: "User who filed the report." })
    profileUserId: string;

    @ApiProperty({ enum: ReportCategory })
    category: ReportCategory;

    @ApiProperty({ type: String, nullable: true })
    reason: string | null;

    @ApiProperty()
    createdAt: Date;
}

export class ReportDetailDto {
    @ApiProperty()
    id: number;

    @ApiProperty({ enum: ReportSourceType })
    sourceType: ReportSourceType;

    @ApiProperty()
    targetId: string;

    @ApiProperty({ description: "Author of the reported content." })
    targetProfileUserId: string;

    @ApiProperty({ type: () => ReportTargetSnapshotDto, nullable: true })
    targetSnapshot: ReportTargetSnapshotDto | null;

    @ApiProperty({
        description:
            "Whether the reported content still exists; false for deleted content and migrated lost-* targets.",
    })
    contentExists: boolean;

    @ApiProperty()
    isClosed: boolean;

    @ApiProperty({ enum: ReportContentAction, nullable: true })
    contentAction: ReportContentAction | null;

    @ApiProperty({ enum: ReportUserAction, nullable: true })
    userAction: ReportUserAction | null;

    @ApiProperty({
        type: String,
        nullable: true,
        description: "Staff member who closed the reports.",
    })
    closeProfileUserId: string | null;

    @ApiProperty({
        type: Date,
        nullable: true,
        description: "When the decision was recorded; null while open.",
    })
    decidedAt: Date | null;

    @ApiProperty({
        type: () => [ReportTargetReportDto],
        description:
            "Every report on the same target with the same open or closed state.",
    })
    reports: ReportTargetReportDto[];
}
