import {
    Body,
    Controller,
    Get,
    HttpCode,
    HttpStatus,
    Post,
    UseGuards,
} from "@nestjs/common";
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { seconds, Throttle } from "@nestjs/throttler";
import { AuthGuard } from "../../auth/auth.guard";
import { Session } from "../../auth/session.decorator";
import {
    PickerFiltersDto,
    PickerSnoozeRequestDto,
    PickerSuggestionRequestDto,
} from "./dto/picker-filters.dto";
import {
    PickerCountResponseDto,
    PickerDailyResponseDto,
    PickerDrawResponseDto,
    PickerDuelResponseDto,
    PickerOptionsResponseDto,
    PickerSuggestionDto,
} from "./dto/picker-response.dto";
import { RecommendationPickerService } from "./picker.service";
import type { SessionContainer } from "../../auth/session.decorator";

@Controller("recommendation/picker")
@ApiTags("recommendation")
@UseGuards(AuthGuard)
@Throttle({ default: { limit: 60, ttl: seconds(60) } })
export class RecommendationPickerController {
    constructor(private readonly pickerService: RecommendationPickerService) {}

    @Get("options")
    @ApiOkResponse({ type: PickerOptionsResponseDto })
    getOptions(
        @Session() session: SessionContainer,
    ): Promise<PickerOptionsResponseDto> {
        return this.pickerService.getOptions(session.getUserId());
    }

    @Post("count")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: PickerCountResponseDto })
    count(
        @Session() session: SessionContainer,
        @Body() dto: PickerFiltersDto,
    ): Promise<PickerCountResponseDto> {
        return this.pickerService.count(session.getUserId(), dto);
    }

    @Post("draw")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: PickerDrawResponseDto })
    draw(
        @Session() session: SessionContainer,
        @Body() dto: PickerFiltersDto,
    ): Promise<PickerDrawResponseDto> {
        return this.pickerService.draw(session.getUserId(), dto);
    }

    @Post("duel")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: PickerDuelResponseDto })
    duel(
        @Session() session: SessionContainer,
        @Body() dto: PickerFiltersDto,
    ): Promise<PickerDuelResponseDto> {
        return this.pickerService.duel(session.getUserId(), dto);
    }

    @Get("daily")
    @ApiOkResponse({ type: PickerDailyResponseDto })
    daily(
        @Session() session: SessionContainer,
    ): Promise<PickerDailyResponseDto> {
        return this.pickerService.daily(session.getUserId());
    }

    @Post("snooze")
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiNoContentResponse()
    async snooze(
        @Session() session: SessionContainer,
        @Body() dto: PickerSnoozeRequestDto,
    ): Promise<void> {
        await this.pickerService.snooze(session.getUserId(), dto.gameId);
    }

    @Post("suggestion")
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({ type: PickerSuggestionDto })
    suggestion(
        @Session() session: SessionContainer,
        @Body() dto: PickerSuggestionRequestDto,
    ): Promise<PickerSuggestionDto> {
        return this.pickerService.suggestion(
            session.getUserId(),
            dto.gameId,
            dto.playtime,
        );
    }
}
