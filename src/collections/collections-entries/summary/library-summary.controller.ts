import {
    ClassSerializerInterceptor,
    Controller,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Query,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { ApiBadRequestResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { Session } from "../../../auth/session.decorator";
import { AuthGuard } from "../../../auth/auth.guard";
import { Public } from "../../../auth/public.decorator";
import { LibrarySummaryService } from "./library-summary.service";
import { FindLibrarySummaryDto } from "./dto/find-library-summary.dto";
import { LibrarySummaryResponseDto } from "./dto/library-summary-response.dto";
import type { SessionContainer } from "../../../auth/session.decorator";

@Controller("collections-entries/library")
@ApiTags("collections-entries")
@UseGuards(AuthGuard)
@UseInterceptors(ClassSerializerInterceptor)
export class LibrarySummaryController {
    constructor(
        private readonly librarySummaryService: LibrarySummaryService,
    ) {}

    @Get(":userId/summary")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: LibrarySummaryResponseDto })
    @ApiBadRequestResponse({ description: "Invalid query" })
    @Public()
    async findSummary(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Query() dto: FindLibrarySummaryDto,
    ): Promise<LibrarySummaryResponseDto> {
        return this.librarySummaryService.findSummary(
            session?.getUserId(),
            userId,
            dto,
        );
    }
}
