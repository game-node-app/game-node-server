import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { Session } from "../auth/session.decorator";
import type { SessionContainer } from "../auth/session.decorator";
import { DailyCardsService } from "./daily-cards.service";
import {
    DailyCardPlayRequestDto,
    DailyCardsResponseDto,
    DailyCardVoteRequestDto,
} from "./dto/daily-cards.dto";

@Controller("daily-cards")
@ApiTags("daily-cards")
@UseGuards(AuthGuard)
export class DailyCardsController {
    constructor(private readonly service: DailyCardsService) {}

    @Get()
    @Public()
    async findToday(
        @Session() session?: SessionContainer,
    ): Promise<DailyCardsResponseDto> {
        return this.service.findToday(session?.getUserId());
    }

    @Post("play")
    async play(
        @Session() session: SessionContainer,
        @Body() dto: DailyCardPlayRequestDto,
    ): Promise<DailyCardsResponseDto> {
        return this.service.play(session.getUserId(), dto.cardId);
    }

    @Post("vote")
    async vote(
        @Session() session: SessionContainer,
        @Body() dto: DailyCardVoteRequestDto,
    ): Promise<DailyCardsResponseDto> {
        return this.service.vote(
            session.getUserId(),
            dto.winnerId,
            dto.loserId,
        );
    }
}
