import {
    Controller,
    Get,
    Post,
    Body,
    Header,
    Param,
    ParseIntPipe,
    Query,
    UseGuards,
    UseInterceptors,
    Delete,
} from "@nestjs/common";
import { CreateReviewDto } from "./dto/create-review.dto";
import { Session } from "../auth/session.decorator";
import { ReviewsService } from "./reviews.service";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { PaginationInterceptor } from "../interceptor/pagination.interceptor";
import { FindReviewPaginatedDto } from "./dto/find-review-paginated.dto";
import { Review } from "./entities/review.entity";
import { FindReviewDto } from "./dto/find-review.dto";
import { Public } from "../auth/public.decorator";
import { ReviewScoreRequestDto } from "./dto/review-score-request.dto";
import { FindAllReviewsByIdDto } from "./dto/find-all-reviews-by-id.dto";
import { FindReviewFeedDto } from "./dto/find-review-feed.dto";
import { FindGameReviewsFeedDto } from "./dto/find-game-reviews-feed.dto";
import { FindProfileReviewsFeedDto } from "./dto/find-profile-reviews-feed.dto";
import {
    GameReviewsFeedResponseDto,
    ProfileReviewsFeedResponseDto,
    ReviewFeedPaginatedResponseDto,
    ReviewFeedSummaryDto,
} from "./dto/review-feed-response.dto";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("reviews")
@ApiTags("reviews")
@UseGuards(AuthGuard)
export class ReviewsController {
    constructor(private readonly reviewsService: ReviewsService) {}

    @Post()
    createOrUpdate(
        @Session() session: SessionContainer,
        @Body() createReviewDto: CreateReviewDto,
    ) {
        return this.reviewsService.createOrUpdate(
            session.getUserId(),
            createReviewDto,
        );
    }

    @Post("all")
    @Public()
    async findAllById(
        @Session() session: SessionContainer | undefined,
        @Body() dto: FindAllReviewsByIdDto,
    ) {
        return this.reviewsService.findAllByIdIn(
            dto.reviewsIds,
            session?.getUserId(),
        );
    }

    @Get("/score")
    @Public()
    @Header("Cache-Control", "public, max-age=60, stale-while-revalidate=300")
    async getScoreForGameId(@Query() dto: ReviewScoreRequestDto) {
        return this.reviewsService.getScore(dto.gameId);
    }

    @Get("feed")
    @Public()
    @ApiOkResponse({
        type: ReviewFeedPaginatedResponseDto,
    })
    async findFeed(
        @Query() dto: FindReviewFeedDto,
        @Session() session: SessionContainer | undefined,
    ) {
        return this.reviewsService.findFeed(dto, session?.getUserId());
    }

    @Get("feed/summary")
    @Public()
    @ApiOkResponse({
        type: ReviewFeedSummaryDto,
    })
    async getFeedSummary() {
        return this.reviewsService.getFeedSummary();
    }

    @Get("game/:id/feed")
    @Public()
    @ApiOkResponse({
        type: GameReviewsFeedResponseDto,
    })
    async findGameFeed(
        @Param("id", ParseIntPipe) gameId: number,
        @Query() dto: FindGameReviewsFeedDto,
        @Session() session: SessionContainer | undefined,
    ) {
        return this.reviewsService.findGameFeed(
            gameId,
            dto,
            session?.getUserId(),
        );
    }

    @Get("profile/:userId/feed")
    @Public()
    @ApiOkResponse({
        type: ProfileReviewsFeedResponseDto,
    })
    async findProfileFeed(
        @Param("userId") userId: string,
        @Query() dto: FindProfileReviewsFeedDto,
        @Session() session: SessionContainer | undefined,
    ) {
        return this.reviewsService.findProfileFeed(
            userId,
            dto,
            session?.getUserId(),
        );
    }

    @Get("profile/:userId")
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: FindReviewPaginatedDto,
    })
    @Public()
    async findAllByUserId(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Query() dto?: FindReviewDto,
    ) {
        return await this.reviewsService.findAllByUserId(
            userId,
            dto,
            session?.getUserId(),
        );
    }

    @Get("game/:id")
    @UseInterceptors(PaginationInterceptor)
    @Public()
    @ApiOkResponse({
        type: FindReviewPaginatedDto,
    })
    async findAllByGameId(
        @Session() session: SessionContainer | undefined,
        @Param("id") gameId: number,
        @Query() dto?: FindReviewDto,
    ) {
        return this.reviewsService.findAllByGameId(
            gameId,
            dto,
            session?.getUserId(),
        );
    }

    @Get()
    @Public()
    @ApiOkResponse({
        type: Review,
    })
    async findOneByUserIdAndGameId(
        @Session() session: SessionContainer | undefined,
        @Query("id") userId: string,
        @Query("gameId") gameId: number,
    ) {
        return await this.reviewsService.findOneByUserIdAndGameId(
            userId,
            gameId,
            session?.getUserId(),
        );
    }

    @Get(":id")
    @Public()
    async findOneById(
        @Session() session: SessionContainer | undefined,
        @Param("id") id: string,
    ) {
        return this.reviewsService.findOneByIdForViewer(
            id,
            session?.getUserId(),
        );
    }

    @Delete(":id")
    async delete(
        @Session() session: SessionContainer,
        @Param("id") reviewId: string,
    ) {
        return await this.reviewsService.delete(session.getUserId(), reviewId);
    }
}
