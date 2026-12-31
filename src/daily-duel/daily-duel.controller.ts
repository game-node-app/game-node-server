import {
    Body,
    Controller,
    Get,
    Param,
    ParseUUIDPipe,
    Post,
    UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { seconds, Throttle } from "@nestjs/throttler";
import { AuthGuard } from "../auth/auth.guard";
import { Session } from "../auth/session.decorator";
import type { SessionContainer } from "../auth/session.decorator";
import { DailyDuelService } from "./daily-duel.service";
import {
    DailyDuelCreateRequestDto,
    DailyDuelDto,
    DailyDuelGuessRequestDto,
    DailyDuelHistoryItemDto,
} from "./dto/daily-duel.dto";

@Controller("daily-duels")
@ApiTags("daily-duels")
@UseGuards(AuthGuard)
export class DailyDuelController {
    constructor(private readonly service: DailyDuelService) {}

    /** Draws the games and opens an invite. */
    @Post()
    @Throttle({ default: { limit: 10, ttl: seconds(60) } })
    async create(
        @Session() session: SessionContainer,
        @Body() dto: DailyDuelCreateRequestDto,
    ): Promise<DailyDuelDto> {
        return this.service.create(session.getUserId(), dto.mode);
    }

    /** The player's ended matches. */
    @Get()
    async history(
        @Session() session: SessionContainer,
    ): Promise<DailyDuelHistoryItemDto[]> {
        return this.service.history(session.getUserId());
    }

    /** Polled while the duel is open. */
    @Get(":id")
    async findOne(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
    ): Promise<DailyDuelDto> {
        return this.service.find(id, session.getUserId());
    }

    @Post(":id/join")
    async join(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
    ): Promise<DailyDuelDto> {
        return this.service.join(id, session.getUserId());
    }

    @Post(":id/ready")
    async ready(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
    ): Promise<DailyDuelDto> {
        return this.service.ready(id, session.getUserId());
    }

    /** Withdraws an invite, or forfeits a running match. */
    @Post(":id/leave")
    async leave(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
    ): Promise<DailyDuelDto> {
        return this.service.leave(id, session.getUserId());
    }

    @Post(":id/guess")
    async guess(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
        @Body() dto: DailyDuelGuessRequestDto,
    ): Promise<DailyDuelDto> {
        return this.service.guess(id, session.getUserId(), dto);
    }
}
