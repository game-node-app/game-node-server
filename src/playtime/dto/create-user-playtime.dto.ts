import { ApiProperty, ApiPropertyOptional, OmitType } from "@nestjs/swagger";
import { UserPlaytime } from "../entity/user-playtime.entity";
import { Type } from "class-transformer";
import {
    IsDate,
    IsEnum,
    IsInt,
    IsOptional,
    Max,
    Min,
    NotEquals,
} from "class-validator";
import { UserPlaytimeSource } from "../playtime.constants";

// Desktop time has a counter per device; one total would replace them all.
const MANUAL_SOURCES = Object.values(UserPlaytimeSource).filter(
    (source) => source !== UserPlaytimeSource.DESKTOP,
);

export class CreateUserPlaytimeDto extends OmitType(UserPlaytime, [
    "id",
    "profile",
    "game",
    "platform",
    "createdAt",
    "updatedAt",
    "totalPlayCount",
    "recentPlaytimeSeconds",
    "checksum",
]) {
    recentPlaytimeSeconds: number | undefined;
    totalPlayCount: number | undefined;
}

export class SubmitUserPlaytimeDto extends OmitType(CreateUserPlaytimeDto, [
    "profileUserId",
    "firstPlayedDate",
    "totalPlayCount",
    "recentPlaytimeSeconds",
]) {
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

    @ApiProperty({ enum: MANUAL_SOURCES })
    @IsEnum(UserPlaytimeSource)
    @NotEquals(UserPlaytimeSource.DESKTOP)
    source: UserPlaytimeSource;

    @ApiProperty({ type: "integer" })
    @IsInt()
    @Min(0)
    @Max(2147483647)
    totalPlaytimeSeconds: number;

    @ApiPropertyOptional({ type: Date, nullable: true })
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    lastPlayedDate: Date | null | undefined;

    /** Absent or null keeps the date that is already known. */
    @ApiPropertyOptional({ type: Date, nullable: true })
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    firstPlayedDate?: Date | null;
}
