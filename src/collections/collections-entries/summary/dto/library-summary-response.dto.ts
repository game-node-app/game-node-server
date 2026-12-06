import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class LibrarySummaryFacetCountDto {
    @ApiProperty({
        oneOf: [{ type: "string" }, { type: "number" }],
        description:
            "Status, category or year as text/number; platform and genre ids as numbers.",
    })
    value: string | number;
    @ApiProperty()
    count: number;
}

export class LibrarySummaryCollectionDto {
    @ApiProperty()
    collectionId: string;
    @ApiProperty()
    count: number;
    @ApiProperty({
        type: [Number],
        description: "Up to four game ids in the collection's custom order.",
    })
    gameIds: number[];
}

/** Only the facets the request asked for are present. */
export class LibrarySummaryResponseDto {
    @ApiProperty()
    total: number;
    @ApiPropertyOptional({ type: [LibrarySummaryFacetCountDto] })
    statuses?: LibrarySummaryFacetCountDto[];
    @ApiPropertyOptional({
        type: Number,
        description: "Entries marked as favorite.",
    })
    favorites?: number;
    @ApiPropertyOptional({ type: [LibrarySummaryFacetCountDto] })
    platforms?: LibrarySummaryFacetCountDto[];
    @ApiPropertyOptional({ type: [LibrarySummaryFacetCountDto] })
    genres?: LibrarySummaryFacetCountDto[];
    @ApiPropertyOptional({ type: [LibrarySummaryFacetCountDto] })
    categories?: LibrarySummaryFacetCountDto[];
    @ApiPropertyOptional({ type: [LibrarySummaryCollectionDto] })
    collections?: LibrarySummaryCollectionDto[];
    @ApiPropertyOptional({
        type: Number,
        description:
            "Matching entries outside every visible collection. For visitors, only public collections count.",
    })
    outsideAnyCollection?: number;
    @ApiPropertyOptional({
        type: [LibrarySummaryFacetCountDto],
        description: "Returned empty for visitors; only the owner sees it.",
    })
    visibility?: LibrarySummaryFacetCountDto[];
    @ApiPropertyOptional({ type: [LibrarySummaryFacetCountDto] })
    releaseYears?: LibrarySummaryFacetCountDto[];
    @ApiPropertyOptional({ type: [LibrarySummaryFacetCountDto] })
    finishYears?: LibrarySummaryFacetCountDto[];
    @ApiPropertyOptional({ type: Number })
    hasCustomCover?: number;
    @ApiPropertyOptional({ type: Number })
    hasReview?: number;
    @ApiPropertyOptional({ type: Number })
    unrated?: number;
    @ApiPropertyOptional({
        type: Number,
        description: "Matching games also present in the viewer's library.",
    })
    inCommon?: number;
    @ApiPropertyOptional({
        type: Number,
        description: "Sum of the owner's synced playtime for matching entries.",
    })
    totalPlaytime?: number;
}
