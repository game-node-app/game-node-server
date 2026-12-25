import { ApiPropertyOptional, PickType } from "@nestjs/swagger";
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from "class-validator";
import { ClampLimit } from "../../utils/request-bounds";

export enum FeedCriteria {
    ALL = "all",
    FOLLOWING = "following",
}

export class GetFeedDto {
    @ApiPropertyOptional({
        enum: FeedCriteria,
        default: FeedCriteria.ALL,
        description: "`following` limits the feed to the viewer and followed profiles",
    })
    @IsOptional()
    @IsEnum(FeedCriteria)
    criteria?: FeedCriteria = FeedCriteria.ALL;

    @ApiPropertyOptional({
        type: Number,
        default: 10,
        minimum: 1,
        maximum: 50,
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
        format: "uuid",
        description: "Pin this live post first on page 1 and exclude it from scans",
    })
    @IsOptional()
    @IsUUID()
    postId?: string;
}

export class GetFeedHighlightsDto extends PickType(GetFeedDto, ["criteria"]) {}
