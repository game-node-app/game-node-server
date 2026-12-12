import { Body, Controller, Param, Patch, Put, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../../../auth/auth.guard";
import { CollectionsOrderingService } from "./collections-ordering.service";
import { Session } from "../../../auth/session.decorator";
import { CollectionEntryUpdateOrderingDto } from "../dto/collection-entry-update-ordering.dto";
import { CollectionEntryFullOrderingDto } from "../dto/collection-entry-full-ordering.dto";
import type { SessionContainer } from "../../../auth/session.decorator";

@Controller("collections-entries/ordering")
@ApiTags("collections-entries-ordering")
@UseGuards(AuthGuard)
export class CollectionsOrderingController {
    constructor(
        private readonly collectionsOrderingService: CollectionsOrderingService,
    ) {}

    @Patch()
    async updateCollectionEntryOrdering(
        @Session() session: SessionContainer,
        @Body() dto: CollectionEntryUpdateOrderingDto,
    ) {
        return this.collectionsOrderingService.reOrderEntryInCollection(
            session.getUserId(),
            dto,
        );
    }

    @Put(":collectionId")
    async saveCollectionOrder(
        @Session() session: SessionContainer,
        @Param("collectionId") collectionId: string,
        @Body() dto: CollectionEntryFullOrderingDto,
    ) {
        return this.collectionsOrderingService.saveCollectionOrder(
            session.getUserId(),
            collectionId,
            dto,
        );
    }
}
