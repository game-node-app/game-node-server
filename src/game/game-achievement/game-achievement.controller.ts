import {
    Controller,
    Get,
    Header,
    NotFoundException,
    Param,
    Query,
    UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { GameAchievementService } from "./game-achievement.service";
import { AuthGuard } from "../../auth/auth.guard";
import { Public } from "../../auth/public.decorator";
import { Session } from "../../auth/session.decorator";
import { GameObtainedAchievementService } from "./game-obtained-achievement.service";
import { GameAchievementStatusService } from "./game-achievement-status.service";
import { FindGameCompletionStatusDto } from "./dto/game-completion-status.dto";
import { LibraryAccessService } from "../../libraries/library-access.service";
import type { SessionContainer } from "../../auth/session.decorator";

@Controller("game/achievement")
@ApiTags("game-achievement")
@UseGuards(AuthGuard)
export class GameAchievementController {
    constructor(
        private readonly gameAchievementService: GameAchievementService,
        private readonly gameAchievementObtainedService: GameObtainedAchievementService,
        private readonly gameAchievementStatusService: GameAchievementStatusService,
        private readonly libraryAccessService: LibraryAccessService,
    ) {}

    @Get("status/:userId/:externalGameId")
    @Public()
    public async findStatusByExternalGameId(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Param("externalGameId") externalGameId: number,
    ) {
        const hidden = await this.libraryAccessService.hiddenGameIdsForViewer(
            session?.getUserId(),
            userId,
        );
        if (hidden == null) throw new NotFoundException();
        const status =
            await this.gameAchievementStatusService.findStatusByUserIdOrFail(
                userId,
                externalGameId,
            );
        if (hidden.includes(status.externalGame.gameId)) {
            throw new NotFoundException();
        }
        return status;
    }

    @Get("status/:userId")
    @Public()
    public async findAllStatusByUserId(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Query() dto: FindGameCompletionStatusDto,
    ) {
        const hidden = await this.libraryAccessService.hiddenGameIdsForViewer(
            session?.getUserId(),
            userId,
        );
        if (hidden == null) return [];
        const statuses =
            await this.gameAchievementStatusService.findAllStatusByUserId(
                userId,
                dto,
            );
        return statuses.filter(
            (status) => !hidden.includes(status.externalGame.gameId),
        );
    }

    @Get(":externalGameId")
    @Public()
    @Header("Cache-Control", "public, max-age=300, stale-while-revalidate=3600")
    public async findAllByExternalGameId(
        @Param("externalGameId") externalGameId: number,
    ) {
        return this.gameAchievementService.findAllByExternalGameId(
            externalGameId,
        );
    }

    @Get(":externalGameId/obtained")
    @Public()
    public async findAllObtainedByExternalGameId(
        @Session() session: SessionContainer | undefined,
        @Param("externalGameId") externalGameId: number,
    ) {
        return this.gameAchievementObtainedService.findAllObtainedByExternalGameId(
            session?.getUserId(),
            externalGameId,
            session?.getUserId(),
        );
    }

    @Get(":externalGameId/:externalAchievementId")
    @Public()
    @Header("Cache-Control", "public, max-age=300, stale-while-revalidate=3600")
    public async findOneByExternalGameId(
        @Param("externalGameId") externalGameId: number,
        @Param("externalAchievementId") externalAchievementId: string,
    ) {
        return this.gameAchievementService.findOneByExternalGameId(
            externalGameId,
            externalAchievementId,
        );
    }
}
