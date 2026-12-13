import { ApiProperty } from "@nestjs/swagger";
import { ReportQueueEntryDto } from "./report-response.dto";
import { PaginationInfo } from "../../utils/pagination/pagination-response.dto";

export class PaginatedReportResponseDto {
    @ApiProperty({ type: () => [ReportQueueEntryDto] })
    data: ReportQueueEntryDto[];
    pagination: PaginationInfo;
}
