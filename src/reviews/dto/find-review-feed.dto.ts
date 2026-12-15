import {
    IsBoolean,
    IsEnum,
    IsIn,
    IsInt,
    IsNumber,
    IsOptional,
    IsString,
    Max,
    MaxLength,
    Min,
} from "class-validator";
import { Transform, Type } from "class-transformer";
import {
    ClampLimit,
    MAX_OFFSET,
    MAX_PAGE_LIMIT,
} from "../../utils/request-bounds";
import {
    SUPPORTED_LOCALES,
    type SupportedLocale,
} from "../../translation/translation.registry";

export enum ReviewFeedCriteria {
    ALL = "all",
    FOLLOWING = "following",
    TRENDING = "trending",
}

const blankToUndefined = (value: unknown) =>
    typeof value === "string" && value.trim() === "" ? undefined : value;

export class FindReviewFeedDto {
    @IsOptional()
    @IsEnum(ReviewFeedCriteria)
    criteria?: ReviewFeedCriteria = ReviewFeedCriteria.ALL;

    @IsOptional()
    @Transform(({ value }) => {
        const scalar = blankToUndefined(value);
        return scalar === undefined ? undefined : Number(scalar);
    })
    @IsNumber()
    @Min(0.5)
    @Max(5)
    rating?: number;

    @IsOptional()
    @Type(() => String)
    @Transform(({ value }) => {
        const scalar = blankToUndefined(value);
        if (scalar === undefined) return undefined;
        if (typeof scalar === "boolean") return scalar;
        if (typeof scalar === "number") return scalar !== 0;
        const normalized = String(scalar).trim().toLowerCase();
        if (normalized === "true" || normalized === "1") return true;
        if (normalized === "false" || normalized === "0") return false;
        return scalar;
    })
    @IsBoolean()
    withContent?: boolean;

    @IsOptional()
    @IsIn(SUPPORTED_LOCALES)
    targetLocale?: SupportedLocale;

    @IsOptional()
    @Transform(({ value }) => blankToUndefined(value))
    @IsString()
    @MaxLength(256)
    cursor?: string;

    /** Legacy offset fallback for clients that do not send a cursor yet. */
    @IsOptional()
    @IsNumber()
    @IsInt()
    @Min(0)
    @Max(MAX_OFFSET)
    offset?: number = 0;

    @IsOptional()
    @IsNumber()
    @IsInt()
    @Min(1)
    @Max(MAX_PAGE_LIMIT)
    @ClampLimit(MAX_PAGE_LIMIT)
    limit?: number = 30;
}
