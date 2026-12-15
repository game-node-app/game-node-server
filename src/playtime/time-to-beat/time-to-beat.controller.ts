import { Controller, Get, Param, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { TimeToBeatService } from "./time-to-beat.service";
import { ApiTags } from "@nestjs/swagger";
import { FindAllGameTimeToBeatRequestDto } from "../dto/find-all-game-playtime.dto";

@Controller("playtime/ttb")
@ApiTags("playtime-ttb")
export class TimeToBeatController {
    constructor(private readonly timeToBeatService: TimeToBeatService) {}

    /**
     * Returns time to beat information for one game, if available.
     * @param gameId
     */
    @Get(":gameId")
    public async findOneForGameId(
        @Param("gameId") gameId: number,
        @Res({ passthrough: true }) res: Response,
    ) {
        const result = await this.timeToBeatService.findOneForGameId(gameId);
        // Set only on 200 so a transient 404 while background warming runs is not cached.
        res.setHeader(
            "Cache-Control",
            "public, max-age=300, stale-while-revalidate=3600",
        );
        return result;
    }

    /**
     * Returns time to beat information for each gameId, if available.
     * @param dto
     */
    @Get()
    public async findAllForGameId(
        @Query() dto: FindAllGameTimeToBeatRequestDto,
    ) {
        return this.timeToBeatService.findAllForGameIds(dto.gameIds);
    }
}
