import {
    Controller,
    Get,
    Header,
    NotFoundException,
    Param,
    Query,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { GameAchievementService } from "./game-achievement.service";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../../auth/auth.guard";
import { Public } from "../../auth/public.decorator";
import { Session } from "../../auth/session.decorator";
import { GameObtainedAchievementService } from "./game-obtained-achievement.service";
import { PaginationInterceptor } from "../../interceptor/pagination.interceptor";
import {
    FindObtainedAchievementsResponseDto,
    FindObtainedGameAchievementsRequestDto,
} from "./dto/game-obtained-achievement.dto";
import { GameAchievementActivityService } from "./game-achievement-activity.service";
import { LibraryAccessService } from "../../libraries/library-access.service";
import type { SessionContainer } from "../../auth/session.decorator";

@Controller({
    path: "game/achievement",
    version: "2",
})
@ApiTags("game-achievement")
@UseGuards(AuthGuard)
export class GameAchievementV2Controller {
    constructor(
        private readonly gameAchievementService: GameAchievementService,
        private readonly gameAchievementObtainedService: GameObtainedAchievementService,
        private readonly gameAchievementActivityService: GameAchievementActivityService,
        private readonly libraryAccessService: LibraryAccessService,
    ) {}

    @Get("activity/:id")
    @Public()
    public async findActivityById(
        @Session() session: SessionContainer | undefined,
        @Param("id") id: number,
    ) {
        const activity =
            await this.gameAchievementActivityService.findOneByIdOrFail(id);
        const hidden = await this.libraryAccessService.hiddenGameIdsForViewer(
            session?.getUserId(),
            activity.profileUserId,
        );
        if (hidden == null || hidden.includes(activity.externalGame.gameId)) {
            throw new NotFoundException();
        }
        return activity;
    }

    @Get(":gameId")
    @Public()
    @Header("Cache-Control", "public, max-age=300, stale-while-revalidate=3600")
    public async findAllByGameId(@Param("gameId") gameId: number) {
        return this.gameAchievementService.findAllByGameId(gameId);
    }

    @Get(":gameId/obtained")
    @Public()
    public async findAllObtainedByGameId(
        @Session() session: SessionContainer | undefined,
        @Param("gameId") gameId: number,
    ) {
        return this.gameAchievementObtainedService.findAllObtainedByGameId(
            session?.getUserId(),
            gameId,
            session?.getUserId(),
        );
    }

    @Get(":userId/obtained/all")
    @Public()
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: FindObtainedAchievementsResponseDto,
    })
    public async findAllObtainedByUserId(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Query() dto: FindObtainedGameAchievementsRequestDto,
    ) {
        const hidden = await this.libraryAccessService.hiddenGameIdsForViewer(
            session?.getUserId(),
            userId,
        );
        if (hidden == null) return [[], 0];
        return this.gameAchievementObtainedService.findAllObtainedByUserId(
            userId,
            dto,
            hidden,
        );
    }

    @Get(":userId/:gameId/obtained")
    @Public()
    public async findAllObtainedByUserIdAndGameId(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Param("gameId") gameId: number,
    ) {
        const hidden = await this.libraryAccessService.hiddenGameIdsForViewer(
            session?.getUserId(),
            userId,
        );
        if (hidden == null || hidden.includes(Number(gameId))) return [];
        return this.gameAchievementObtainedService.findAllObtainedByGameId(
            userId,
            gameId,
            session?.getUserId(),
        );
    }
}
