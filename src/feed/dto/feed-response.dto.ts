import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
    CaptureAuthorSummaryDto,
    CaptureFeedGroupDto,
    CaptureGameSummaryDto,
    CaptureResponseDto,
} from "../../captures/dto/capture.dto";

export class FeedPostDto {
    @ApiProperty()
    id: string;

    @ApiProperty()
    content: string;

    @ApiProperty()
    profileUserId: string;

    @ApiProperty({ example: 1029 })
    gameId: number;

    @ApiProperty({ type: String, format: "date-time" })
    createdAt: Date;

    @ApiPropertyOptional({ type: () => CaptureAuthorSummaryDto, nullable: true })
    author: CaptureAuthorSummaryDto | null;

    @ApiPropertyOptional({ type: () => CaptureGameSummaryDto, nullable: true })
    game: CaptureGameSummaryDto | null;

    @ApiPropertyOptional({ type: Number, nullable: true })
    playtimeMinutesAtPost: number | null;

    @ApiProperty({ type: [CaptureResponseDto] })
    captures: CaptureResponseDto[];

    @ApiProperty()
    likesCount: number;

    @ApiProperty()
    commentsCount: number;

    @ApiProperty()
    isLiked: boolean;
}

export class FeedItemDto {
    @ApiProperty({ enum: ["post", "captures"] })
    type: "post" | "captures";

    @ApiProperty({
        description: "Stable key unique across both feed item types",
    })
    id: string;

    @ApiProperty({ type: String, format: "date-time" })
    createdAt: Date;

    @ApiPropertyOptional({ type: () => FeedPostDto, nullable: true })
    post: FeedPostDto | null;

    @ApiPropertyOptional({ type: () => CaptureFeedGroupDto, nullable: true })
    captureGroup: CaptureFeedGroupDto | null;
}

export class FeedResponseDto {
    @ApiProperty({ type: [FeedItemDto] })
    data: FeedItemDto[];

    @ApiPropertyOptional({
        type: String,
        nullable: true,
        description: "Opaque cursor to pass as `cursor` for the next page",
    })
    nextCursor: string | null;

    @ApiProperty()
    hasNextPage: boolean;
}
