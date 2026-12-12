import {
    IsArray,
    IsBoolean,
    IsEnum,
    IsInt,
    IsOptional,
    IsUUID,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { MaxListSize } from "../../../utils/request-bounds";

export enum PickerStatus {
    PLANNED = "planned",
    PLAYING = "playing",
    DROPPED = "dropped",
}

export enum PickerPlaytime {
    ANY = "any",
    SHORT = "short",
    MEDIUM = "medium",
    LONG = "long",
}

export enum PickerMood {
    ANY = "any",
    RELAX = "relax",
    STORY = "story",
    CHALLENGE = "challenge",
    ACTION = "action",
}

/**
 * Shared by every picker endpoint that draws from the user's library.
 * With `includeExternal` the draw may also consider games outside it.
 * Snoozed games ("Agora não") are always excluded, whatever the filters say.
 */
export class PickerFiltersDto {
    @ApiPropertyOptional({
        enum: PickerStatus,
        isArray: true,
        default: [PickerStatus.PLANNED],
    })
    @IsOptional()
    @IsArray()
    @IsEnum(PickerStatus, { each: true })
    @MaxListSize(50)
    statuses?: PickerStatus[];

    /** Restricts the draw to entries of this collection of the signed-in user. */
    @ApiPropertyOptional()
    @IsOptional()
    @IsUUID()
    collectionId?: string;

    @ApiPropertyOptional({
        default: false,
        description:
            "Also draws released games outside the library that are similar to games the user rated 4+, finished or favorited. Ignored when `collectionId` is set.",
    })
    @IsOptional()
    @IsBoolean()
    includeExternal?: boolean;

    @ApiPropertyOptional({
        enum: PickerPlaytime,
        default: PickerPlaytime.ANY,
        description:
            "Main story time-to-beat: short <= 10h, medium 10-30h, long >= 30h. Unknown TTB only matches 'any'.",
    })
    @IsOptional()
    @IsEnum(PickerPlaytime)
    playtime?: PickerPlaytime;

    @ApiPropertyOptional({
        type: [Number],
        description:
            "Entries owned on any of these platforms; for games outside the library, games released for them.",
    })
    @IsOptional()
    @IsArray()
    @IsInt({ each: true })
    @MaxListSize(50)
    platformIds?: number[];

    @ApiPropertyOptional({
        enum: PickerMood,
        default: PickerMood.ANY,
        description: "Maps to IGDB genre/theme ids.",
    })
    @IsOptional()
    @IsEnum(PickerMood)
    mood?: PickerMood;

    /** Games already shown to the user ("Sortear outro"). */
    @ApiPropertyOptional({ type: [Number] })
    @IsOptional()
    @IsArray()
    @IsInt({ each: true })
    excludeGameIds?: number[];
}

export class PickerSnoozeRequestDto {
    @ApiProperty()
    @IsInt()
    gameId: number;
}

export class PickerSuggestionRequestDto {
    @ApiProperty()
    @IsInt()
    gameId: number;

    @ApiPropertyOptional({
        enum: PickerPlaytime,
        default: PickerPlaytime.ANY,
    })
    @IsOptional()
    @IsEnum(PickerPlaytime)
    playtime?: PickerPlaytime;
}
