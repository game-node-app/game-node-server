import {
    Body,
    ClassSerializerInterceptor,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpException,
    HttpStatus,
    Param,
    Post,
    Query,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { CollectionsEntriesService } from "./collections-entries.service";
import { ApiBadRequestResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { Session, SessionContainer } from "../../auth/session.decorator";
import { CreateUpdateCollectionEntryDto } from "./dto/create-update-collection-entry.dto";
import { AuthGuard } from "../../auth/auth.guard";
import { FindCollectionEntriesDto } from "./dto/find-collection-entries.dto";
import { CollectionEntry } from "./entities/collection-entry.entity";
import { CollectionEntryFavoriteStatusDto } from "./dto/collection-entry-favorite-status.dto";
import { PaginationInterceptor } from "../../interceptor/pagination.interceptor";

import { CollectionEntriesPaginatedResponseDto } from "./dto/collection-entries-paginated-response.dto";
import { Public } from "../../auth/public.decorator";
import { FindCollectionEntriesForCollectionIdDto } from "./dto/find-collection-entries-for-collection-id.dto";
import { CollectionEntryVisibilityDto } from "./dto/collection-entry-visibility.dto";
import { CollectionEntryJournalVisibilityDto } from "./dto/collection-entry-journal-visibility.dto";
import { FindOwnCollectionEntriesByGameIdsDto } from "./dto/find-own-collection-entries-by-game-ids.dto";
import { CollectionEntryListItemDto } from "./dto/collection-entry-list-item.dto";

@Controller("collections-entries")
@ApiTags("collections-entries")
@UseGuards(AuthGuard)
@UseInterceptors(ClassSerializerInterceptor)
export class CollectionsEntriesController {
    constructor(private collectionsEntriesService: CollectionsEntriesService) {}

    @Post()
    @HttpCode(201)
    async createOrUpdate(
        @Session() session: SessionContainer,
        @Body() createCollectionEntryDto: CreateUpdateCollectionEntryDto,
    ) {
        return await this.collectionsEntriesService.createOrUpdate(
            session.getUserId(),
            createCollectionEntryDto,
        );
    }

    @Post("own")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: [CollectionEntry] })
    async findOwnEntriesByGameIds(
        @Session() session: SessionContainer,
        @Body() dto: FindOwnCollectionEntriesByGameIdsDto,
    ): Promise<CollectionEntry[]> {
        return await this.collectionsEntriesService.findOwnByGameIds(
            session.getUserId(),
            dto.gameIds,
        );
    }

    @Get(":id")
    @Public()
    async findEntryById(
        @Session() session: SessionContainer | undefined,
        @Param("id") collectionEntryId: string,
    ) {
        return await this.collectionsEntriesService.findOneByIdForViewer(
            session?.getUserId(),
            collectionEntryId,
        );
    }

    @Get(":id/related")
    @Public()
    async findRelatedEntries(
        @Session() session: SessionContainer | undefined,
        @Param("id") collectionEntryId: string,
    ) {
        return await this.collectionsEntriesService.findRelatedEntriesForViewer(
            session?.getUserId(),
            collectionEntryId,
        );
    }

    /**
     * Returns a specific collection entry based on game ID
     * @param session
     * @param gameId
     * @param dto
     */
    @Get("/game/:id")
    @HttpCode(200)
    @ApiBadRequestResponse({ description: "Invalid query" })
    async findOwnEntryByGameId(
        @Session() session: SessionContainer,
        @Param("id") gameId: number,
    ): Promise<CollectionEntry> {
        if (gameId == undefined) {
            throw new HttpException(
                "Invalid query. gameId must be provided.",
                400,
            );
        }
        const userId = session.getUserId();
        return this.collectionsEntriesService.findOneByUserIdAndGameIdOrFail(
            userId,
            gameId,
        );
    }

    @Get(`/library/:userId/game/:gameId`)
    @HttpCode(200)
    @Public()
    async findOneByLibraryIdAndGameId(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Param("gameId") gameId: number,
    ): Promise<CollectionEntry> {
        return this.collectionsEntriesService.findOneByUserIdAndGameIdForViewer(
            session?.getUserId(),
            userId,
            gameId,
        );
    }

    @Get(":id/platforms/icons")
    @Public()
    async getIconsForOwnedPlatforms(
        @Session() session: SessionContainer | undefined,
        @Param("id") collectionEntryId: string,
    ) {
        return this.collectionsEntriesService.findIconsForOwnedPlatformsForViewer(
            session?.getUserId(),
            collectionEntryId,
        );
    }

    @Delete(":id")
    @HttpCode(HttpStatus.NO_CONTENT)
    async deleteOwnEntry(
        @Session() session: SessionContainer,
        @Param("id") entryId: string,
    ) {
        const userId = session.getUserId();
        return await this.collectionsEntriesService.delete(userId, entryId);
    }

    @Post("/game/:id/favorite")
    @HttpCode(HttpStatus.NO_CONTENT)
    async changeFavoriteStatus(
        @Session() session: SessionContainer,
        @Param("id") gameId: number,
        @Body() dto: CollectionEntryFavoriteStatusDto,
    ) {
        const userId = session.getUserId();
        return await this.collectionsEntriesService.changeFavoriteStatus(
            userId,
            gameId,
            dto.isFavorite,
        );
    }

    @Post("/game/:id/visibility")
    @HttpCode(HttpStatus.NO_CONTENT)
    async changeVisibility(
        @Session() session: SessionContainer,
        @Param("id") gameId: number,
        @Body() dto: CollectionEntryVisibilityDto,
    ) {
        return await this.collectionsEntriesService.changeVisibility(
            session.getUserId(),
            gameId,
            dto.visibility,
        );
    }

    @Post("/game/:id/journal-visibility")
    @HttpCode(HttpStatus.NO_CONTENT)
    async changeJournalVisibility(
        @Session() session: SessionContainer,
        @Param("id") gameId: number,
        @Body() dto: CollectionEntryJournalVisibilityDto,
    ) {
        return await this.collectionsEntriesService.changeJournalVisibility(
            session.getUserId(),
            gameId,
            dto.isJournalPrivate,
        );
    }

    @Post("/library/:userId/games")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: [CollectionEntryListItemDto] })
    @Public()
    async findLibraryEntriesByGameIds(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Body() dto: FindOwnCollectionEntriesByGameIdsDto,
    ): Promise<CollectionEntryListItemDto[]> {
        return await this.collectionsEntriesService.findByUserIdAndGameIdsForViewer(
            session?.getUserId(),
            userId,
            dto.gameIds,
        );
    }

    @Get("/library/:id")
    @HttpCode(HttpStatus.OK)
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: CollectionEntriesPaginatedResponseDto,
    })
    @ApiBadRequestResponse({ description: "Invalid query" })
    @Public()
    async findAllByLibraryId(
        @Session() session: SessionContainer | undefined,
        @Param("id") libraryId: string,
        @Query() dto: FindCollectionEntriesDto,
    ) {
        return this.collectionsEntriesService.findAllByUserIdWithPermissions(
            session?.getUserId(),
            libraryId,
            dto,
        );
    }

    @Get("/library/:userId/favorites")
    @HttpCode(HttpStatus.OK)
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: CollectionEntriesPaginatedResponseDto,
    })
    @ApiBadRequestResponse({ description: "Invalid query" })
    @Public()
    async findFavoritesByLibraryId(
        @Session() session: SessionContainer | undefined,
        @Param("userId") libraryId: string,
        @Query() dto: FindCollectionEntriesDto,
    ) {
        return await this.collectionsEntriesService.findFavoritesByUserId(
            session?.getUserId(),
            libraryId,
            dto,
        );
    }

    @Post("/collection/:id")
    @HttpCode(HttpStatus.OK)
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: CollectionEntriesPaginatedResponseDto,
    })
    @ApiBadRequestResponse({ description: "Invalid body" })
    @Public()
    async findAllByCollectionId(
        @Session() session: SessionContainer,
        @Param("id") collectionId: string,
        @Body() dto?: FindCollectionEntriesForCollectionIdDto,
    ): Promise<CollectionEntriesPaginatedResponseDto> {
        return (await this.collectionsEntriesService.findAllByCollectionIdWithPermissions(
            session?.getUserId(),
            collectionId,
            dto,
        )) as unknown as CollectionEntriesPaginatedResponseDto;
    }
}
