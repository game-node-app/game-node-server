import { PaginationInfo } from "../../../utils/pagination/pagination-response.dto";
import { CollectionEntryListItemDto } from "./collection-entry-list-item.dto";

export class CollectionEntriesPaginatedResponseDto {
    data: CollectionEntryListItemDto[];
    pagination: PaginationInfo;
}
