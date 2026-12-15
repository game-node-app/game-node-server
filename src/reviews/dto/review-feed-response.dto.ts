import { ApiProperty } from "@nestjs/swagger";
import { CollectionEntryStatus } from "../../collections/collections-entries/collections-entries.constants";
import { Profile } from "../../profile/entities/profile.entity";

export class ReviewFeedGameCoverDto {
    @ApiProperty()
    id: number;
    @ApiProperty({ nullable: true, type: String })
    imageId: string | null;
    @ApiProperty({ nullable: true, type: String })
    url: string | null;
    @ApiProperty({ nullable: true, type: Number })
    width: number | null;
    @ApiProperty({ nullable: true, type: Number })
    height: number | null;
    @ApiProperty({ nullable: true, type: Boolean })
    alphaChannel: boolean | null;
    @ApiProperty({ nullable: true, type: Boolean })
    animated: boolean | null;
}

export class ReviewFeedGameDto {
    @ApiProperty()
    id: number;
    @ApiProperty()
    name: string;
    @ApiProperty()
    slug: string;
    @ApiProperty({ type: () => ReviewFeedGameCoverDto, nullable: true })
    cover: ReviewFeedGameCoverDto | null;
}

export class ReviewFeedAuthorContextDto {
    @ApiProperty({ enum: CollectionEntryStatus })
    status: CollectionEntryStatus;
    @ApiProperty({
        nullable: true,
        type: String,
        description:
            "Platform abbreviation (or name) the author played on, when available.",
    })
    platform: string | null;
    @ApiProperty({
        nullable: true,
        type: Number,
        description: "Total playtime in seconds across the author's sources.",
    })
    playtimeSeconds: number | null;
}

export class ReviewFeedItemDto {
    @ApiProperty()
    id: string;
    @ApiProperty({ nullable: true, type: String })
    content: string | null;
    @ApiProperty()
    rating: number;
    @ApiProperty()
    gameId: number;
    @ApiProperty()
    profileUserId: string;
    @ApiProperty({ type: () => Profile })
    profile: Profile;
    @ApiProperty({ type: () => ReviewFeedGameDto })
    game: ReviewFeedGameDto;
    @ApiProperty({
        type: () => ReviewFeedAuthorContextDto,
        nullable: true,
        description:
            "Author's library context, omitted when the viewer cannot see the entry.",
    })
    authorContext: ReviewFeedAuthorContextDto | null;
    @ApiProperty()
    createdAt: Date;
    @ApiProperty()
    updatedAt: Date;
    @ApiProperty({ nullable: true, type: Number })
    statisticsTargetId: number | null;
}

export class ReviewFeedPaginatedResponseDto {
    @ApiProperty({ type: () => [ReviewFeedItemDto] })
    data: ReviewFeedItemDto[];
    @ApiProperty({
        nullable: true,
        type: String,
        description:
            "Opaque keyset cursor to pass as `cursor` for the next page",
    })
    nextCursor: string | null;
    @ApiProperty({
        description: "Whether another page exists after this one",
    })
    hasNextPage: boolean;
}

export class ReviewFeedSummaryCoverDto {
    @ApiProperty()
    reviewId: string;
    @ApiProperty()
    profileUserId: string;
    @ApiProperty()
    username: string;
    @ApiProperty({ type: () => ReviewFeedGameDto })
    game: ReviewFeedGameDto;
}

export class ReviewFeedSummaryBucketDto {
    @ApiProperty({
        description: "Rounded rating bucket from 0.5 to 5.0 in 0.5 steps",
    })
    rating: number;
    @ApiProperty({
        description: "Total reviews in the bucket (not limited to covers)",
    })
    count: number;
    @ApiProperty({
        type: () => [ReviewFeedSummaryCoverDto],
        description: "Up to 9 newest reviews in the bucket",
    })
    covers: ReviewFeedSummaryCoverDto[];
}

export class ReviewFeedSummaryDto {
    @ApiProperty({
        enum: [7, 30],
        description:
            "Active rating ruler window: 7 days, or 30 days when the 7-day window has fewer than 5 reviews",
    })
    rangeDays: 7 | 30;
    @ApiProperty({
        description:
            "Total reviews in the active window, excluding rating 0 reviews",
    })
    total: number;
    @ApiProperty({ type: () => [ReviewFeedSummaryBucketDto] })
    buckets: ReviewFeedSummaryBucketDto[];
}
