import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    Post,
    Query,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { PostsService } from "./posts.service";
import { CreatePostDto } from "./dto/create-post.dto";
import { Session } from "../auth/session.decorator";
import { AuthGuard } from "../auth/auth.guard";
import { HttpStatusCode } from "axios";
import {
    GetPostsPaginatedResponseDto,
    GetPostsRequestDto,
} from "./dto/get-posts.dto";
import { CursorPaginationInterceptor } from "../interceptor/cursor-pagination.interceptor";
import { Public } from "../auth/public.decorator";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("posts/repository")
@ApiTags("posts")
@UseGuards(AuthGuard)
export class PostsController {
    constructor(private readonly postsService: PostsService) {}

    @Get()
    @Public()
    @UseInterceptors(CursorPaginationInterceptor)
    @ApiOkResponse({
        type: GetPostsPaginatedResponseDto,
    })
    async findAllWithPagination(
        @Query() dto: GetPostsRequestDto,
        @Session() session: SessionContainer | undefined,
    ) {
        return this.postsService.findAllPaginated(dto, session?.getUserId());
    }

    @Get(":postId")
    @Public()
    async findOne(
        @Param("postId") postId: string,
        @Session() session: SessionContainer | undefined,
    ) {
        return this.postsService.findOneByIdOrFail(
            postId,
            session?.getUserId(),
        );
    }

    @Post()
    async create(
        @Session() session: SessionContainer,
        @Body() dto: CreatePostDto,
    ) {
        return await this.postsService.create(session.getUserId(), dto);
    }

    @Delete(":postId")
    @HttpCode(HttpStatusCode.NoContent)
    async delete(
        @Session() session: SessionContainer,
        @Param("postId") postId: string,
    ) {
        await this.postsService.delete(session.getUserId(), postId);
    }
}
