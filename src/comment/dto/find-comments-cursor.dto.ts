import {
    IsEnum,
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    Length,
    Max,
    MaxLength,
    Min,
} from "class-validator";
import { Transform } from "class-transformer";
import { CommentSourceType } from "../comment.constants";
import { ClampLimit, MAX_PAGE_LIMIT } from "../../utils/request-bounds";

const blankToUndefined = (value: unknown) =>
    typeof value === "string" && value.trim() === "" ? undefined : value;

export class FindCommentsCursorDto {
    @IsNotEmpty()
    @IsString()
    @Length(36)
    sourceId: string;

    @IsNotEmpty()
    @IsEnum(CommentSourceType)
    sourceType: CommentSourceType;

    @IsOptional()
    @Transform(({ value }) => blankToUndefined(value))
    @IsString()
    @MaxLength(256)
    cursor?: string;

    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(MAX_PAGE_LIMIT)
    @ClampLimit(MAX_PAGE_LIMIT)
    limit?: number = 20;
}
