import { ApiProperty } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from "class-validator";
import { MAX_LIBRARY_VIEWS } from "../library-views.constants";

export class UpdateLibraryViewOrderDto {
    @ApiProperty({
        description: "Every saved view id of the caller, in the wanted order.",
        maxItems: MAX_LIBRARY_VIEWS,
    })
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(MAX_LIBRARY_VIEWS)
    @IsUUID("all", { each: true })
    viewIds: string[];
}
