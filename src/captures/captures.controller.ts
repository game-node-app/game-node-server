import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    ParseIntPipe,
    Patch,
    Post,
    Query,
    UploadedFile,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
    ApiAcceptedResponse,
    ApiConsumes,
    ApiCreatedResponse,
    ApiNoContentResponse,
    ApiOkResponse,
    ApiTags,
    ApiTooManyRequestsResponse,
} from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { Session } from "../auth/session.decorator";
import { CAPTURE_MAX_FILE_SIZE_BYTES } from "./captures.constants";
import { CapturesService } from "./captures.service";
import {
    BulkCaptureActionDto,
    BulkCaptureActionResponseDto,
    CaptureCommentResponseDto,
    CaptureFeedQueryDto,
    CaptureProcessingStatusResponseDto,
    CaptureQuotaResponseDto,
    CaptureResponseDto,
    CaptureUploadAcceptedDto,
    CreateCaptureCommentDto,
    DetectCaptureContextRequestDto,
    DetectCaptureContextResponseDto,
    FindGameCapturesQueryDto,
    FindSavedCapturesQueryDto,
    FindUserCapturesQueryDto,
    GameCapturesSummaryResponseDto,
    PaginatedCaptureCommentsResponseDto,
    PaginatedCaptureFeedResponseDto,
    PaginatedCapturesResponseDto,
    PaginatedSavedCapturesResponseDto,
    ReportCaptureDto,
    SteamImportPreviewQueryDto,
    SteamImportPreviewResponseDto,
    UpdateCaptureDto,
    UploadCaptureBodyDto,
    UserCapturesSummaryResponseDto,
} from "./dto/capture.dto";
import {
    CaptureCommentRemovedResponseDto,
    CaptureLikeResponseDto,
    CaptureReportReceiptResponseDto,
    CaptureSaveResponseDto,
    CaptureSpoilerFlagResponseDto,
    FindCaptureCommentsQueryDto,
} from "./dto/capture-interaction.dto";
import type { SessionContainer } from "../auth/session.decorator";

/**
 * Capture (player screenshot) endpoints. Static routes are declared before `:id` so the
 * gallery, feed and importer paths never get swallowed by the single-capture read.
 */
@Controller("captures")
@ApiTags("captures")
@UseGuards(AuthGuard)
export class CapturesController {
    constructor(private readonly capturesService: CapturesService) {}

    @Post("upload")
    @ApiConsumes("multipart/form-data")
    @UseInterceptors(
        FileInterceptor("file", {
            limits: { fileSize: CAPTURE_MAX_FILE_SIZE_BYTES, files: 1 },
        }),
    )
    @HttpCode(HttpStatus.ACCEPTED)
    @ApiAcceptedResponse({ type: CaptureUploadAcceptedDto })
    @ApiTooManyRequestsResponse({
        description:
            "The daily upload limit or the processing backlog limit was reached.",
        schema: {
            example: {
                statusCode: 429,
                code: "CAPTURE_PROCESSING_BACKLOG",
                message: "Too many captures are still processing.",
                processingCount: 30,
                maxProcessing: 30,
                retryAfterSeconds: 5,
            },
        },
    })
    async upload(
        @Session() session: SessionContainer,
        @Body() body: UploadCaptureBodyDto,
        @UploadedFile() file: Express.Multer.File,
    ) {
        return this.capturesService.upload(session.getUserId(), file, body);
    }

    @Post("detect-context")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: DetectCaptureContextResponseDto })
    async detectContext(
        @Session() session: SessionContainer,
        @Body() dto: DetectCaptureContextRequestDto,
    ) {
        return this.capturesService.detectContext(session.getUserId(), dto);
    }

    @Get("quota")
    @ApiOkResponse({ type: CaptureQuotaResponseDto })
    async getQuota(@Session() session: SessionContainer) {
        return this.capturesService.getQuota(session.getUserId());
    }

    @Get("processing")
    @ApiOkResponse({ type: CaptureProcessingStatusResponseDto })
    async getProcessingStatus(@Session() session: SessionContainer) {
        return this.capturesService.getProcessingStatus(session.getUserId());
    }

    @Get("import/steam")
    @ApiOkResponse({ type: SteamImportPreviewResponseDto })
    async getSteamImportPreview(
        @Session() session: SessionContainer,
        @Query() query: SteamImportPreviewQueryDto,
    ) {
        return this.capturesService.getSteamImportPreview(
            session.getUserId(),
            query,
        );
    }

    @Get("feed")
    @Public()
    @ApiOkResponse({ type: PaginatedCaptureFeedResponseDto })
    async getFeed(
        @Session() session: SessionContainer | undefined,
        @Query() query: CaptureFeedQueryDto,
    ) {
        return this.capturesService.getFeed(query, session?.getUserId());
    }

    @Get("user/:userId/summary")
    @Public()
    @ApiOkResponse({ type: UserCapturesSummaryResponseDto })
    async getUserSummary(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
    ) {
        return this.capturesService.getUserSummary(
            userId,
            session?.getUserId(),
        );
    }

    @Get("user/:userId")
    @Public()
    @ApiOkResponse({ type: PaginatedCapturesResponseDto })
    async findAllForUser(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Query() query: FindUserCapturesQueryDto,
    ) {
        return this.capturesService.findAllForUser(
            userId,
            query,
            session?.getUserId(),
        );
    }

    @Get("game/:gameId/summary")
    @Public()
    @ApiOkResponse({ type: GameCapturesSummaryResponseDto })
    async getGameSummary(
        @Session() session: SessionContainer | undefined,
        @Param("gameId", ParseIntPipe) gameId: number,
    ) {
        return this.capturesService.getGameSummary(
            gameId,
            session?.getUserId(),
        );
    }

    @Get("game/:gameId")
    @Public()
    @ApiOkResponse({ type: PaginatedCapturesResponseDto })
    async findAllForGame(
        @Session() session: SessionContainer | undefined,
        @Param("gameId", ParseIntPipe) gameId: number,
        @Query() query: FindGameCapturesQueryDto,
    ) {
        return this.capturesService.findAllForGame(
            gameId,
            query,
            session?.getUserId(),
        );
    }

    @Post("bulk")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: BulkCaptureActionResponseDto })
    async bulkAction(
        @Session() session: SessionContainer,
        @Body() dto: BulkCaptureActionDto,
    ) {
        return this.capturesService.bulkAction(session.getUserId(), dto);
    }

    @Get("saved")
    @ApiOkResponse({ type: PaginatedSavedCapturesResponseDto })
    async findSaved(
        @Session() session: SessionContainer,
        @Query() query: FindSavedCapturesQueryDto,
    ) {
        return this.capturesService.findSaved(session.getUserId(), query);
    }

    @Get(":id")
    @Public()
    @ApiOkResponse({ type: CaptureResponseDto })
    async findOneById(
        @Session() session: SessionContainer | undefined,
        @Param("id") id: string,
    ) {
        return this.capturesService.findOneById(id, session?.getUserId());
    }

    @Patch(":id")
    @ApiOkResponse({ type: CaptureResponseDto })
    async update(
        @Session() session: SessionContainer,
        @Param("id") id: string,
        @Body() dto: UpdateCaptureDto,
    ) {
        return this.capturesService.update(session.getUserId(), id, dto);
    }

    @Delete(":id")
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiNoContentResponse()
    async remove(
        @Session() session: SessionContainer,
        @Param("id") id: string,
    ) {
        await this.capturesService.remove(session.getUserId(), id);
    }

    @Post(":id/like")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: CaptureLikeResponseDto })
    async like(@Session() session: SessionContainer, @Param("id") id: string) {
        return this.capturesService.like(session.getUserId(), id);
    }

    @Delete(":id/like")
    @ApiOkResponse({ type: CaptureLikeResponseDto })
    async unlike(
        @Session() session: SessionContainer,
        @Param("id") id: string,
    ) {
        return this.capturesService.unlike(session.getUserId(), id);
    }

    @Post(":id/save")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: CaptureSaveResponseDto })
    async save(@Session() session: SessionContainer, @Param("id") id: string) {
        return this.capturesService.save(session.getUserId(), id);
    }

    @Delete(":id/save")
    @ApiOkResponse({ type: CaptureSaveResponseDto })
    async unsave(
        @Session() session: SessionContainer,
        @Param("id") id: string,
    ) {
        return this.capturesService.unsave(session.getUserId(), id);
    }

    @Get(":id/comments")
    @Public()
    @ApiOkResponse({ type: PaginatedCaptureCommentsResponseDto })
    async listComments(
        @Session() session: SessionContainer | undefined,
        @Param("id") id: string,
        @Query() query: FindCaptureCommentsQueryDto,
    ) {
        return this.capturesService.listComments(
            id,
            query.offset,
            query.limit,
            session?.getUserId(),
        );
    }

    @Post(":id/comments")
    @ApiCreatedResponse({ type: CaptureCommentResponseDto })
    async addComment(
        @Session() session: SessionContainer,
        @Param("id") id: string,
        @Body() dto: CreateCaptureCommentDto,
    ) {
        return this.capturesService.addComment(session.getUserId(), id, dto);
    }

    @Delete(":id/comments/:commentId")
    @ApiOkResponse({ type: CaptureCommentRemovedResponseDto })
    async deleteComment(
        @Session() session: SessionContainer,
        @Param("id") id: string,
        @Param("commentId") commentId: string,
    ) {
        return this.capturesService.deleteComment(
            session.getUserId(),
            id,
            commentId,
        );
    }

    @Post(":id/flag-spoiler")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: CaptureSpoilerFlagResponseDto })
    async flagSpoiler(
        @Session() session: SessionContainer,
        @Param("id") id: string,
    ) {
        return this.capturesService.flagSpoiler(session.getUserId(), id);
    }

    @Post(":id/report")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: CaptureReportReceiptResponseDto })
    async reportCapture(
        @Session() session: SessionContainer,
        @Param("id") id: string,
        @Body() dto: ReportCaptureDto,
    ) {
        return this.capturesService.reportCapture(session.getUserId(), id, dto);
    }
}
