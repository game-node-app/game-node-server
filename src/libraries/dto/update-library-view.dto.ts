import { ApiPropertyOptional } from "@nestjs/swagger";
import {
    IsBoolean,
    IsString,
    Length,
    MaxLength,
    ValidateIf,
} from "class-validator";
import { PreserveRawValue } from "../../search/dto/search-validation";

export class UpdateLibraryViewDto {
    @ApiPropertyOptional({ minLength: 1, maxLength: 80 })
    @ValidateIf((_, value) => value !== undefined)
    @IsString()
    @Length(1, 80)
    name?: string;
    @ApiPropertyOptional({
        description:
            "The library page's URL query, stored verbatim and never interpreted.",
        maxLength: 2048,
    })
    @ValidateIf((_, value) => value !== undefined)
    @IsString()
    @MaxLength(2048)
    query?: string;
    @ApiPropertyOptional()
    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    @PreserveRawValue()
    showInSidebar?: boolean;
    @ApiPropertyOptional({
        description:
            "When true, clears the flag on the previously default view in the same transaction.",
    })
    @ValidateIf((_, value) => value !== undefined)
    @IsBoolean()
    @PreserveRawValue()
    isDefault?: boolean;
}
