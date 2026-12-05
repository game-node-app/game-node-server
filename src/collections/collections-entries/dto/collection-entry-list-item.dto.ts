import { ApiProperty } from "@nestjs/swagger";
import { CollectionEntry } from "../entities/collection-entry.entity";

export class CollectionEntryListItemDto extends CollectionEntry {
    @ApiProperty({ type: Number, nullable: true })
    rating: number | null;
    @ApiProperty({ type: Number })
    playtimeSeconds: number;
}
