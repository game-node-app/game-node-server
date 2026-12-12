import {
    Body,
    Controller,
    HttpCode,
    HttpStatus,
    Post,
    UseGuards,
} from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../../../auth/auth.guard";
import { Session } from "../../../auth/session.decorator";
import { CollectionsEntriesBulkService } from "./collections-entries-bulk.service";
import {
    BulkCollectionEntriesDto,
    BulkCollectionEntriesResponseDto,
} from "./dto/bulk-collection-entries.dto";
import type { SessionContainer } from "../../../auth/session.decorator";

@Controller("collections-entries")
@ApiTags("collections-entries")
@UseGuards(AuthGuard)
export class CollectionsEntriesBulkController {
    constructor(
        private readonly collectionsEntriesBulkService: CollectionsEntriesBulkService,
    ) {}

    @Post("bulk")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: BulkCollectionEntriesResponseDto })
    async apply(
        @Session() session: SessionContainer,
        @Body() dto: BulkCollectionEntriesDto,
    ): Promise<BulkCollectionEntriesResponseDto> {
        return this.collectionsEntriesBulkService.apply(
            session.getUserId(),
            dto,
        );
    }
}
