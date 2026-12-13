import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Report } from "./entity/report.entity";
import { DataSource, In, Repository } from "typeorm";
import { CreateReportRequestDto } from "./dto/create-report-request.dto";
import {
    ReportContentAction,
    ReportSourceType,
    ReportUserAction,
    ReportCategory,
} from "./report.constants";
import { FindLatestReportRequestDto } from "./dto/find-report-request.dto";
import { buildBaseFindOptions } from "../utils/buildBaseFindOptions";
import { ReviewsService } from "../reviews/reviews.service";
import { HandleReportRequestDto } from "./dto/handle-report-request.dto";
import { AuthService } from "../auth/auth.service";
import { EUserRoles } from "../utils/constants";
import { CommentService } from "../comment/comment.service";
import { PostsService } from "../posts/posts.service";
import { CapturesService } from "../captures/captures.service";
import { ProfileService } from "../profile/profile.service";
import { appendNotificationIntent } from "../notifications/notifications-outbox.service";
import {
    buildReportTargetHandlers,
    ReportTargetHandler,
} from "./report-target.handlers";
import {
    ReportDetailDto,
    ReportQueueEntryDto,
} from "./dto/report-response.dto";
import type { ReportTargetSnapshot } from "./report.constants";

export const SUSPENSION_DURATION_MS = 14 * 24 * 60 * 60 * 1000;

@Injectable()
export class ReportService {
    private logger = new Logger(ReportService.name);
    readonly handlers: Record<ReportSourceType, ReportTargetHandler>;

    constructor(
        @InjectRepository(Report)
        private readonly reportRepository: Repository<Report>,
        private readonly reviewsService: ReviewsService,
        private readonly postsService: PostsService,
        private readonly commentService: CommentService,
        private readonly capturesService: CapturesService,
        private readonly profileService: ProfileService,
        private readonly dataSource: DataSource,
        private readonly authService: AuthService,
    ) {
        this.handlers = buildReportTargetHandlers({
            dataSource,
            reviewsService,
            postsService,
            commentService,
            capturesService,
            profileService,
        });
    }

    findOneById(reportId: number) {
        return this.reportRepository.findOne({
            where: {
                id: reportId,
            },
        });
    }

    async findOneByIdOrFail(reportId: number) {
        const report = await this.findOneById(reportId);
        if (!report) {
            throw new HttpException(
                "No report for given parameters found",
                HttpStatus.NOT_FOUND,
            );
        }
        return report;
    }

    async create(userId: string, dto: CreateReportRequestDto) {
        const { sourceType, sourceId, category, reason } = dto;
        const handler = this.handlers[sourceType];
        if (!handler) {
            throw new HttpException(
                "Unmapped report source type!",
                HttpStatus.BAD_REQUEST,
            );
        }

        const target = await handler.find(sourceId, userId);
        if (!target) {
            throw new HttpException(
                "Reported content not found",
                HttpStatus.NOT_FOUND,
            );
        }
        if (target.authorId === userId) {
            throw new HttpException(
                "User can't report its own content.",
                HttpStatus.BAD_REQUEST,
            );
        }

        const alreadyOpen = await this.reportRepository.exists({
            where: {
                profileUserId: userId,
                sourceType,
                targetId: sourceId,
                isClosed: false,
            },
        });
        if (alreadyOpen) return;

        try {
            await this.reportRepository.insert(
                this.reportRepository.create({
                    profileUserId: userId,
                    sourceType,
                    category,
                    reason: reason ?? null,
                    targetId: sourceId,
                    targetSnapshot: target.snapshot,
                    targetProfileUserId: target.authorId,
                }),
            );
        } catch (err: unknown) {
            this.logger.error(err);
            throw new HttpException(
                "Failed to create Report. Please check request parameters.",
                HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }
    }

    /** Reports filed against a user, newest first; used by the staff user lookup. */
    async findAllByTargetProfileUserId(
        targetProfileUserId: string,
        dto?: { offset?: number; limit?: number },
    ) {
        return this.reportRepository.findAndCount({
            where: { targetProfileUserId },
            order: { createdAt: "DESC" },
            take: dto?.limit ?? 20,
            skip: dto?.offset ?? 0,
        });
    }

    /**
     * Staff queue: one entry per (sourceType, targetId, isClosed), represented by its newest
     * report and counted by reports. Ordered newest first; the id breaks ties so pages are stable.
     */
    async findAllByLatest(
        dto: FindLatestReportRequestDto,
    ): Promise<[ReportQueueEntryDto[], number]> {
        const { take, skip } = buildBaseFindOptions<Report>(dto);
        const openOnly = dto?.includeClosed ? "" : "WHERE r.isClosed = 0";
        const rows: Array<Record<string, unknown>> =
            await this.dataSource.query(
                `SELECT ranked.* FROM (
                 SELECT r.*,
                     COUNT(*) OVER (
                         PARTITION BY r.sourceType, r.targetId, r.isClosed
                     ) AS reportCount,
                     ROW_NUMBER() OVER (
                         PARTITION BY r.sourceType, r.targetId, r.isClosed
                         ORDER BY r.createdAt DESC, r.id DESC
                     ) AS rn
                 FROM report r
                 ${openOnly}
             ) ranked
             WHERE ranked.rn = 1
             ORDER BY ranked.createdAt DESC, ranked.id DESC
             LIMIT ? OFFSET ?`,
                [take, skip],
            );
        const [counted] = await this.dataSource.query(
            `SELECT COUNT(*) AS total FROM (
                 SELECT 1 FROM report r ${openOnly}
                 GROUP BY r.sourceType, r.targetId, r.isClosed
             ) grouped`,
        );
        return [
            rows.map((row) => this.toQueueEntry(row)),
            Number(counted.total),
        ];
    }

    /**
     * Staff detail: what was reported, whether it still exists, the decision if closed and every
     * report on the same target with the same open or closed state.
     */
    async findDetailById(reportId: number): Promise<ReportDetailDto> {
        const report = await this.findOneByIdOrFail(reportId);
        const [target, reports] = await Promise.all([
            this.handlers[report.sourceType].find(report.targetId),
            this.reportRepository.find({
                where: {
                    sourceType: report.sourceType,
                    targetId: report.targetId,
                    isClosed: report.isClosed,
                },
                order: { createdAt: "ASC", id: "ASC" },
            }),
        ]);
        return {
            id: report.id,
            sourceType: report.sourceType,
            targetId: report.targetId,
            targetProfileUserId: report.targetProfileUserId,
            targetSnapshot: report.targetSnapshot,
            contentExists: target !== null,
            isClosed: report.isClosed,
            contentAction: report.contentAction,
            userAction: report.userAction,
            closeProfileUserId: report.closeProfileUserId,
            decidedAt: report.isClosed ? report.updatedAt : null,
            reports: reports.map((entry) => ({
                id: entry.id,
                profileUserId: entry.profileUserId,
                category: entry.category,
                reason: entry.reason,
                createdAt: entry.createdAt,
            })),
        };
    }

    async handle(
        handlerUserId: string,
        reportId: number,
        dto: HandleReportRequestDto,
    ): Promise<void> {
        const report = await this.findOneByIdOrFail(reportId);
        const { contentAction, userAction } = dto;
        const handler = this.handlers[report.sourceType];
        const removesContent = contentAction === ReportContentAction.REMOVE;

        if (report.isClosed) {
            throw new HttpException(
                "Report is already closed. No further action needed.",
                HttpStatus.BAD_REQUEST,
            );
        }

        if (removesContent && !handler?.remove) {
            throw new HttpException(
                "The reported content type cannot be removed.",
                HttpStatus.BAD_REQUEST,
            );
        }

        if (
            userAction === ReportUserAction.BAN &&
            !(await this.authService.getUserRoles(handlerUserId)).includes(
                EUserRoles.ADMIN,
            )
        ) {
            throw new HttpException(
                "Only users with an admin role can issue bans.",
                HttpStatus.BAD_REQUEST,
            );
        }

        // Lockout goes first: if the transaction below fails the reports stay open, and a retry re-applies it idempotently.
        if (
            userAction === ReportUserAction.SUSPEND ||
            userAction === ReportUserAction.BAN
        ) {
            await this.authService.lockOut(report.targetProfileUserId, {
                reason: `Report ${report.id}`,
                expiresIn:
                    userAction === ReportUserAction.SUSPEND
                        ? SUSPENSION_DURATION_MS
                        : undefined,
            });
        }

        const notificationAction =
            userAction === ReportUserAction.NONE
                ? ("content_removed" as const)
                : userAction === ReportUserAction.SUSPEND
                  ? ("suspension" as const)
                  : userAction;

        const cleanup = await this.dataSource.transaction(async (manager) => {
            const reportRepository = manager.getRepository(Report);
            // Locking reads in one order are what makes two decisions on the same target
            // serialize: the first commits, the second then sees no open report and gets a 400.
            const openReports = await reportRepository.find({
                where: {
                    sourceType: report.sourceType,
                    targetId: report.targetId,
                    isClosed: false,
                },
                order: { createdAt: "ASC", id: "ASC" },
                lock: { mode: "pessimistic_write" },
            });
            if (!openReports.some((entry) => entry.id === reportId)) {
                throw new HttpException(
                    "Report is already closed or does not exist",
                    HttpStatus.BAD_REQUEST,
                );
            }

            // Already gone counts as removed: a report can outlive its target.
            const afterCommit =
                removesContent && handler?.remove
                    ? await handler.remove(
                          manager,
                          report.targetProfileUserId,
                          report.targetId,
                      )
                    : undefined;

            await reportRepository.update(
                { id: In(openReports.map((entry) => entry.id)) },
                {
                    isClosed: true,
                    closeProfileUserId: handlerUserId,
                    contentAction,
                    userAction,
                },
            );

            // A dismissal changes nothing for the author; every other decision is one outcome.
            if (!removesContent && userAction === ReportUserAction.NONE)
                return afterCommit;

            await appendNotificationIntent(manager, {
                eventType: "moderation.applied",
                eventVersion: 1,
                occurredAt: new Date(),
                recipientUserId: report.targetProfileUserId,
                actorUserId: null,
                payload: {
                    reportId: report.id,
                    action: notificationAction,
                    contentRemoved: removesContent,
                },
            });
            return afterCommit;
        });

        if (!cleanup) return;
        try {
            await cleanup();
        } catch (error) {
            // The database result is committed; a failed storage cleanup must not fail the request.
            this.logger.error(error);
        }
    }

    private toQueueEntry(row: Record<string, unknown>): ReportQueueEntryDto {
        return {
            id: Number(row.id),
            reportCount: Number(row.reportCount),
            sourceType: row.sourceType as ReportSourceType,
            targetId: String(row.targetId),
            targetSnapshot: this.parseSnapshot(row.targetSnapshot),
            targetProfileUserId: String(row.targetProfileUserId),
            category: row.category as ReportCategory,
            reason: (row.reason as string | null) ?? null,
            profileUserId: String(row.profileUserId),
            isClosed: Boolean(Number(row.isClosed)),
            createdAt: new Date(row.createdAt as string),
        };
    }

    /** A raw JSON column arrives parsed or as text depending on the driver. */
    private parseSnapshot(value: unknown): ReportTargetSnapshot | null {
        if (typeof value === "string") {
            return JSON.parse(value) as ReportTargetSnapshot;
        }
        return (value as ReportTargetSnapshot | null) ?? null;
    }
}
