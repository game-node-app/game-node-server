import { ApiPropertyOptional } from "@nestjs/swagger";

export class FindCollectionEntriesOrderBy {
    @ApiPropertyOptional({
        type: "string",
    })
    addedDate?: "ASC" | "DESC";
    @ApiPropertyOptional({
        type: "string",
    })
    lastActivity?: "ASC" | "DESC";
    @ApiPropertyOptional({
        type: "string",
    })
    releaseDate?: "ASC" | "DESC";
    @ApiPropertyOptional({
        type: "string",
    })
    title?: "ASC" | "DESC";
    @ApiPropertyOptional({
        type: "string",
    })
    rating?: "ASC" | "DESC";
    @ApiPropertyOptional({
        type: "string",
    })
    playtime?: "ASC" | "DESC";
    @ApiPropertyOptional({
        type: "string",
    })
    userCustom?: "ASC" | "DESC";
}
