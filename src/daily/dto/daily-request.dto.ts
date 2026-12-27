import {
    ArrayMaxSize,
    IsArray,
    IsBoolean,
    IsDate,
    IsEnum,
    IsIn,
    IsInt,
    IsOptional,
    Max,
    Min,
    ValidateBy,
    ValidateNested,
} from "class-validator";
import { MAX_OFFSET } from "../../utils/request-bounds";
import { Transform, Type } from "class-transformer";
import { ApiProperty, PickType } from "@nestjs/swagger";
import { BaseFindDto } from "../../utils/base-find.dto";
import { DailyMode, WORD_SEARCH_DIFFICULTIES } from "../daily.constants";
import {
    WORD_SEARCH_MAX_SIZE,
    WORD_SEARCH_MAX_WORDS,
} from "../daily-word-search";
import { DailyPuzzle } from "../entity/daily-puzzle.entity";
import type {
    DailyRankingPeriod,
    DailyRankingScope,
} from "../daily-ranking.utils";
import type { DailyPuzzleKind, WordSearchDifficulty } from "../daily.constants";

// class-validator's `each` checks can't allow null entries, so the skip-aware list gets its own rule.
const IsGuessList = () =>
    ValidateBy({
        name: "isGuessList",
        validator: {
            validate: (value: unknown) =>
                Array.isArray(value) &&
                value.length <= 10 &&
                value.every(
                    (id) => id === null || (Number.isSafeInteger(id) && id > 0),
                ),
            defaultMessage: () =>
                "guesses must be at most 10 game ids, or null for a skip",
        },
    });

const IsWordSearchPaths = () =>
    ValidateBy({
        name: "isWordSearchPaths",
        validator: {
            validate: (value: unknown) =>
                Array.isArray(value) &&
                value.length <= WORD_SEARCH_MAX_WORDS * 2 &&
                value.every(
                    (path) =>
                        Array.isArray(path) &&
                        path.length >= 4 &&
                        path.length <= WORD_SEARCH_MAX_SIZE &&
                        path.every(
                            (cell) =>
                                Number.isSafeInteger(cell) &&
                                cell >= 0 &&
                                cell <
                                    WORD_SEARCH_MAX_SIZE * WORD_SEARCH_MAX_SIZE,
                        ),
                ),
            defaultMessage: () =>
                "paths must be cell-index arrays of length 4..10 within the 10x10 grid",
        },
    });

export class DailyArchiveRequestDto extends PickType(BaseFindDto<DailyPuzzle>, [
    "offset",
    "limit",
]) {
    @IsOptional()
    @IsEnum(DailyMode)
    mode?: DailyMode;
}

export class DailyResultsRequestDto {
    @IsOptional()
    @IsEnum(DailyMode)
    mode?: DailyMode;
    @IsOptional()
    @IsIn(["daily", "weekly"])
    kind?: DailyPuzzleKind;
}

export class DailyPlayRequestDto {
    /** Guessed game ids in order, `null` for a skip. */
    @ApiProperty({
        type: "array",
        items: { type: "integer", nullable: true },
        maxItems: 10,
    })
    @IsGuessList()
    guesses: (number | null)[];
    /**
     * Specs mode only: how many guesses existed when the hint (one revealed column, costing an attempt) was used.
     */
    @IsOptional()
    @IsInt()
    @Min(5)
    hintAt?: number | null;
}

export class DailyWordSearchPlayRequestDto {
    /** Explicitly starts the puzzle clock (`DailyResult.createdAt`) and reveals the grid. */
    @IsOptional()
    @Transform(({ value }) =>
        value === true || value === "true"
            ? true
            : value === false || value === "false"
              ? false
              : value,
    )
    @IsBoolean()
    start?: boolean;

    /** Which board to play. Required to start; fixed afterwards for signed-in players. */
    @ApiProperty({ enum: WORD_SEARCH_DIFFICULTIES, required: false })
    @IsOptional()
    @IsIn(WORD_SEARCH_DIFFICULTIES)
    difficulty?: WordSearchDifficulty;

    /** Selected cell paths (`row * size + column`) in selection order. */
    @ApiProperty({
        type: "array",
        items: { type: "array", items: { type: "integer" } },
        required: false,
    })
    @IsOptional()
    @IsWordSearchPaths()
    paths?: number[][];

    /** Guest start instant (ISO-8601). Ignored when signed in: the server keeps the clock. */
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    startedAt?: Date;

    /** Guest elapsed seconds, used only for unranked guest evaluation when signed out. */
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(86400)
    elapsedSeconds?: number;
}

export class DailyPracticeStartRequestDto {
    /** Practice exists for the two competition modes only. */
    @IsIn([DailyMode.COVER, DailyMode.SPECS])
    mode: DailyMode;
}

export class DailyImportResultItemDto extends DailyPlayRequestDto {
    @IsInt()
    @Min(1)
    puzzleId: number;

    /** Word search only: the board the guest played. */
    @ApiProperty({ enum: WORD_SEARCH_DIFFICULTIES, required: false })
    @IsOptional()
    @IsIn(WORD_SEARCH_DIFFICULTIES)
    difficulty?: WordSearchDifficulty;

    /** Word search only: cell paths of every word on that board. */
    @ApiProperty({
        type: "array",
        items: { type: "array", items: { type: "integer" } },
        required: false,
    })
    @IsOptional()
    @IsWordSearchPaths()
    wordSearchPaths?: number[][];

    /** Word search only: guest resolution time in seconds. */
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(86400)
    elapsedSeconds?: number;
}

export class DailyImportResultsRequestDto {
    @IsArray()
    @ArrayMaxSize(200)
    @ValidateNested({ each: true })
    @Type(() => DailyImportResultItemDto)
    results: DailyImportResultItemDto[];
}

export class DailyRankingRequestDto {
    @IsOptional()
    @IsIn(["today", "week", "month", "all"])
    period?: DailyRankingPeriod = "week";
    @IsOptional()
    @IsEnum(DailyMode)
    mode?: DailyMode;
    @IsOptional()
    @IsIn(["all", "following"])
    scope?: DailyRankingScope = "all";
    @IsOptional()
    @IsInt()
    @Min(0)
    @Max(MAX_OFFSET)
    offset?: number = 0;
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(100)
    limit?: number = 20;
}
