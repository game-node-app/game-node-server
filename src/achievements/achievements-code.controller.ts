import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { AchievementsCodeService } from "./achievements-code.service";
import { AuthGuard } from "../auth/auth.guard";
import {
    CreateAchievementCodeRequestDto,
    RedeemAchievementCodeResponseDto,
} from "./dto/create-achievement-code.dto";
import { Roles } from "../auth/roles.decorator";
import { EUserRoles } from "../utils/constants";
import { Session } from "../auth/session.decorator";
import { seconds, Throttle } from "@nestjs/throttler";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("achievements/code")
@ApiTags("achievements-code")
@Throttle({ default: { limit: 10, ttl: seconds(60) } })
@UseGuards(AuthGuard)
export class AchievementsCodeController {
    constructor(
        private readonly achievementsCodeService: AchievementsCodeService,
    ) {}

    @Get("consume/:code")
    @ApiOkResponse({ type: RedeemAchievementCodeResponseDto })
    async consume(
        @Session() session: SessionContainer,
        @Param("code") code: string,
    ) {
        return this.achievementsCodeService.consume(session.getUserId(), code);
    }

    @Post("generate")
    @Roles([EUserRoles.ADMIN])
    async generate(
        @Session() session: SessionContainer,
        @Body() dto: CreateAchievementCodeRequestDto,
    ) {
        return this.achievementsCodeService.create(session.getUserId(), dto);
    }
}
