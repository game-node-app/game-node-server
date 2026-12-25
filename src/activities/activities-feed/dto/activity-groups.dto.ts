import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
    IsEnum,
    IsInt,
    IsOptional,
    IsString,
    IsTimeZone,
    MaxLength,
    Min,
} from "class-validator";
import { ClampLimit } from "../../../utils/request-bounds";
import { ActivityResponseDto } from "../../activities-repository/dto/activity-response.dto";
import { Game } from "../../../game/game-repository/entities/game.entity";
import { Profile } from "../../../profile/entities/profile.entity";
import { ActivityFeedCriteria } from "./activities-feed-request.dto";

export class ActivityHighlightsRequestDto {
    @ApiPropertyOptional({
        enum: ActivityFeedCriteria,
        default: ActivityFeedCriteria.ALL,
    })
    @IsOptional()
    @IsEnum(ActivityFeedCriteria)
    criteria?: ActivityFeedCriteria = ActivityFeedCriteria.ALL;
}

export class ActivityGroupsRequestDto extends ActivityHighlightsRequestDto {
    @ApiPropertyOptional({
        type: Number,
        default: 10,
        minimum: 1,
        maximum: 50,
        description: "Groups per page",
    })
    @IsOptional()
    @ClampLimit(50)
    @IsInt()
    @Min(1)
    limit?: number = 10;

    @ApiPropertyOptional({
        type: String,
        maxLength: 1024,
        description:
            "Opaque keyset cursor returned by the previous page's `nextCursor`",
    })
    @IsOptional()
    @IsString()
    @MaxLength(1024)
    cursor?: string;

    @ApiPropertyOptional({
        type: String,
        default: "UTC",
        description:
            "IANA time zone of the viewer. A group never crosses a day of this zone; send the same value on every page",
    })
    @IsOptional()
    @IsTimeZone()
    timeZone?: string = "UTC";
}

export class ActivityGroupDto {
    @ApiProperty({
        description:
            "Oldest activity of the group: likes and comments belong to it, so they stay when newer activities join",
    })
    id: string;

    @ApiProperty({
        example: "2026-12-25",
        description: "Calendar day of the group in the requested time zone",
    })
    day: string;

    @ApiProperty({
        type: () => [ActivityResponseDto],
        description: "Newest first; a preview when the group is large",
    })
    activities: ActivityResponseDto[];

    @ApiProperty({
        description:
            "Everything in the group: games added, achievements obtained, or activities for the other types",
    })
    totalCount: number;
}

export class ActivityGroupsResponseDto {
    @ApiProperty({ type: () => [ActivityGroupDto] })
    data: ActivityGroupDto[];

    @ApiPropertyOptional({ type: String, nullable: true })
    nextCursor: string | null;

    @ApiProperty()
    hasNextPage: boolean;
}

export class ActivityHighlightGameDto {
    @ApiProperty({ type: () => Game })
    game: Game;

    @ApiProperty({ description: "Different people with recent activity" })
    playersCount: number;
}

export class ActivityHighlightPersonDto {
    @ApiProperty({ type: () => Profile })
    profile: Profile;

    @ApiPropertyOptional({ type: () => Game, nullable: true })
    game: Game | null;
}

export class ActivityHighlightsResponseDto {
    @ApiProperty({ type: () => [ActivityHighlightGameDto] })
    games: ActivityHighlightGameDto[];

    @ApiProperty({ type: () => [ActivityHighlightPersonDto] })
    people: ActivityHighlightPersonDto[];
}
