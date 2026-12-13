import {
    Body,
    Controller,
    HttpCode,
    HttpStatus,
    Param,
    Post,
    UseGuards,
} from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Session } from "../auth/session.decorator";
import { ReportCaptureDto } from "../captures/dto/capture.dto";
import { CaptureReportReceiptResponseDto } from "../captures/dto/capture-interaction.dto";
import { ReportSourceType } from "./report.constants";
import { ReportService } from "./report.service";
import type { SessionContainer } from "../auth/session.decorator";

/**
 * Released apps report captures here; it lives in the report module because that module
 * owns removal and the capture module cannot depend on it (design decision 5).
 */
@Controller("captures")
@ApiTags("captures")
@UseGuards(AuthGuard)
export class CaptureReportController {
    constructor(private readonly reportService: ReportService) {}

    @Post(":id/report")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: CaptureReportReceiptResponseDto })
    async reportCapture(
        @Session() session: SessionContainer,
        @Param("id") id: string,
        @Body() dto: ReportCaptureDto,
    ) {
        await this.reportService.create(session.getUserId(), {
            sourceType: ReportSourceType.CAPTURE,
            sourceId: id,
            category: dto.category,
            reason: dto.reason?.trim() || undefined,
        });
        return { reported: true };
    }
}
