import {
    Body,
    Controller,
    Get,
    Param,
    ParseBoolPipe,
    ParseIntPipe,
    Post,
    Query,
    Res,
    UseGuards,
} from "@nestjs/common";
import { ApiOkResponse, ApiProduces, ApiQuery, ApiTags } from "@nestjs/swagger";
import { seconds, Throttle } from "@nestjs/throttler";
import type { Response } from "express";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { Session } from "../auth/session.decorator";
import { DailyService } from "./daily.service";
import { DailyPracticeService } from "./daily-practice.service";
import { DailyRankingService } from "./daily-ranking.service";
import {
    DailyArchiveRequestDto,
    DailyImportResultsRequestDto,
    DailyPlayRequestDto,
    DailyPracticeStartRequestDto,
    DailyRankingRequestDto,
    DailyResultsRequestDto,
    DailyWordSearchPlayRequestDto,
} from "./dto/daily-request.dto";
import {
    DailyArchiveResponseDto,
    DailyImportResultsResponseDto,
    DailyPlayResponseDto,
    DailyPracticePlayResponseDto,
    DailyRankingResponseDto,
    DailyResultsResponseDto,
    DailyTodayResponseDto,
    DailyWeeklyRankingResponseDto,
    DailyWordSearchPlayResponseDto,
} from "./dto/daily-response.dto";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("daily")
@ApiTags("daily")
@UseGuards(AuthGuard)
export class DailyController {
    constructor(
        private readonly dailyService: DailyService,
        private readonly rankingService: DailyRankingService,
        private readonly practiceService: DailyPracticeService,
    ) {}

    /**
     * Clients released before word search crash on its mode, so it is only listed on request.
     */
    @Get()
    @Public()
    @ApiQuery({ name: "wordSearch", type: Boolean, required: false })
    async findToday(
        @Session() session?: SessionContainer,
        @Query("wordSearch", new ParseBoolPipe({ optional: true }))
        wordSearch?: boolean,
    ): Promise<DailyTodayResponseDto> {
        return this.dailyService.findToday(
            session?.getUserId(),
            wordSearch ?? false,
        );
    }

    @Get("ranking")
    @Public()
    async findRanking(
        @Query() dto: DailyRankingRequestDto,
        @Session() session?: SessionContainer,
    ): Promise<DailyRankingResponseDto> {
        return this.rankingService.read(
            dto.period ?? "week",
            dto.mode,
            dto.scope ?? "all",
            dto.offset ?? 0,
            dto.limit ?? 20,
            session?.getUserId(),
        );
    }

    @Get("weekly/ranking")
    async findWeeklyRanking(
        @Session() session: SessionContainer,
    ): Promise<DailyWeeklyRankingResponseDto> {
        return this.rankingService.weeklyRanking(session.getUserId());
    }

    @Get("archive")
    @Public()
    async findArchive(
        @Query() dto: DailyArchiveRequestDto,
        @Session() session?: SessionContainer,
    ): Promise<DailyArchiveResponseDto> {
        return this.dailyService.findArchive(session?.getUserId(), dto);
    }

    /**
     * Evaluates a whole play. Signed-in progress is saved and can only grow; guests are evaluated without saving.
     */
    @Post("puzzles/:id/play")
    @Public()
    async play(
        @Param("id", ParseIntPipe) id: number,
        @Body() dto: DailyPlayRequestDto,
        @Session() session?: SessionContainer,
    ): Promise<DailyPlayResponseDto> {
        return this.dailyService.play(session?.getUserId(), id, dto);
    }

    /**
     * Word search: starts the clock and validates found words. Signed-in time is
     * measured by the server; guests are evaluated without saving.
     */
    @Post("puzzles/:id/word-search")
    @Public()
    async playWordSearch(
        @Param("id", ParseIntPipe) id: number,
        @Body() dto: DailyWordSearchPlayRequestDto,
        @Session() session?: SessionContainer,
    ): Promise<DailyWordSearchPlayResponseDto> {
        return this.dailyService.playWordSearch(session?.getUserId(), id, dto);
    }

    /**
     * Starts a practice round; the round id is the capability for guests.
     */
    @Post("practice")
    @Public()
    @Throttle({ default: { limit: 30, ttl: seconds(60) } })
    async startPractice(
        @Body() dto: DailyPracticeStartRequestDto,
        @Session() session?: SessionContainer,
    ): Promise<DailyPracticePlayResponseDto> {
        return this.practiceService.start(session?.getUserId(), dto.mode);
    }

    /**
     * Same feedback as the daily mode; progress stored on the round can only grow.
     */
    @Post("practice/:id/play")
    @Public()
    async playPractice(
        @Param("id") id: string,
        @Body() dto: DailyPlayRequestDto,
        @Session() session?: SessionContainer,
    ): Promise<DailyPracticePlayResponseDto> {
        return this.practiceService.play(session?.getUserId(), id, dto);
    }

    @Get("results")
    async findResults(
        @Session() session: SessionContainer,
        @Query() dto: DailyResultsRequestDto,
    ): Promise<DailyResultsResponseDto> {
        return this.dailyService.findResults(
            session.getUserId(),
            dto.mode,
            dto.kind,
        );
    }

    /**
     * Imports finished guest plays into the signed-in account.
     */
    @Post("results/import")
    async importResults(
        @Session() session: SessionContainer,
        @Body() dto: DailyImportResultsRequestDto,
    ): Promise<DailyImportResultsResponseDto> {
        return this.dailyService.importResults(session.getUserId(), dto);
    }

    @Get("images/:token")
    @Public()
    @ApiProduces("image/webp")
    @ApiOkResponse({ schema: { type: "string", format: "binary" } })
    async getImage(
        @Param("token") token: string,
        @Res() response: Response,
    ): Promise<void> {
        const image = await this.dailyService.getImage(token);
        response
            .set({
                "Content-Type": "image/webp",
                "Cache-Control": "public, max-age=86400, immutable",
            })
            .send(image);
    }
}
