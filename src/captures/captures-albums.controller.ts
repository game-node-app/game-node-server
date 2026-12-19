import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    UseGuards,
} from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { Session } from "../auth/session.decorator";
import { CapturesAlbumsService } from "./captures-albums.service";
import {
    AddCaptureAlbumItemsDto,
    CaptureAlbumDetailDto,
    CaptureAlbumSummaryDto,
    CreateCaptureAlbumDto,
    UpdateCaptureAlbumDto,
} from "./dto/capture.dto";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("captures/albums")
@ApiTags("captures")
@UseGuards(AuthGuard)
export class CapturesAlbumsController {
    constructor(
        private readonly capturesAlbumsService: CapturesAlbumsService,
    ) {}

    @Get("user/:userId")
    @Public()
    @ApiOkResponse({ type: [CaptureAlbumSummaryDto] })
    listUserAlbums(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
    ) {
        return this.capturesAlbumsService.listUserAlbums(
            userId,
            session?.getUserId(),
        );
    }

    @Post()
    @ApiCreatedResponse({ type: CaptureAlbumDetailDto })
    createAlbum(
        @Session() session: SessionContainer,
        @Body() dto: CreateCaptureAlbumDto,
    ) {
        return this.capturesAlbumsService.createAlbum(session.getUserId(), dto);
    }

    @Get(":albumId")
    @Public()
    @ApiOkResponse({ type: CaptureAlbumDetailDto })
    getAlbumDetail(
        @Session() session: SessionContainer | undefined,
        @Param("albumId") albumId: string,
    ) {
        return this.capturesAlbumsService.getAlbumDetail(
            albumId,
            session?.getUserId(),
        );
    }

    @Patch(":albumId")
    @ApiOkResponse({ type: CaptureAlbumDetailDto })
    updateAlbum(
        @Session() session: SessionContainer,
        @Param("albumId") albumId: string,
        @Body() dto: UpdateCaptureAlbumDto,
    ) {
        return this.capturesAlbumsService.updateAlbum(
            session.getUserId(),
            albumId,
            dto,
        );
    }

    @Post(":albumId/items")
    @ApiCreatedResponse({ type: CaptureAlbumDetailDto })
    addAlbumItems(
        @Session() session: SessionContainer,
        @Param("albumId") albumId: string,
        @Body() dto: AddCaptureAlbumItemsDto,
    ) {
        return this.capturesAlbumsService.addAlbumItems(
            session.getUserId(),
            albumId,
            dto,
        );
    }

    @Delete(":albumId/items/:itemId")
    @ApiOkResponse({ type: CaptureAlbumDetailDto })
    removeAlbumItem(
        @Session() session: SessionContainer,
        @Param("albumId") albumId: string,
        @Param("itemId") itemId: string,
    ) {
        return this.capturesAlbumsService.removeAlbumItem(
            session.getUserId(),
            albumId,
            itemId,
        );
    }

    @Delete(":albumId")
    @HttpCode(HttpStatus.NO_CONTENT)
    deleteAlbum(
        @Session() session: SessionContainer,
        @Param("albumId") albumId: string,
    ) {
        return this.capturesAlbumsService.deleteAlbum(
            session.getUserId(),
            albumId,
        );
    }
}
