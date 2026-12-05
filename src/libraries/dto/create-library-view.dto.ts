import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
    IsBoolean,
    IsOptional,
    IsString,
    Length,
    MaxLength,
} from "class-validator";
import { ToBoolean } from "../../utils/toBoolean";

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
    @IsOptional()
    @IsBoolean()
    @ToBoolean()
    showInSidebar?: boolean = false;
    @ApiPropertyOptional({ default: false })
    @IsOptional()
    @IsBoolean()
    @ToBoolean()
    isDefault?: boolean = false;
}
