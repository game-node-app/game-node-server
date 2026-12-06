import { ApiPropertyOptional, OmitType } from "@nestjs/swagger";
import { Expose, Transform } from "class-transformer";
import { IsArray, IsEnum, IsOptional } from "class-validator";
import qs from "qs";
import { FindCollectionEntriesDto } from "../../dto/find-collection-entries.dto";
import {
    LIBRARY_SUMMARY_FACETS,
    LibrarySummaryFacet,
} from "../library-summary.constants";
import {
    MaxListSize,
    MAX_REQUEST_LIST_SIZE,
} from "../../../../utils/request-bounds";

/** GET lists accept repeated/bracketed keys and the comma-separated form from the design. */
function toFacetList(value: unknown): LibrarySummaryFacet[] | undefined {
    if (value === undefined) return undefined;
    if (typeof value === "string" && value.trim() === "") return undefined;
    return (Array.isArray(value) ? value : [value])
        .flatMap((entry) => String(entry).split(","))
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "") as LibrarySummaryFacet[];
}

/** The listing filters, without pagination or sort, plus the requested facets. */
export class FindLibrarySummaryDto extends OmitType(FindCollectionEntriesDto, [
    "orderBy",
    "limit",
    "offset",
] as const) {
    @ApiPropertyOptional({
        description:
            "Facets to count. Grouped facets return `{ value, count }` rows; collections return `{ collectionId, count, gameIds }`.",
        enum: LibrarySummaryFacet,
        isArray: true,
        maxItems: LIBRARY_SUMMARY_FACETS.length,
    })
    @IsOptional()
    // Forces the Transform below to run for `facets[]=…` query keys
    @Expose()
    @Transform(({ obj, key }) => {
        // The default array limit would turn lists over 20 values into objects.
        const parsed = qs.parse(qs.stringify(obj), {
            arrayLimit: MAX_REQUEST_LIST_SIZE,
        });
        return toFacetList(parsed[key]);
    })
    @IsArray()
    @IsEnum(LibrarySummaryFacet, { each: true })
    @MaxListSize(LIBRARY_SUMMARY_FACETS.length)
    facets?: LibrarySummaryFacet[];
}
