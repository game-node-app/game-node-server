import {
    Body,
    Controller,
    Get,
    HttpCode,
    Param,
    Post,
    Put,
    Query,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { PlaytimeService } from "./playtime.service";
import {
    FindAllPlaytimeByGameIdRequestDto,
    FindAllPlaytimeRequestDto,
    FindAllPlaytimeResponseDto,
    FindPlaytimeOptionsDto,
} from "./dto/find-all-playtime.dto";
import { PaginationInterceptor } from "../interceptor/pagination.interceptor";
import { FindAllPlaytimeFiltersDto } from "./dto/find-all-playtime-filters.dto";
import { HttpStatusCode } from "axios";
import { SubmitUserPlaytimeDto } from "./dto/create-user-playtime.dto";
import {
    FindDesktopPlaytimeResponseDto,
    SubmitDesktopPlaytimeDto,
    SubmitDesktopPlaytimeResponseDto,
} from "./dto/desktop-playtime.dto";
import { DesktopPlaytimeService } from "./desktop-playtime.service";
import { Session } from "../auth/session.decorator";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { LibraryAccessService } from "../libraries/library-access.service";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("playtime")
@ApiTags("playtime")
@UseGuards(AuthGuard)
export class PlaytimeController {
    constructor(
        private readonly playtimeService: PlaytimeService,
        private readonly libraryAccessService: LibraryAccessService,
        private readonly desktopPlaytimeService: DesktopPlaytimeService,
    ) {}

    @Get("user/:userId/:gameId/accumulated")
    @Public()
    async findAccumulatedForUserIdAndGameId(
        @Session() session: SessionContainer | undefined,
        @Param() dto: FindAllPlaytimeByGameIdRequestDto,
    ) {
        return this.playtimeService.findAccumulatedForUserIdAndGameId(
            dto.userId,
            dto.gameId,
            await this.libraryAccessService.resolve(
                session?.getUserId(),
                dto.userId,
            ),
        );
    }

    @Get("user/:userId/:gameId")
    @Public()
    async findAllByUserIdAndGameId(
        @Session() session: SessionContainer | undefined,
        @Param() dto: FindAllPlaytimeByGameIdRequestDto,
    ) {
        return this.playtimeService.findAllByUserIdAndGameId(
            dto.userId,
            dto.gameId,
            await this.libraryAccessService.resolve(
                session?.getUserId(),
                dto.userId,
            ),
        );
    }

    @Get("user/:userId")
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: FindAllPlaytimeResponseDto,
    })
    @Public()
    async findAllByUserId(
        @Session() session: SessionContainer | undefined,
        @Param() dto: FindAllPlaytimeRequestDto,
        @Query() options?: FindPlaytimeOptionsDto,
    ) {
        return this.playtimeService.findAllByUserId(
            dto.userId,
            options,
            await this.libraryAccessService.resolve(
                session?.getUserId(),
                dto.userId,
            ),
        );
    }

    @Post()
    @HttpCode(HttpStatusCode.Created)
    async submit(
        @Session() session: SessionContainer,
        @Body() dto: SubmitUserPlaytimeDto,
    ) {
        await this.playtimeService.submit(session.getUserId(), dto);
    }

    /** Counters of all GameNode Desktop installations of the signed-in user. */
    @Get("desktop")
    @ApiOkResponse({ type: FindDesktopPlaytimeResponseDto })
    async findDesktop(@Session() session: SessionContainer) {
        return this.desktopPlaytimeService.find(session.getUserId());
    }

    /**
     * Sets the counters named in the request to their present lifetime totals.
     * Counters that are not named stay as they are, so a retry changes nothing.
     */
    @Put("desktop")
    @ApiOkResponse({ type: SubmitDesktopPlaytimeResponseDto })
    async submitDesktop(
        @Session() session: SessionContainer,
        @Body() dto: SubmitDesktopPlaytimeDto,
    ) {
        return this.desktopPlaytimeService.submit(session.getUserId(), dto);
    }

    @Post("user/:userId")
    @UseInterceptors(PaginationInterceptor)
    @ApiCreatedResponse({
        type: FindAllPlaytimeResponseDto,
    })
    @Public()
    async findAllByUserIdWithFilters(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Body() dto: FindAllPlaytimeFiltersDto,
    ) {
        return (await this.playtimeService.findAllByUserIdWithFilters(
            userId,
            dto,
            await this.libraryAccessService.resolve(
                session?.getUserId(),
                userId,
            ),
        )) as unknown as FindAllPlaytimeResponseDto;
    }
}
