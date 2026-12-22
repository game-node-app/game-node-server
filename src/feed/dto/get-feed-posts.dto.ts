import { ApiPropertyOptional, PickType } from "@nestjs/swagger";
import { IsInt, IsOptional, IsString, MaxLength, Min } from "class-validator";
import { GetFeedDto } from "./get-feed.dto";

export class GetFeedPostsDto extends PickType(GetFeedDto, [
    "limit",
    "cursor",
] as const) {
    @ApiPropertyOptional({ type: Number, description: "Posts about this game" })
    @IsOptional()
    @IsInt()
    @Min(1)
    gameId?: number;

    @ApiPropertyOptional({ type: String, description: "Posts by this profile" })
    @IsOptional()
    @IsString()
    @MaxLength(64)
    profileUserId?: string;
}
