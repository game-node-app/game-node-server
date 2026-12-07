import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";
import { MAX_OFFSET, MAX_PAGE_LIMIT } from "../../utils/request-bounds";

/** Result of liking or unliking a capture. */
export class CaptureLikeResponseDto {
    @ApiProperty({ example: 12 })
    likesCount: number;

    @ApiProperty()
    isLikedByViewer: boolean;
}

/** Result of saving or unsaving a capture. */
export class CaptureSaveResponseDto {
    @ApiProperty()
    isSavedByViewer: boolean;
}

/** Result of flagging a capture as a spoiler. */
export class CaptureSpoilerFlagResponseDto {
    @ApiProperty({ example: 3 })
    communitySpoilerFlags: number;

    @ApiProperty()
    hasViewerFlaggedSpoiler: boolean;
}

/** Result of deleting a capture comment. */
export class CaptureCommentRemovedResponseDto {
    @ApiProperty({ example: 2 })
    commentsCount: number;
}

/** Acknowledgement for a capture report. */
export class CaptureReportReceiptResponseDto {
    @ApiProperty()
    reported: boolean;
}

/** Pagination for a capture's comment thread. */
export class FindCaptureCommentsQueryDto {
    @ApiPropertyOptional({ type: Number, default: 0, maximum: MAX_OFFSET })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(0)
    @Max(MAX_OFFSET)
    offset?: number = 0;

    @ApiPropertyOptional({
        type: Number,
        default: 24,
        minimum: 1,
        maximum: MAX_PAGE_LIMIT,
    })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(MAX_PAGE_LIMIT)
    limit?: number = 24;
}
