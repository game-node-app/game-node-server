import { BaseFindDto } from "../../utils/base-find.dto";
import { ApiPropertyOptional, PickType } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsBoolean, IsEnum, IsOptional } from "class-validator";
import { EImporterOrderBy } from "../importer.constants";

export class ImporterUnprocessedRequestDto extends PickType(BaseFindDto<any>, [
    "limit",
    "offset",
    "search",
]) {
    @ApiPropertyOptional({ type: Boolean, default: false })
    @IsOptional()
    @IsBoolean()
    @Transform(({ obj, key }) => {
        const value = obj[key];
        return value === "true" ? true : value === "false" ? false : value;
    })
    excludeInLibrary?: boolean;

    @ApiPropertyOptional({ enum: EImporterOrderBy })
    @IsOptional()
    @IsEnum(EImporterOrderBy)
    orderBy?: EImporterOrderBy;
}
