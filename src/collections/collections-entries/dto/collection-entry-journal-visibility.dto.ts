import { ApiProperty } from "@nestjs/swagger";
import { IsBoolean } from "class-validator";

export class CollectionEntryJournalVisibilityDto {
    @ApiProperty({ type: Boolean })
    @IsBoolean()
    isJournalPrivate: boolean;
}
