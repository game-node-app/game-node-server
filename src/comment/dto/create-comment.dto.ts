import { CommentSourceType } from "../comment.constants";
import {
    IsEnum,
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    Length,
    MaxLength,
    MinLength,
} from "class-validator";
import { MAX_USER_HTML_LENGTH } from "../../utils/request-bounds";

export class CreateCommentDto {
    /**
     * UUID of the target entity. Comments can only be attributed to
     * UUID based entities.
     */
    @IsNotEmpty()
    @IsString()
    @Length(36)
    sourceId: string;
    @IsNotEmpty()
    @IsEnum(CommentSourceType)
    sourceType: CommentSourceType;
    @IsNotEmpty()
    @IsString()
    @MinLength(1)
    @MaxLength(MAX_USER_HTML_LENGTH)
    content: string;
    @IsOptional()
    @Length(36)
    childOf?: string;
    /**
     * Comment of the `childOf` thread being answered, when it is itself a reply.
     * The thread stays one level deep; this only decides who is notified.
     */
    @IsOptional()
    @IsUUID()
    replyToId?: string;
}
