import {
    Controller,
    Get,
    Query,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { CacheTTL } from "@nestjs/cache-manager";
import { minutes } from "@nestjs/throttler";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { Session } from "../auth/session.decorator";
import { SessionAwareCacheInterceptor } from "../interceptor/session-aware-cache/session-aware-cache.interceptor";
import { GetFeedDto, GetFeedHighlightsDto } from "./dto/get-feed.dto";
import { GetFeedPostsDto } from "./dto/get-feed-posts.dto";
import {
    FeedHighlightsResponseDto,
    FeedResponseDto,
} from "./dto/feed-response.dto";
import { FeedService } from "./feed.service";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("feed")
@ApiTags("feed")
@UseGuards(AuthGuard)
export class FeedController {
    constructor(private readonly feedService: FeedService) {}

    @Get()
    @Public()
    @ApiOkResponse({ type: FeedResponseDto })
    async getFeed(
        @Query() dto: GetFeedDto,
        @Session() session: SessionContainer | undefined,
    ) {
        return this.feedService.getFeed(dto, session?.getUserId());
    }

    /** Featured games and recent authors, the same on every page of the feed. */
    @Get("highlights")
    @UseInterceptors(SessionAwareCacheInterceptor)
    @CacheTTL(minutes(5))
    @Public()
    @ApiOkResponse({ type: FeedHighlightsResponseDto })
    async getHighlights(
        @Query() dto: GetFeedHighlightsDto,
        @Session() session: SessionContainer | undefined,
    ) {
        return this.feedService.getHighlights(
            dto.criteria,
            session?.getUserId(),
        );
    }

    /** Only posts, with the same items as the feed: game discussion and profile. */
    @Get("posts")
    @Public()
    @ApiOkResponse({ type: FeedResponseDto })
    async getPosts(
        @Query() dto: GetFeedPostsDto,
        @Session() session: SessionContainer | undefined,
    ) {
        return this.feedService.getPosts(dto, session?.getUserId());
    }
}
