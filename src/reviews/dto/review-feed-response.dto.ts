import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { CollectionEntryStatus } from "../../collections/collections-entries/collections-entries.constants";
import { Profile } from "../../profile/entities/profile.entity";
import {
    CaptureResponseDto,
    ReviewCaptureStatusDto,
} from "../../captures/dto/capture.dto";
import { ReviewScoreResponseDto } from "./review-score-response.dto";

export class ReviewFeedStatisticsDto {
    @ApiProperty()
    viewsCount: number;
    @ApiProperty()
    likesCount: number;
    @ApiProperty()
    commentsCount: number;
    @ApiProperty()
    isLiked: boolean;
    @ApiProperty()
    isViewed: boolean;
}

export class ReviewFeedFocusGameDto {
    @ApiProperty()
    id: number;
    @ApiProperty({
        nullable: true,
        type: String,
        description: "Full HD backdrop artwork chosen for the focus panel",
    })
    artUrl: string | null;
    @ApiProperty({ nullable: true, type: Number })
    year: number | null;
    @ApiProperty({ nullable: true, type: String })
    developer: string | null;
    @ApiProperty({ nullable: true, type: String })
    genre: string | null;
    @ApiProperty({ type: [Number] })
    platformIds: number[];
}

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

export class ReviewFeedFocusOtherReviewDto {
    @ApiProperty()
    id: string;
    @ApiProperty()
    rating: number;
    @ApiProperty()
    createdAt: Date;
    @ApiProperty()
    hasContent: boolean;
    @ApiProperty({ type: () => ReviewFeedGameDto })
    game: ReviewFeedGameDto;
}

export class ReviewFeedViewerEntryDto {
    @ApiProperty({ enum: CollectionEntryStatus })
    status: CollectionEntryStatus;
    @ApiProperty({ type: String })
    visibility: string;
    @ApiProperty({ nullable: true, type: Date })
    plannedAt: Date | null;
    @ApiProperty({ nullable: true, type: Date })
    finishedAt: Date | null;
    @ApiProperty({ type: [String] })
    collectionIds: string[];
    @ApiProperty({ type: [Number] })
    platformIds: number[];
}

export class ReviewFeedFocusDto {
    @ApiProperty({ type: () => ReviewFeedFocusGameDto })
    game: ReviewFeedFocusGameDto;
    @ApiProperty({ nullable: true, type: Number })
    scoreMedian: number | null;
    @ApiProperty()
    scoreCount: number;
    @ApiProperty({
        nullable: true,
        type: Number,
        description: "IGDB main time to beat in seconds, if cached",
    })
    timeToBeatSeconds: number | null;
    @ApiProperty({ type: () => [ReviewFeedFocusOtherReviewDto] })
    otherReviews: ReviewFeedFocusOtherReviewDto[];
    @ApiProperty({
        nullable: true,
        type: () => ReviewFeedViewerEntryDto,
        description:
            "Viewer's shelf entry for this game, if signed in and saved",
    })
    viewerEntry: ReviewFeedViewerEntryDto | null;
    @ApiProperty()
    viewerHasReview: boolean;
}

export class ReviewFeedViewerDto {
    @ApiProperty({ type: [Number] })
    preferredPlatformIds: number[];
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
    @ApiProperty({ type: () => ReviewFeedStatisticsDto })
    statistics: ReviewFeedStatisticsDto;
    @ApiProperty({ type: () => ReviewFeedFocusDto })
    focus: ReviewFeedFocusDto;
    @ApiPropertyOptional({
        type: () => [CaptureResponseDto],
        description:
            "Public ready captures referenced in the review content, in content order",
    })
    captures?: CaptureResponseDto[];
    @ApiPropertyOptional({
        type: () => [ReviewCaptureStatusDto],
        description:
            "Public captures referenced in the review content whose processing is not ready yet",
    })
    captureStatuses?: ReviewCaptureStatusDto[];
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
    @ApiProperty({
        nullable: true,
        type: () => ReviewFeedSummaryDto,
        description: "Rating ruler summary on the first page",
    })
    summary: ReviewFeedSummaryDto | null;
    @ApiProperty({
        nullable: true,
        type: () => ReviewFeedViewerDto,
        description: "Viewer-specific data shared by the page's focus panels",
    })
    viewer: ReviewFeedViewerDto | null;
}

export class GameReviewsFeedResponseDto {
    @ApiProperty({ type: () => [ReviewFeedItemDto] })
    data: ReviewFeedItemDto[];
    @ApiProperty({
        nullable: true,
        type: String,
        description:
            "Opaque keyset cursor to pass as `cursor` for the next page; null for trending pages",
    })
    nextCursor: string | null;
    @ApiProperty({
        description: "Whether another page exists after this one",
    })
    hasNextPage: boolean;
    @ApiProperty({
        nullable: true,
        type: () => ReviewScoreResponseDto,
        description: "Game score summary on the first page",
    })
    score: ReviewScoreResponseDto | null;
    @ApiProperty({
        nullable: true,
        type: () => ReviewFeedItemDto,
        description:
            "Viewer's own review for the game on the first page, when signed in",
    })
    ownReview: ReviewFeedItemDto | null;
}

export class ProfileReviewsSummaryDto {
    @ApiProperty({
        description: "Total number of reviews written by the profile",
    })
    total: number;
    @ApiProperty({
        nullable: true,
        type: Number,
        description:
            "Median rating across positive reviews, or null when there are none",
    })
    median: number | null;
    @ApiProperty({ type: () => [ReviewFeedSummaryBucketDto] })
    buckets: ReviewFeedSummaryBucketDto[];
}

export class ProfileReviewsFeedResponseDto {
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
    @ApiProperty({
        nullable: true,
        type: () => ProfileReviewsSummaryDto,
        description: "Profile rating summary on the first page",
    })
    summary: ProfileReviewsSummaryDto | null;
    @ApiProperty({
        nullable: true,
        type: () => ReviewFeedViewerDto,
        description: "Viewer-specific data for shelf actions on the first page",
    })
    viewer: ReviewFeedViewerDto | null;
}
