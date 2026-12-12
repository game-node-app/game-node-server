import {
    Controller,
    Get,
    Query,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { RecommendationService } from "./recommendation.service";
import { Session } from "../auth/session.decorator";
import { GetRecommendationsRequestDto } from "./dto/get-recommendations.dto";
import { ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { CacheTTL } from "@nestjs/cache-manager";
import { hours, seconds, Throttle } from "@nestjs/throttler";
import { SessionAwareCacheInterceptor } from "../interceptor/session-aware-cache/session-aware-cache.interceptor";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("recommendation")
@ApiTags("recommendation")
@UseGuards(AuthGuard)
@UseInterceptors(SessionAwareCacheInterceptor)
@Throttle({ default: { limit: 10, ttl: seconds(60) } })
export class RecommendationController {
    constructor(
        private readonly recommendationService: RecommendationService,
    ) {}

    @Get()
    @CacheTTL(hours(24))
    async getRecommendations(
        @Session() session: SessionContainer,
        @Query() dto: GetRecommendationsRequestDto,
    ) {
        return this.recommendationService.getRecommendations(
            session.getUserId(),
            dto,
        );
    }
}
