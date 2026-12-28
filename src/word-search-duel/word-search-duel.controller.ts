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
import { WordSearchDuelService } from "./word-search-duel.service";
import {
    WordSearchDuelCardRequestDto,
    WordSearchDuelCreateRequestDto,
    WordSearchDuelDto,
    WordSearchDuelHistoryItemDto,
    WordSearchDuelSelectRequestDto,
} from "./dto/word-search-duel.dto";

@Controller("word-search-duels")
@ApiTags("word-search-duels")
@UseGuards(AuthGuard)
export class WordSearchDuelController {
    constructor(private readonly service: WordSearchDuelService) {}

    /** Draws a board and opens an invite. */
    @Post()
    @Throttle({ default: { limit: 10, ttl: seconds(60) } })
    async create(
        @Session() session: SessionContainer,
        @Body() dto: WordSearchDuelCreateRequestDto,
    ): Promise<WordSearchDuelDto> {
        return this.service.create(session.getUserId(), dto);
    }

    /** The player's ended matches. */
    @Get()
    async history(
        @Session() session: SessionContainer,
    ): Promise<WordSearchDuelHistoryItemDto[]> {
        return this.service.history(session.getUserId());
    }

    /** Polled while the duel is open. */
    @Get(":id")
    async findOne(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
    ): Promise<WordSearchDuelDto> {
        return this.service.find(id, session.getUserId());
    }

    @Post(":id/join")
    async join(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
    ): Promise<WordSearchDuelDto> {
        return this.service.join(id, session.getUserId());
    }

    @Post(":id/ready")
    async ready(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
    ): Promise<WordSearchDuelDto> {
        return this.service.ready(id, session.getUserId());
    }

    /** Withdraws an invite, or forfeits a running match. */
    @Post(":id/leave")
    async leave(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
    ): Promise<WordSearchDuelDto> {
        return this.service.leave(id, session.getUserId());
    }

    @Post(":id/select")
    async select(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
        @Body() dto: WordSearchDuelSelectRequestDto,
    ): Promise<WordSearchDuelDto> {
        return this.service.select(id, session.getUserId(), dto.path);
    }

    @Post(":id/power")
    async usePower(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
        @Body() dto: WordSearchDuelCardRequestDto,
    ): Promise<WordSearchDuelDto> {
        return this.service.usePower(id, session.getUserId(), dto.card);
    }

    @Post(":id/discard")
    async discard(
        @Session() session: SessionContainer,
        @Param("id", ParseUUIDPipe) id: string,
        @Body() dto: WordSearchDuelCardRequestDto,
    ): Promise<WordSearchDuelDto> {
        return this.service.discard(id, session.getUserId(), dto.card);
    }
}
