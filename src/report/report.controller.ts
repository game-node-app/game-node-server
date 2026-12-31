import {
    Body,
    Controller,
    Get,
    Param,
    Post,
    Query,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { ReportService } from "./report.service";
import { Session } from "../auth/session.decorator";
import { AuthGuard } from "../auth/auth.guard";
import { CreateReportRequestDto } from "./dto/create-report-request.dto";
import { Roles } from "../auth/roles.decorator";
import { EUserRoles } from "../utils/constants";
import { PaginationInterceptor } from "../interceptor/pagination.interceptor";
import { PaginatedReportResponseDto } from "./dto/paginated-report-response.dto";
import { FindLatestReportRequestDto } from "./dto/find-report-request.dto";
import { HandleReportRequestDto } from "./dto/handle-report-request.dto";
import { ReportDetailDto } from "./dto/report-response.dto";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("report")
@ApiTags("report")
@UseGuards(AuthGuard)
@Roles([EUserRoles.MOD, EUserRoles.ADMIN])
export class ReportController {
    constructor(private readonly reportService: ReportService) {}

    @Get()
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: PaginatedReportResponseDto,
    })
    async findAllByLatest(@Query() dto: FindLatestReportRequestDto) {
        return this.reportService.findAllByLatest(dto);
    }

    @Get(":id")
    @ApiOkResponse({
        type: ReportDetailDto,
    })
    async findOneById(@Param("id") reportId: number) {
        return this.reportService.findDetailById(reportId);
    }

    @Post()
    // Any signed-in account may report; roles are not hierarchical, so staff must be listed too.
    @Roles(Object.values(EUserRoles))
    async create(
        @Session() session: SessionContainer,
        @Body() dto: CreateReportRequestDto,
    ) {
        await this.reportService.create(session.getUserId(), dto);
    }

    @Post(":id/handle")
    async handle(
        @Session() session: SessionContainer,
        @Param("id") reportId: number,
        @Body() dto: HandleReportRequestDto,
    ) {
        await this.reportService.handle(session.getUserId(), reportId, dto);
    }
}
