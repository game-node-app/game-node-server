import {
    ApiHideProperty,
    ApiProperty,
    ApiPropertyOptional,
} from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
    IsArray,
    IsBoolean,
    IsEnum,
    IsIn,
    IsInt,
    IsOptional,
    Max,
    Min,
    Validate,
    ValidatorConstraint,
} from "class-validator";
import { EImporterSource } from "../importer.constants";
import { MaxListSize } from "../../utils/request-bounds";
import type {
    ValidationArguments,
    ValidatorConstraintInterface,
} from "class-validator";

@ValidatorConstraint({ name: "statusSelection" })
class StatusSelection implements ValidatorConstraintInterface {
    validate(_: unknown, args: ValidationArguments) {
        const dto = args.object as ImporterBatchStatusRequestDto;
        return dto.applyToAll === true
            ? dto.externalGameIds === undefined
            : Array.isArray(dto.externalGameIds) &&
                  dto.externalGameIds.length > 0 &&
                  dto.excludeExternalGameIds === undefined;
    }
    defaultMessage() {
        return "Provide externalGameIds or applyToAll=true, but not both";
    }
}

export class ImporterBatchStatusRequestDto {
    @ApiProperty({ enum: EImporterSource })
    @IsEnum(EImporterSource)
    source: EImporterSource;

    @ApiHideProperty()
    @Validate(StatusSelection)
    readonly selection?: undefined;

    @ApiPropertyOptional({ type: [Number] })
    @IsOptional()
    @IsArray()
    @IsInt({ each: true })
    @Min(1, { each: true })
    @Max(Number.MAX_SAFE_INTEGER, { each: true })
    @MaxListSize()
    externalGameIds?: number[];

    @ApiPropertyOptional({ type: Boolean, default: false })
    @IsOptional()
    @IsBoolean()
    @Transform(({ obj, key }) => obj[key])
    applyToAll?: boolean;

    @ApiPropertyOptional({ type: [Number] })
    @IsOptional()
    @IsArray()
    @IsInt({ each: true })
    @Min(1, { each: true })
    @Max(Number.MAX_SAFE_INTEGER, { each: true })
    @MaxListSize()
    excludeExternalGameIds?: number[];

    @ApiProperty({ enum: ["processed", "ignored"] })
    @IsIn(["processed", "ignored"])
    status: "processed" | "ignored";
}
