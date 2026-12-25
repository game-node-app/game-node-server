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

    @ApiProperty({
        type: () => [CaptureAuthorSummaryDto],
        description: "Up to two people the viewer follows who liked it",
    })
    likedByFollowing: CaptureAuthorSummaryDto[];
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

export class FeedHighlightGameDto {
    @ApiProperty({ type: () => CaptureGameSummaryDto })
    game: CaptureGameSummaryDto;

    @ApiProperty({ description: "Recent feed items about the game" })
    itemsCount: number;
}

export class FeedHighlightAuthorDto {
    @ApiProperty({ type: () => CaptureAuthorSummaryDto })
    author: CaptureAuthorSummaryDto;

    @ApiPropertyOptional({ type: String, nullable: true })
    gameName: string | null;
}

export class FeedHighlightsResponseDto {
    @ApiProperty({ type: [FeedHighlightGameDto] })
    games: FeedHighlightGameDto[];

    @ApiProperty({ type: [FeedHighlightAuthorDto] })
    authors: FeedHighlightAuthorDto[];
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
