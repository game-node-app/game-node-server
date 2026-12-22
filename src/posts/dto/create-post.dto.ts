import { Transform } from "class-transformer";
import {
    IsArray,
    IsBoolean,
    IsNotEmpty,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
    MaxLength,
    ValidateBy,
} from "class-validator";
import { MAX_USER_HTML_LENGTH, MaxListSize } from "../../utils/request-bounds";
import { POST_MAX_CAPTURES } from "../post-captures.util";

function UniqueCaseInsensitive() {
    return ValidateBy({
        name: "uniqueCaseInsensitive",
        validator: {
            validate: (value) =>
                !Array.isArray(value) ||
                new Set(
                    value.map((entry) =>
                        typeof entry === "string" ? entry.toLowerCase() : entry,
                    ),
                ).size === value.length,
            defaultMessage: () => "captureIds must be unique",
        },
    });
}

export class CreatePostDto {
    @IsOptional()
    @IsString()
    @MaxLength(MAX_USER_HTML_LENGTH)
    content?: string = "";
    @IsNotEmpty()
    @IsNumber()
    gameId: number;
    @IsOptional()
    @IsArray()
    @IsUUID(undefined, { each: true })
    @MaxListSize(POST_MAX_CAPTURES)
    @UniqueCaseInsensitive()
    captureIds?: string[];
    // Consent to publish: the raw value, because implicit conversion turns any text into `true`.
    @IsOptional()
    @Transform(({ obj }) => obj.makeCapturesPublic)
    @IsBoolean()
    makeCapturesPublic?: boolean;
}
