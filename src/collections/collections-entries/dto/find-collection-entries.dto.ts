import { CollectionEntry } from "../entities/collection-entry.entity";
import { BaseFindDto } from "../../../utils/base-find.dto";
import { ApiPropertyOptional, OmitType, PickType } from "@nestjs/swagger";
import { FindCollectionEntriesOrderBy } from "./collection-entries-order-by.dto";
import {
    IsArray,
    IsBoolean,
    IsDate,
    IsEnum,
    IsIn,
    IsInt,
    IsNumber,
    IsOptional,
    IsString,
    Max,
    MaxLength,
    Min,
    ValidateBy,
    ValidateIf,
} from "class-validator";
import { CollectionEntryStatus } from "../collections-entries.constants";
import { Expose, Transform } from "class-transformer";
import qs from "qs";
import { GameRepositoryFilterDto } from "../../../game/game-repository/dto/game-repository-filter.dto";
import { EGameCategory } from "../../../game/game-repository/game-repository.constants";
import { ToBoolean } from "../../../utils/toBoolean";
import {
    MaxListSize,
    MAX_REQUEST_LIST_SIZE,
} from "../../../utils/request-bounds";
import { LibraryVisibility } from "../../../libraries/library-visibility.constants";

const MAX_SEARCH_LENGTH = 256;
/** The spec bounds every list filter to 50 values. */
const MAX_FILTER_VALUES = 50;

const ORDER_BY_KEYS: (keyof FindCollectionEntriesOrderBy)[] = [
    "addedDate",
    "releaseDate",
    "userCustom",
    "lastActivity",
    "title",
    "rating",
    "playtime",
];

/**
 * Reads one filter after qs normalizes GET bracket and repeated syntax, like `orderBy` and
 * `gameFilters` do. Blank values are absent, so they cannot become 0 or false.
 */
function QueryParam<T>(parse: (value: unknown) => T) {
    return Transform(({ obj, key }) => {
        // The default array limit would turn lists over 20 values into objects.
        const parsed = qs.parse(qs.stringify(obj), {
            arrayLimit: MAX_REQUEST_LIST_SIZE,
        });
        return parse(parsed[key]);
    });
}

function blankToUndefined(value: unknown) {
    return typeof value === "string" && value.trim() === "" ? undefined : value;
}

function toNumber(value: unknown) {
    const scalar = blankToUndefined(value);
    return scalar === undefined ? undefined : Number(scalar);
}

function toStringList(value: unknown): string[] | undefined {
    const scalar = blankToUndefined(value);
    if (scalar === undefined) return undefined;
    return (Array.isArray(scalar) ? scalar : [scalar]).map(String);
}

function toNumberList(value: unknown): number[] | undefined {
    return toStringList(value)?.map(Number);
}

function toStringValue(value: unknown) {
    const scalar = blankToUndefined(value);
    return scalar === undefined ? undefined : String(scalar);
}

const TRUE_VALUES: unknown[] = ["1", "true", true, 1];
const FALSE_VALUES: unknown[] = ["0", "false", false, 0];

/**
 * Only the supported spellings become booleans; anything else is left unchanged so `@IsBoolean`
 * rejects it instead of silently flipping a filter.
 */
function toBoolean(value: unknown) {
    const scalar = blankToUndefined(value);
    if (scalar === undefined) return undefined;
    if (TRUE_VALUES.includes(scalar)) return true;
    if (FALSE_VALUES.includes(scalar)) return false;
    return scalar;
}

function toDate(value: unknown) {
    const scalar = blankToUndefined(value);
    return scalar === undefined ? undefined : new Date(scalar as string);
}

/** `from <= to`; a field that fails its own validators is left to them. */
function RangeFrom(fromProperty: string) {
    return ValidateBy({
        name: "rangeFrom",
        validator: {
            validate: (value, args) => {
                const from = (args?.object as Record<string, unknown>)?.[
                    fromProperty
                ];
                if (from === undefined || value === undefined) return true;
                const fromTime =
                    from instanceof Date ? from.getTime() : Number(from);
                const toTime =
                    value instanceof Date ? value.getTime() : Number(value);
                return (
                    Number.isNaN(fromTime) ||
                    Number.isNaN(toTime) ||
                    fromTime <= toTime
                );
            },
            defaultMessage: (args) =>
                `${args?.property} must be greater than or equal to ${fromProperty}`,
        },
    });
}

/** One known sort key per request, so the builder never has to combine sorts. */
function SingleOrderKey() {
    return ValidateBy({
        name: "singleOrderKey",
        validator: {
            validate: (value) =>
                typeof value === "object" &&
                value !== null &&
                !Array.isArray(value) &&
                Object.keys(value).length === 1 &&
                Object.entries(value).every(
                    ([key, direction]) =>
                        ORDER_BY_KEYS.includes(
                            key as keyof FindCollectionEntriesOrderBy,
                        ) &&
                        typeof direction === "string" &&
                        /^(asc|desc)$/i.test(direction),
                ),
            defaultMessage: () =>
                `orderBy must have exactly one key among ${ORDER_BY_KEYS.join(
                    ", ",
                )} mapped to ASC or DESC`,
        },
    });
}

export class FindCollectionEntriesGameFilterDto extends PickType(
    GameRepositoryFilterDto,
    ["category", "status"],
) {}

export class FindCollectionEntriesDto extends OmitType(
    BaseFindDto<CollectionEntry>,
    ["search", "orderBy"],
) {
    @ApiPropertyOptional({ type: String, maxLength: MAX_SEARCH_LENGTH })
    @ValidateIf((_dto, value) => value !== undefined)
    @IsString()
    @MaxLength(MAX_SEARCH_LENGTH)
    // Read the original value to validate it before implicit conversion.
    @Transform(({ obj, key }) => {
        const raw = (obj as Record<string, unknown>)[key];
        if (
            typeof raw === "string" &&
            raw.length <= MAX_SEARCH_LENGTH &&
            raw.trim() === ""
        ) {
            return undefined;
        }
        return raw;
    })
    search?: string;
    @IsOptional()
    // Forces orderBy's Transform to run
    @Expose({ name: "orderBy" })
    // This extra logic makes the orderBy work for GET request parameters
    @Transform(({ obj }) => {
        const rawQueryString = qs.stringify(obj);
        const parsed = qs.parse(rawQueryString);
        const orderBy = blankToUndefined(parsed.orderBy);
        if (
            typeof orderBy !== "object" ||
            orderBy === null ||
            Array.isArray(orderBy)
        ) {
            return orderBy;
        }
        return Object.fromEntries(
            Object.entries(orderBy).map(([key, direction]) => [
                key,
                typeof direction === "string"
                    ? direction.toUpperCase()
                    : direction,
            ]),
        );
    })
    @SingleOrderKey()
    orderBy?: FindCollectionEntriesOrderBy;
    @ApiPropertyOptional({
        description:
            "One status or a list of statuses. Entries match any of them.",
        enum: CollectionEntryStatus,
        isArray: true,
        maxItems: MAX_FILTER_VALUES,
    })
    @IsOptional()
    // Forces the Transform below to run for `status[]=…` query keys
    @Expose()
    @QueryParam(toStringList)
    @IsArray()
    @IsEnum(CollectionEntryStatus, { each: true })
    @MaxListSize(MAX_FILTER_VALUES)
    status?: CollectionEntryStatus[];
    @IsOptional()
    // Forces orderBy's Transform to run
    @Expose({ name: "gameFilters" })
    // This extra logic makes the orderBy work for GET request parameters
    @Transform(({ obj }) => {
        const rawQueryString = qs.stringify(obj);
        const parsed = qs.parse(rawQueryString);

        return (
            parsed.gameFilters ?? {
                category: [
                    EGameCategory.Main,
                    EGameCategory.Remaster,
                    EGameCategory.Remake,
                    EGameCategory.ExpandedGame,
                ],
            }
        );
    })
    gameFilters?: FindCollectionEntriesGameFilterDto;
    @IsOptional()
    @ToBoolean()
    hasCustomCover?: boolean;
    @ApiPropertyOptional({ type: [Number], maxItems: MAX_FILTER_VALUES })
    @IsOptional()
    // Forces the Transform below to run for `platformIds[]=…` query keys
    @Expose()
    @QueryParam(toNumberList)
    @IsArray()
    @IsNumber(undefined, { each: true })
    @MaxListSize(MAX_FILTER_VALUES)
    platformIds?: number[];
    @ApiPropertyOptional({ type: [Number], maxItems: MAX_FILTER_VALUES })
    @IsOptional()
    // Forces the Transform below to run for `genreIds[]=…` query keys
    @Expose()
    @QueryParam(toNumberList)
    @IsArray()
    @IsNumber(undefined, { each: true })
    @MaxListSize(MAX_FILTER_VALUES)
    genreIds?: number[];
    @ApiPropertyOptional({ type: [String], maxItems: MAX_FILTER_VALUES })
    @IsOptional()
    // Forces the Transform below to run for `collectionIds[]=…` query keys
    @Expose()
    @QueryParam(toStringList)
    @IsArray()
    @IsString({ each: true })
    @MaxListSize(MAX_FILTER_VALUES)
    collectionIds?: string[];
    @ApiPropertyOptional({
        type: Boolean,
        description: "Only entries outside every collection.",
    })
    @IsOptional()
    @QueryParam(toBoolean)
    @IsBoolean()
    notInCollection?: boolean;
    @ApiPropertyOptional({ type: Boolean })
    @IsOptional()
    @QueryParam(toBoolean)
    @IsBoolean()
    isFavorite?: boolean;
    @ApiPropertyOptional({ type: Boolean })
    @IsOptional()
    @QueryParam(toBoolean)
    @IsBoolean()
    hasReview?: boolean;
    @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 5 })
    @IsOptional()
    @QueryParam(toNumber)
    @IsNumber()
    @Min(0)
    @Max(5)
    minRating?: number;
    @ApiPropertyOptional({ type: Boolean })
    @IsOptional()
    @QueryParam(toBoolean)
    @IsBoolean()
    includeUnrated?: boolean;
    @ApiPropertyOptional({ type: Number, minimum: 0 })
    @IsOptional()
    @QueryParam(toNumber)
    @IsInt()
    @Min(0)
    playtimeMinSeconds?: number;
    @ApiPropertyOptional({ type: Number, minimum: 0 })
    @IsOptional()
    @QueryParam(toNumber)
    @IsInt()
    @Min(0)
    @RangeFrom("playtimeMinSeconds")
    playtimeMaxSeconds?: number;
    @ApiPropertyOptional({ type: Number, minimum: 0 })
    @IsOptional()
    @QueryParam(toNumber)
    @IsInt()
    @Min(0)
    releaseYearFrom?: number;
    @ApiPropertyOptional({ type: Number, minimum: 0 })
    @IsOptional()
    @QueryParam(toNumber)
    @IsInt()
    @Min(0)
    @RangeFrom("releaseYearFrom")
    releaseYearTo?: number;
    @ApiPropertyOptional({ type: Number, minimum: 0 })
    @IsOptional()
    @QueryParam(toNumber)
    @IsInt()
    @Min(0)
    finishYearFrom?: number;
    @ApiPropertyOptional({ type: Number, minimum: 0 })
    @IsOptional()
    @QueryParam(toNumber)
    @IsInt()
    @Min(0)
    @RangeFrom("finishYearFrom")
    finishYearTo?: number;
    @ApiPropertyOptional({ type: String, format: "date-time" })
    @IsOptional()
    @QueryParam(toDate)
    @IsDate()
    addedFrom?: Date;
    @ApiPropertyOptional({ type: String, format: "date-time" })
    @IsOptional()
    @QueryParam(toDate)
    @IsDate()
    @RangeFrom("addedFrom")
    addedTo?: Date;
    @ApiPropertyOptional({
        description: "Entry visibility levels. Entries match any of them.",
        enum: LibraryVisibility,
        isArray: true,
        maxItems: MAX_FILTER_VALUES,
    })
    @IsOptional()
    // Forces the Transform below to run for `visibility[]=…` query keys
    @Expose()
    @QueryParam(toStringList)
    @IsArray()
    @IsEnum(LibraryVisibility, { each: true })
    @MaxListSize(MAX_FILTER_VALUES)
    visibility?: LibraryVisibility[];
    @ApiPropertyOptional({ type: Boolean })
    @IsOptional()
    @QueryParam(toBoolean)
    @IsBoolean()
    inCommon?: boolean;
    @ApiPropertyOptional({ enum: ["all", "any"], default: "all" })
    @IsOptional()
    @QueryParam(toStringValue)
    @IsIn(["all", "any"])
    match?: "all" | "any";
}
