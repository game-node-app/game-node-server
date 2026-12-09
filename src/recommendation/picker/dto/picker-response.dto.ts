import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { PickerPlaytime } from "./picker-filters.dto";

export enum PickerReasonType {
    QUEUED = "queued",
    FITS_PLAYTIME = "fits_playtime",
    SIMILAR = "similar",
    FRIENDS_FINISHED = "friends_finished",
}

export enum PickerDailyKind {
    SHORT_SESSION = "short_session",
    LONGEST_QUEUED = "longest_queued",
    MATCHES_YOU = "matches_you",
}

export class PickerItemDto {
    @ApiProperty()
    gameId: number;

    @ApiProperty({ type: Number, nullable: true })
    ttbMainSeconds: number | null;

    /** Platforms of this library entry, e.g. `["PC", "PS5"]`. */
    @ApiProperty({ type: [String] })
    platformAbbreviations: string[];

    /** `plannedAt`, falling back to the entry's `createdAt`, ISO 8601. */
    @ApiProperty({ type: String, format: "date-time" })
    plannedAt: string;
}

export class PickerReasonDto {
    @ApiProperty({ enum: PickerReasonType })
    type: PickerReasonType;

    @ApiPropertyOptional({ type: String, format: "date-time" })
    since?: string;

    @ApiPropertyOptional({ enum: PickerPlaytime })
    playtime?: PickerPlaytime;

    @ApiPropertyOptional()
    similarGameId?: number;

    @ApiPropertyOptional()
    similarGameName?: string;

    /** The user's rating of the similar game. */
    @ApiPropertyOptional()
    rating?: number;

    /** Followed users that finished the game. */
    @ApiPropertyOptional()
    count?: number;

    @ApiPropertyOptional({ type: Number, nullable: true })
    averageRating?: number | null;
}

export class PickerSuggestionDto extends PickerItemDto {
    @ApiProperty({ type: [PickerReasonDto] })
    reasons: PickerReasonDto[];
}

export class PickerCountResponseDto {
    @ApiProperty()
    count: number;
}

export class PickerDrawResponseDto {
    @ApiProperty()
    count: number;

    @ApiProperty({ type: PickerSuggestionDto, nullable: true })
    suggestion: PickerSuggestionDto | null;
}

export class PickerDuelResponseDto {
    @ApiProperty({ type: [PickerItemDto] })
    items: PickerItemDto[];
}

export class PickerDailyItemDto extends PickerItemDto {
    @ApiProperty({ enum: PickerDailyKind })
    kind: PickerDailyKind;

    @ApiPropertyOptional()
    similarGameId?: number;

    @ApiPropertyOptional()
    similarGameName?: string;

    @ApiPropertyOptional()
    rating?: number;
}

export class PickerDailyResponseDto {
    @ApiProperty()
    plannedCount: number;

    @ApiProperty({ type: [PickerDailyItemDto] })
    items: PickerDailyItemDto[];
}

export class PickerStatusCountsDto {
    @ApiProperty()
    planned: number;

    @ApiProperty()
    playing: number;

    @ApiProperty()
    dropped: number;
}

export class PickerCollectionOptionDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    name: string;

    @ApiProperty()
    count: number;
}

export class PickerPlatformOptionDto {
    @ApiProperty()
    id: number;

    @ApiProperty()
    name: string;

    @ApiProperty({ type: String, nullable: true })
    abbreviation: string | null;
}

export class PickerOptionsResponseDto {
    @ApiProperty()
    plannedCount: number;

    @ApiProperty({ type: PickerStatusCountsDto })
    statusCounts: PickerStatusCountsDto;

    @ApiProperty({ type: [PickerCollectionOptionDto] })
    collections: PickerCollectionOptionDto[];

    @ApiProperty({ type: [PickerPlatformOptionDto] })
    platforms: PickerPlatformOptionDto[];
}
