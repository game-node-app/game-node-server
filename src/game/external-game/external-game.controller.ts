import {
    Body,
    Controller,
    ForbiddenException,
    Get,
    Param,
    ParseIntPipe,
    Post,
    Query,
    UnauthorizedException,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { AuthGuard } from "../../auth/auth.guard";
import { parseRoles } from "../../auth/auth.service";
import { Session } from "../../auth/session.decorator";
import { Public } from "../../auth/public.decorator";
import { ExternalGameService } from "./external-game.service";
import { Roles } from "../../auth/roles.decorator";
import { EUserRoles } from "../../utils/constants";
import { SubmitExternalGameDto } from "./dto/submit-external-game.dto";
import {
    FindExternalGamesRequestDto,
    FindExternalGamesResponseDto,
} from "./dto/find-external-games.dto";
import {
    FindUnmappedExternalGamesRequestDto,
    FindUnmappedExternalGamesResponseDto,
} from "./dto/find-unmapped-external-games.dto";
import { PaginationInterceptor } from "../../interceptor/pagination.interceptor";
import { ApiOkResponse } from "@nestjs/swagger";
import type { SessionContainer } from "../../auth/session.decorator";

@Controller("game/external")
@UseGuards(AuthGuard)
export class ExternalGameController {
    constructor(private readonly externalGameService: ExternalGameService) {}

    /**
     * Anyone may look up exact category + store IDs (`category` with `uids`);
     * the unfiltered catalog listing stays limited to signed-in moderators and admins.
     */
    @Get()
    @Public()
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: FindExternalGamesResponseDto,
    })
    public async findAll(
        @Query() dto: FindExternalGamesRequestDto,
        @Session() session: SessionContainer | undefined,
    ) {
        if (dto.uids === undefined) {
            if (!session) throw new UnauthorizedException();
            const roles = parseRoles(session.user.role);
            if (
                ![EUserRoles.MOD, EUserRoles.ADMIN].some((role) =>
                    roles.includes(role),
                )
            )
                throw new ForbiddenException();
        }
        return (await this.externalGameService.findAll(
            dto,
        )) as unknown as FindExternalGamesResponseDto;
    }

    @Get("unmapped")
    @Roles([EUserRoles.MOD, EUserRoles.ADMIN])
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: FindUnmappedExternalGamesResponseDto,
    })
    public async findUnmappedEntries(
        @Query() dto: FindUnmappedExternalGamesRequestDto,
    ) {
        return (await this.externalGameService.getUnmappedGames(
            dto,
        )) as unknown as FindUnmappedExternalGamesResponseDto;
    }

    @Post("unmapped/:id/dismiss")
    @Roles([EUserRoles.MOD, EUserRoles.ADMIN])
    public async dismissUnmappedEntry(@Param("id", ParseIntPipe) id: number) {
        return this.externalGameService.dismissUnmappedGame(id);
    }

    @Post()
    @Roles([EUserRoles.MOD, EUserRoles.ADMIN])
    public async submitExternalGame(@Body() dto: SubmitExternalGameDto) {
        return this.externalGameService.submit(dto);
    }
}
