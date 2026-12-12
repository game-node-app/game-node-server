import {
    Body,
    Controller,
    Get,
    Param,
    ParseEnumPipe,
    Post,
    Query,
    UseGuards,
} from "@nestjs/common";
import {
    ApiCreatedResponse,
    ApiOkResponse,
    ApiParam,
    ApiTags,
} from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { ImporterService } from "./importer.service";
import { ImporterStatusUpdateRequestDto } from "./dto/importer-status-update-request.dto";
import { Session } from "../auth/session.decorator";
import { EImporterSource } from "./importer.constants";
import { ImporterUnprocessedRequestDto } from "./dto/importer-unprocessed-request.dto";
import { ImporterPaginatedResponseDto } from "./dto/importer-paginated-response.dto";
import { CacheInterceptor, CacheTTL } from "@nestjs/cache-manager";
import { minutes } from "@nestjs/throttler";
import { ImporterBatchStatusRequestDto } from "./dto/importer-batch-status-request.dto";
import { ImporterBatchImportRequestDto } from "./dto/importer-batch-import-request.dto";
import { ImporterBatchImportService } from "./importer-batch-import.service";
import { ImporterBatchImportResponseDto } from "./dto/importer-batch-import-response.dto";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("importer")
@ApiTags("importer")
@UseGuards(AuthGuard)
export class ImporterController {
    constructor(
        private importerService: ImporterService,
        private readonly batchImportService: ImporterBatchImportService,
    ) {}

    @Get(":source")
    @ApiOkResponse({
        type: ImporterPaginatedResponseDto,
    })
    async findUnprocessedEntries(
        @Session() session: SessionContainer,
        @Param("source") source: EImporterSource,
        @Query() dto: ImporterUnprocessedRequestDto,
    ) {
        return this.importerService.findEntriesWithSummary(
            session.getUserId(),
            source,
            dto,
        );
    }

    @Post("status")
    async changeStatus(
        @Session() session: SessionContainer,
        @Body() dto: ImporterStatusUpdateRequestDto,
    ) {
        return this.importerService.changeStatus(session.getUserId(), dto);
    }

    @Post("status/batch")
    async changeStatusBatch(
        @Session() session: SessionContainer,
        @Body() dto: ImporterBatchStatusRequestDto,
    ) {
        return this.importerService.changeStatusBatch(session.getUserId(), dto);
    }

    @Post(":source/import")
    @ApiCreatedResponse({ type: ImporterBatchImportResponseDto })
    @ApiParam({ name: "source", enum: EImporterSource })
    async importBatch(
        @Session() session: SessionContainer,
        @Param("source", new ParseEnumPipe(EImporterSource))
        source: EImporterSource,
        @Body() dto: ImporterBatchImportRequestDto,
    ) {
        return this.batchImportService.import(session.getUserId(), source, dto);
    }
}
