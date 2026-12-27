import {
    Body,
    Controller,
    Get,
    Header,
    HttpCode,
    Param,
    ParseIntPipe,
    Post,
    Query,
    Req,
    UseInterceptors,
} from "@nestjs/common";
import type { Request } from "express";
import { GameRepositoryService } from "./game-repository.service";
import { GameRepositoryFindAllDto } from "./dto/game-repository-find-all.dto";
import { GameRepositoryFindOneDto } from "./dto/game-repository-find-one.dto";
import { GameRelatedGamesResponseDto } from "./dto/game-related-games.dto";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import {
    FindGamesByCollectionTypeRequestDto,
    FindGamesByCollectionTypeResponseDto,
    GameRepositoryCollectionType,
} from "./dto/game-repository-collection.dto";
import {
    GameReleaseCalendarRequestDto,
    GameReleaseCalendarResponseDto,
} from "./dto/game-release-calendar.dto";
import { PaginationInterceptor } from "../../interceptor/pagination.interceptor";
import { AuthService } from "../../auth/auth.service";
import { GameCoverService } from "../game-cover/game-cover.service";

@Controller("game/repository")
@ApiTags("game-repository")
export class GameRepositoryController {
    constructor(
        private readonly gameRepositoryService: GameRepositoryService,
        private readonly gameCoverService: GameCoverService,
        private readonly authService: AuthService,
    ) {}

    @Get("resource")
    @Header(
        "Cache-Control",
        "public, max-age=3600, stale-while-revalidate=86400",
    )
    async getResource(@Query("resourceName") resourceName: string) {
        return await this.gameRepositoryService.getResource(resourceName);
    }

    @Post("collection")
    // A read: answer 200 as documented, so the spec has no untyped 201 response.
    @HttpCode(200)
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: FindGamesByCollectionTypeResponseDto,
    })
    async getGameIdsByCollectionType(
        @Body() dto: FindGamesByCollectionTypeRequestDto,
    ) {
        return await this.gameRepositoryService.findGamesByCollectionType(dto);
    }

    /** Release count and first games of each day; page through one day with the `upcoming` collection. */
    @Get("release-calendar")
    @Header("Cache-Control", "public, max-age=300, stale-while-revalidate=3600")
    @ApiOkResponse({ type: GameReleaseCalendarResponseDto })
    getReleaseCalendar(@Query() dto: GameReleaseCalendarRequestDto) {
        return this.gameRepositoryService.findReleaseCalendar(dto);
    }

    @Get(":id/platforms/icon")
    @HttpCode(200)
    @Header("Cache-Control", "public, max-age=300, stale-while-revalidate=3600")
    getIconNamesForPlatformAbbreviations(@Param("id") gameId: number) {
        return this.gameRepositoryService.getIconsNamesForPlatforms(gameId);
    }

    @Get(":id/related")
    @HttpCode(200)
    @Header("Cache-Control", "public, max-age=300, stale-while-revalidate=3600")
    @ApiOkResponse({
        type: GameRelatedGamesResponseDto,
    })
    getRelatedGames(@Param("id", ParseIntPipe) gameId: number) {
        return this.gameRepositoryService.findRelatedGames(gameId);
    }

    /**
     * TODO: Move this endpoint to {@link ExternalGameService}
     * @param gameId
     */
    @Get(":id/external-stores")
    @HttpCode(200)
    @Header("Cache-Control", "public, max-age=300, stale-while-revalidate=3600")
    getExternalStoresForGameId(@Param("id") gameId: number) {
        return this.gameRepositoryService.findGameExternalStores(gameId);
    }

    @Post(":id")
    @HttpCode(200)
    async findOneById(
        @Param("id") id: number,
        @Req() req: Request,
        @Body() dto?: GameRepositoryFindOneDto,
    ) {
        // Only the game and relations reach the cached method, so cache keys stay unchanged.
        const { personalizeCovers, coverOwnerUserId, ...cachedDto } = dto ?? {};
        const game = await this.gameRepositoryService.findOneByIdOrFail(
            id,
            dto ? cachedDto : undefined,
        );

        if (!dto || !this.shouldPersonalize(dto)) return game;

        return (
            await this.gameCoverService.applyEffectiveCovers(
                [game],
                await this.findViewerUserId(req),
                coverOwnerUserId,
            )
        )[0];
    }

    @Post()
    @HttpCode(200)
    async findAllByIds(
        @Body() dto: GameRepositoryFindAllDto,
        @Req() req: Request,
    ) {
        // Keep the existing invalid-query behavior when the body is missing.
        if (!dto) return await this.gameRepositoryService.findAllByIds(dto);

        // Only the game ids and relations reach the cached method, so cache keys stay unchanged.
        const { personalizeCovers, coverOwnerUserId, ...cachedDto } = dto;
        const games = await this.gameRepositoryService.findAllByIds(cachedDto);

        if (!this.shouldPersonalize(dto)) return games;

        return await this.gameCoverService.applyEffectiveCovers(
            games,
            await this.findViewerUserId(req),
            coverOwnerUserId,
        );
    }

    private shouldPersonalize(
        dto: GameRepositoryFindAllDto | GameRepositoryFindOneDto,
    ): boolean {
        return (
            !!(dto.personalizeCovers || dto.coverOwnerUserId) &&
            !!dto.relations?.cover
        );
    }

    /** These routes have no AuthGuard: an invalid or missing session is anonymous, never an error. */
    private async findViewerUserId(req: Request): Promise<string | undefined> {
        try {
            return (await this.authService.getSession(req))?.user.id;
        } catch {
            return undefined;
        }
    }
}
