import { ApiProperty, getSchemaPath } from "@nestjs/swagger";
import {
    ActivityCommentDto,
    PostCommentDto,
    ReviewCommentDto,
} from "./comment.dto";
import type { AnyCommentDto } from "./comment.dto";

export class FindCommentsCursorResponseDto {
    @ApiProperty({
        type: "array",
        oneOf: [
            { $ref: getSchemaPath(ReviewCommentDto) },
            { $ref: getSchemaPath(ActivityCommentDto) },
            { $ref: getSchemaPath(PostCommentDto) },
        ],
    })
    data: AnyCommentDto[] = [];

    @ApiProperty({ nullable: true, type: String })
    nextCursor: string | null = null;

    @ApiProperty()
    hasNextPage: boolean = false;

    @ApiProperty()
    totalItems: number = 0;
}
