import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { PaginationInfo } from "../../utils/pagination/pagination-response.dto";
import { ImporterResponseItemDto } from "./importer-response-item.dto";

export class ImporterSummaryDto {
    @ApiProperty()
    totalFound: number;

    @ApiProperty()
    inLibraryCount: number;

    @ApiProperty()
    availableCount: number;

    @ApiProperty()
    hasPlaytime: boolean;
}

export class ImporterPaginatedResponseDto {
    data: ImporterResponseItemDto[];
    pagination: PaginationInfo;

    @ApiPropertyOptional({ type: () => ImporterSummaryDto })
    summary?: ImporterSummaryDto;
}
