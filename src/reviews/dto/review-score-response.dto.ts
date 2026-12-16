import { ApiProperty } from "@nestjs/swagger";

/**
 * Number of times a given review rating appears for a specific game
 */
export class ReviewScoreDistribution {
    @ApiProperty()
    1: number;
    @ApiProperty()
    2: number;
    @ApiProperty()
    3: number;
    @ApiProperty()
    4: number;
    @ApiProperty()
    5: number;
    /**
     * Total number of reviews
     */
    @ApiProperty()
    total: number;
}

export class ReviewScoreResponseDto {
    @ApiProperty()
    median: number;
    @ApiProperty({ type: () => ReviewScoreDistribution })
    distribution: ReviewScoreDistribution;
}
