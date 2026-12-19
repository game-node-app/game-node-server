import { Body, Controller, Get, Patch, Post, UseGuards } from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Session } from "../auth/session.decorator";
import { OnboardingService } from "./onboarding.service";
import { OnboardingStateDto } from "./dto/onboarding-state.dto";
import { UpdateOnboardingDto } from "./dto/update-onboarding.dto";
import {
    OnboardingGamesDto,
    OnboardingGamesResultDto,
} from "./dto/onboarding-games.dto";
import {
    CompleteOnboardingDto,
    OnboardingCompletionDto,
} from "./dto/onboarding-complete.dto";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("onboarding")
@ApiTags("onboarding")
@UseGuards(AuthGuard)
export class OnboardingController {
    constructor(private readonly onboardingService: OnboardingService) {}

    @Get()
    @ApiOkResponse({ type: OnboardingStateDto })
    async findState(@Session() session: SessionContainer) {
        return this.onboardingService.findState(session.getUserId());
    }

    @Patch()
    @ApiOkResponse({ type: OnboardingStateDto })
    async update(
        @Session() session: SessionContainer,
        @Body() dto: UpdateOnboardingDto,
    ) {
        return this.onboardingService.update(session.getUserId(), dto);
    }

    @Post("games")
    @ApiCreatedResponse({ type: OnboardingGamesResultDto })
    async saveGames(
        @Session() session: SessionContainer,
        @Body() dto: OnboardingGamesDto,
    ) {
        return this.onboardingService.saveGames(session.getUserId(), dto);
    }

    @Post("complete")
    @ApiCreatedResponse({ type: OnboardingCompletionDto })
    async complete(
        @Session() session: SessionContainer,
        @Body() dto: CompleteOnboardingDto,
    ) {
        return this.onboardingService.complete(session.getUserId(), dto);
    }
}
