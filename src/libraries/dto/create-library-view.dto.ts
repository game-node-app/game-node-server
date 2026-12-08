import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
    IsBoolean,
    IsString,
    Length,
    MaxLength,
    ValidateIf,
} from "class-validator";
import { PreserveRawValue } from "../../search/dto/search-validation";

export class CreateLibraryViewDto {
    @ApiProperty({ minLength: 1, maxLength: 80 })
    @IsString()
    @Length(1, 80)
    name: string;
    @ApiProperty({
        description:
            "The library page's URL query, stored verbatim and never interpreted.",
        maxLength: 2048,
    })
    @IsString()
    @MaxLength(2048)
    query: string;
    @ApiPropertyOptional({ default: false })
    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    @PreserveRawValue()
    showInSidebar?: boolean = false;
    @ApiPropertyOptional({ default: false })
    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    @PreserveRawValue()
    isDefault?: boolean = false;
}
