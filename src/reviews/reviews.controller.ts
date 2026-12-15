import {
    Controller,
    Get,
    Post,
    Body,
    Header,
    Param,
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
import {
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
    async findAllById(@Body() dto: FindAllReviewsByIdDto) {
        return this.reviewsService.findAllByIdIn(dto.reviewsIds);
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

    @Get("profile/:userId")
    @UseInterceptors(PaginationInterceptor)
    @ApiOkResponse({
        type: FindReviewPaginatedDto,
    })
    @Public()
    async findAllByUserId(
        @Param("userId") userId: string,
        @Query() dto?: FindReviewDto,
    ) {
        return await this.reviewsService.findAllByUserId(userId, dto);
    }

    @Get("game/:id")
    @UseInterceptors(PaginationInterceptor)
    @Public()
    @ApiOkResponse({
        type: FindReviewPaginatedDto,
    })
    async findAllByGameId(
        @Param("id") gameId: number,
        @Query() dto?: FindReviewDto,
    ) {
        return this.reviewsService.findAllByGameId(gameId, dto);
    }

    @Get()
    @Public()
    @ApiOkResponse({
        type: Review,
    })
    async findOneByUserIdAndGameId(
        @Query("id") userId: string,
        @Query("gameId") gameId: number,
    ) {
        return await this.reviewsService.findOneByUserIdAndGameId(
            userId,
            gameId,
        );
    }

    @Get(":id")
    @Public()
    async findOneById(@Param("id") id: string) {
        return this.reviewsService.findOneByIdOrFail(id);
    }

    @Delete(":id")
    async delete(
        @Session() session: SessionContainer,
        @Param("id") reviewId: string,
    ) {
        return await this.reviewsService.delete(session.getUserId(), reviewId);
    }
}
