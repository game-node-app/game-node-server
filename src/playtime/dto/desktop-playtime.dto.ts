import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
    ArrayMaxSize,
    ArrayMinSize,
    ArrayUnique,
    IsArray,
    IsDate,
    IsInt,
    IsObject,
    IsOptional,
    Matches,
    Max,
    Min,
    ValidateNested,
} from "class-validator";

// Lowercase only: stream keys are unique without regard to case in the database.
const DEVICE_ID = /^[a-z0-9_-]{8,64}$/;
const COUNTER_KEY = /^[a-z0-9_-]{1,64}$/;

export class DesktopPlaytimeCounterDto {
    @ApiProperty({
        description: "Opaque id of one local game on the device.",
        pattern: COUNTER_KEY.source,
    })
    @Matches(COUNTER_KEY)
    key: string;

    @ApiProperty({ type: "integer" })
    @IsInt()
    @Min(1)
    @Max(Number.MAX_SAFE_INTEGER)
    gameId: number;

    @ApiProperty({ type: "integer" })
    @IsInt()
    @Min(1)
    @Max(Number.MAX_SAFE_INTEGER)
    platformId: number;

    @ApiProperty({
        type: "integer",
        description:
            "Lifetime seconds measured on the device. 0 withdraws the counter.",
    })
    @IsInt()
    @Min(0)
    @Max(2147483647)
    totalPlaytimeSeconds: number;

    @ApiPropertyOptional({ type: Date, nullable: true })
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    firstPlayedDate?: Date | null;

    @ApiPropertyOptional({ type: Date, nullable: true })
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    lastPlayedDate?: Date | null;
}

export class SubmitDesktopPlaytimeDto {
    @ApiProperty({
        description: "Opaque id of one GameNode Desktop installation.",
        pattern: DEVICE_ID.source,
    })
    @Matches(DEVICE_ID)
    deviceId: string;

    @ApiProperty({
        type: [DesktopPlaytimeCounterDto],
        minItems: 1,
        maxItems: 100,
    })
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(100)
    @ArrayUnique((counter: DesktopPlaytimeCounterDto) => counter?.key)
    @IsObject({ each: true })
    @ValidateNested({ each: true })
    @Type(() => DesktopPlaytimeCounterDto)
    counters: DesktopPlaytimeCounterDto[];
}

export enum DesktopPlaytimeStatus {
    ACCEPTED = "accepted",
    UNKNOWN_GAME = "unknown_game",
    UNKNOWN_PLATFORM = "unknown_platform",
}

export class DesktopPlaytimeResultDto {
    key: string;
    @ApiProperty({ enum: DesktopPlaytimeStatus })
    status: DesktopPlaytimeStatus;
}

export class SubmitDesktopPlaytimeResponseDto {
    @ApiProperty({ type: [DesktopPlaytimeResultDto] })
    results: DesktopPlaytimeResultDto[];
}

export class StoredDesktopPlaytimeCounterDto {
    deviceId: string;
    key: string;
    gameId: number;
    platformId: number;
    totalPlaytimeSeconds: number;
    @ApiProperty({ type: Date, nullable: true })
    firstPlayedDate: Date | null;
    @ApiProperty({ type: Date, nullable: true })
    lastPlayedDate: Date | null;
}

export class FindDesktopPlaytimeResponseDto {
    @ApiProperty({ type: [StoredDesktopPlaytimeCounterDto] })
    counters: StoredDesktopPlaytimeCounterDto[];
}
