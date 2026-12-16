import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Query,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import {
    ApiExtraModels,
    ApiOkResponse,
    ApiResponse,
    ApiTags,
    getSchemaPath,
} from "@nestjs/swagger";
import { CommentService } from "./comment.service";
import { CreateCommentDto } from "./dto/create-comment.dto";
import { Session } from "../auth/session.decorator";
import { AuthGuard } from "../auth/auth.guard";
import { FindAllCommentsDto } from "./dto/find-all-comments.dto";
import { FindCommentsCursorDto } from "./dto/find-comments-cursor.dto";
import { FindCommentsCursorResponseDto } from "./dto/find-comments-cursor-response.dto";
import { Public } from "../auth/public.decorator";
import { FindCommentsPaginatedResponseDto } from "./dto/find-comments-paginated-response.dto";
import { UpdateCommentDto } from "./dto/update-comment.dto";
import { CommentSourceType } from "./comment.constants";
import { PaginationInterceptor } from "../interceptor/pagination.interceptor";
import { DeleteCommentDto } from "./dto/delete-comment.dto";
import { BaseFindDto } from "../utils/base-find.dto";
import { UserComment } from "./entity/user-comment.entity";
import {
    ActivityCommentDto,
    PostCommentDto,
    ReviewCommentDto,
} from "./dto/comment.dto";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("comment")
@ApiTags("comment")
@ApiExtraModels(ActivityCommentDto, ReviewCommentDto, PostCommentDto)
@UseGuards(AuthGuard)
export class CommentController {
    constructor(private readonly commentService: CommentService) {}

    @Post()
    @Public()
    @ApiOkResponse({
        type: FindCommentsPaginatedResponseDto,
    })
    @HttpCode(HttpStatus.OK)
    @UseInterceptors(PaginationInterceptor)
    async findAll(
        @Session() session: SessionContainer | undefined,
        @Body() dto: FindAllCommentsDto,
    ) {
        const result = await this.commentService.findAll(
            dto,
            session?.getUserId(),
        );
        return result;
    }

    @Get("cursor")
    @Public()
    @ApiOkResponse({
        type: FindCommentsCursorResponseDto,
    })
    async findAllCursor(
        @Session() session: SessionContainer | undefined,
        @Query() dto: FindCommentsCursorDto,
    ) {
        return this.commentService.findAllCursor(dto, session?.getUserId());
    }

    @Get(":sourceType/:id")
    @ApiResponse({
        status: 200,
        description: "Successful response",
        schema: {
            oneOf: [
                { $ref: getSchemaPath(ActivityCommentDto) },
                { $ref: getSchemaPath(ReviewCommentDto) },
                { $ref: getSchemaPath(PostCommentDto) },
            ],
        },
    })
    @Public()
    async findOneById(
        @Session() session: SessionContainer | undefined,
        @Param("sourceType") sourceType: CommentSourceType,
        @Param("id") commentId: string,
    ) {
        return this.commentService.findOneByIdOrFail(
            sourceType,
            commentId,
            session?.getUserId(),
        );
    }

    @Get(":sourceType/:id/children")
    @Public()
    async findAllChildrenById(
        @Session() session: SessionContainer | undefined,
        @Param("sourceType") sourceType: CommentSourceType,
        @Param("id") commentId: string,
        @Query() dto: BaseFindDto<UserComment>,
    ) {
        return this.commentService.findAllChildrenById(
            sourceType,
            commentId,
            dto,
            session?.getUserId(),
        );
    }

    @Post("create")
    @HttpCode(HttpStatus.CREATED)
    async create(
        @Session() session: SessionContainer,
        @Body() dto: CreateCommentDto,
    ) {
        return this.commentService.create(session.getUserId(), dto);
    }

    @Patch(":id")
    @HttpCode(HttpStatus.NO_CONTENT)
    async update(
        @Session() session: SessionContainer,
        @Param("id") commentId: string,
        @Body() dto: UpdateCommentDto,
    ) {
        return this.commentService.update(session.getUserId(), commentId, dto);
    }

    @Delete(":id")
    async delete(
        @Session() session: SessionContainer,
        @Param("id") commentId: string,
        @Body() dto: DeleteCommentDto,
    ) {
        return this.commentService.delete(session.getUserId(), commentId, dto);
    }
}
