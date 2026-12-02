import {
    IsNotEmpty,
    IsNumber,
    IsOptional,
    IsString,
    Length,
    Max,
    MaxLength,
    Min,
    MinLength,
} from "class-validator";
import { Transform } from "class-transformer";
import { MAX_USER_HTML_LENGTH, MaxListSize } from "../../utils/request-bounds";

export class CreateReviewDto {
    @IsNumber()
    @IsNotEmpty()
    gameId: number;
    @IsString()
    @MinLength(4)
    @MaxLength(MAX_USER_HTML_LENGTH)
    @IsOptional()
    @Transform(({ value }) => {
        if (
            typeof value === "string" &&
            (value.trim().length === 0 || value === "<p></p>")
        ) {
            return null;
        }

        return value;
    })
    content?: string;
    @IsNumber()
    @Min(0)
    @Max(5)
    rating: number;
    @IsOptional()
    @IsString({ each: true })
    @Length(36, undefined, {
        each: true,
    })
    @MaxListSize()
    mentionedUserIds?: string[] = [];
}
