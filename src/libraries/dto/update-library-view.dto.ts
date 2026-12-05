import { ApiPropertyOptional } from "@nestjs/swagger";
import {
    IsBoolean,
    IsOptional,
    IsString,
    Length,
    MaxLength,
} from "class-validator";
import { ToBoolean } from "../../utils/toBoolean";

export class UpdateLibraryViewDto {
    @ApiPropertyOptional({ minLength: 1, maxLength: 80 })
    @IsOptional()
    @IsString()
    @Length(1, 80)
    name?: string;
    @ApiPropertyOptional({
        description:
            "The library page's URL query, stored verbatim and never interpreted.",
        maxLength: 2048,
    })
    @IsOptional()
    @IsString()
    @MaxLength(2048)
    query?: string;
    @ApiPropertyOptional()
    @IsOptional()
    @IsBoolean()
    @ToBoolean()
    showInSidebar?: boolean;
    @ApiPropertyOptional({
        description:
            "When true, clears the flag on the previously default view in the same transaction.",
    })
    @IsOptional()
    @IsBoolean()
    @ToBoolean()
    isDefault?: boolean;
}
