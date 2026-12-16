import {
    IsBoolean,
    IsEnum,
    IsInt,
    IsNumber,
    IsOptional,
    IsString,
    Max,
    MaxLength,
    Min,
} from "class-validator";
import { Transform, Type } from "class-transformer";
import { ClampLimit, MAX_PAGE_LIMIT } from "../../utils/request-bounds";

export enum GameReviewsFeedSort {
    TRENDING = "trending",
    RECENT = "recent",
    RATING = "rating",
}

const blankToUndefined = (value: unknown) =>
    typeof value === "string" && value.trim() === "" ? undefined : value;

export class FindGameReviewsFeedDto {
    @IsOptional()
    @IsEnum(GameReviewsFeedSort)
    sort?: GameReviewsFeedSort = GameReviewsFeedSort.TRENDING;

    @IsOptional()
    @Transform(({ value, obj, key }) => {
        const raw = (obj as Record<string, unknown>)[key];
        const scalar = blankToUndefined(raw !== undefined ? raw : value);
        return scalar === undefined ? undefined : Number(scalar);
    })
    @IsInt()
    @Min(1)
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
    @Transform(({ value }) => blankToUndefined(value))
    @IsString()
    @MaxLength(256)
    cursor?: string;

    @IsOptional()
    @IsNumber()
    @IsInt()
    @Min(1)
    @Max(MAX_PAGE_LIMIT)
    @ClampLimit(MAX_PAGE_LIMIT)
    limit?: number = 20;
}
