import {
    ArgumentsHost,
    Catch,
    Controller,
    ExceptionFilter,
    Get,
    Param,
    ParseIntPipe,
    UseFilters,
    UseGuards,
} from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { AuthGuard } from "../../../auth/auth.guard";
import { Session } from "../../../auth/session.decorator";
import type { SessionContainer } from "../../../auth/session.decorator";
import {
    RetroAchievementsConsoleHashesDto,
    RetroAchievementsGameProgressDto,
} from "./retroachievements.dto";
import {
    RetroAchievementsService,
    RetryLaterException,
} from "./retroachievements.service";

@Catch(RetryLaterException)
export class RetryLaterFilter implements ExceptionFilter {
    catch(error: RetryLaterException, host: ArgumentsHost) {
        host.switchToHttp()
            .getResponse<Response>()
            .status(error.getStatus())
            .setHeader("Retry-After", String(error.retryAfterSeconds))
            .json({ statusCode: error.getStatus(), message: error.message });
    }
}

@Controller("retroachievements")
@ApiTags("retroachievements")
@UseGuards(AuthGuard)
@UseFilters(RetryLaterFilter)
export class RetroAchievementsController {
    constructor(private readonly service: RetroAchievementsService) {}

    /**
     * Games of a console with the hashes of their files. The table changes at most
     * once a day; `If-None-Match` answers 304 while it is the same.
     */
    @Get("consoles/:consoleId/hashes")
    @ApiOkResponse({ type: RetroAchievementsConsoleHashesDto })
    async findConsoleHashes(
        @Param("consoleId", ParseIntPipe) consoleId: number,
    ): Promise<RetroAchievementsConsoleHashesDto> {
        return this.service.getConsoleHashes(consoleId);
    }

    /**
     * Achievements of one game for the connected RetroAchievements account.
     * 409 with `code: "not_connected"` when the user has no connection.
     */
    @Get("games/:gameId/progress")
    @ApiOkResponse({ type: RetroAchievementsGameProgressDto })
    async findGameProgress(
        @Session() session: SessionContainer,
        @Param("gameId", ParseIntPipe) gameId: number,
    ): Promise<RetroAchievementsGameProgressDto> {
        return this.service.getProgress(session.getUserId(), gameId);
    }
}
