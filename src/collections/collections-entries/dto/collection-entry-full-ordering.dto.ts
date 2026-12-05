import { ApiProperty } from "@nestjs/swagger";
import { ArrayMaxSize, IsArray, IsString } from "class-validator";

const MAX_COLLECTION_ORDER_SIZE = 5000;

export class CollectionEntryFullOrderingDto {
    @ApiProperty({
        type: [String],
        maxItems: MAX_COLLECTION_ORDER_SIZE,
        description:
            "Every entry id of the collection, in the wanted custom order.",
    })
    @IsArray()
    @ArrayMaxSize(MAX_COLLECTION_ORDER_SIZE)
    @IsString({ each: true })
    entryIds: string[];
}
