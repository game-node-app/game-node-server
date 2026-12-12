import {
    Body,
    Controller,
    Delete,
    FileTypeValidator,
    Get,
    HttpCode,
    MaxFileSizeValidator,
    Param,
    ParseFilePipe,
    Post,
    Query,
    UploadedFile,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { ApiConsumes, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { FileInterceptor } from "@nestjs/platform-express";
import { PostsService } from "./posts.service";
import { UploadPostImageRequestDto } from "./dto/upload-post-image.dto";
import { CreatePostDto } from "./dto/create-post.dto";
import { Session } from "../auth/session.decorator";
import { AuthGuard } from "../auth/auth.guard";
import { HttpStatusCode } from "axios";
import {
    GetPostsPaginatedResponseDto,
    GetPostsRequestDto,
} from "./dto/get-posts.dto";
import { CursorPaginationInterceptor } from "../interceptor/cursor-pagination.interceptor";
import { seconds, Throttle } from "@nestjs/throttler";
import { Public } from "../auth/public.decorator";
import type { SessionContainer } from "../auth/session.decorator";

const POST_IMAGE_MAX_BYTES = 5 * 1024 * 1000;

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
    async findAllWithPagination(@Query() dto: GetPostsRequestDto) {
        return this.postsService.findAllPaginated(dto);
    }

    @Get(":postId")
    @Public()
    async findOne(@Param("postId") postId: string) {
        return this.postsService.findOneByIdOrFail(postId);
    }

    @Post()
    async create(
        @Session() session: SessionContainer,
        @Body() dto: CreatePostDto,
    ) {
        return await this.postsService.create(session.getUserId(), dto);
    }

    @Post("image")
    @ApiConsumes("multipart/form-data")
    // Multer buffers in memory; without this limit the whole body is read before the size check.
    @UseInterceptors(
        FileInterceptor("file", {
            limits: { fileSize: POST_IMAGE_MAX_BYTES, files: 1 },
        }),
    )
    @Throttle({ default: { limit: 10, ttl: seconds(60) } })
    async uploadPostImage(
        @Session() session: SessionContainer,
        @Body() dto: UploadPostImageRequestDto,
        @UploadedFile(
            new ParseFilePipe({
                fileIsRequired: true,
                validators: [
                    new FileTypeValidator({
                        fileType: /^image\/(jpe?g|png|webp|gif)$/i,
                    }),
                    new MaxFileSizeValidator({
                        maxSize: POST_IMAGE_MAX_BYTES,
                    }),
                ],
            }),
        )
        file: Express.Multer.File,
    ) {
        return await this.postsService.uploadPostImage(
            session.getUserId(),
            file,
        );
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
