import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsEnum,
    IsIn,
    IsString,
    MaxLength,
} from "class-validator";
import { ApiProperty } from "@nestjs/swagger";
import {
    ContentTranslationSourceType,
    SUPPORTED_LOCALES,
} from "../translation.registry";
import type { SupportedLocale } from "../translation.registry";

export class FindTranslationsRequestDto {
    @ApiProperty({ enum: ContentTranslationSourceType })
    @IsEnum(ContentTranslationSourceType)
    sourceType: ContentTranslationSourceType;

    @ApiProperty({
        type: [String],
        minItems: 1,
        maxItems: 50,
        description: "1-50 source ids matching sourceType.",
    })
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(50)
    @IsString({ each: true })
    @MaxLength(36, { each: true })
    sourceIds: string[];

    @ApiProperty({ enum: [...SUPPORTED_LOCALES] })
    @IsIn(SUPPORTED_LOCALES)
    targetLocale: SupportedLocale;
}

export class TranslationResponseDto {
    @ApiProperty()
    sourceId: string;

    @ApiProperty({ description: "Detected BCP-47 code of the source text." })
    sourceLanguage: string;

    @ApiProperty({ enum: [...SUPPORTED_LOCALES] })
    targetLocale: SupportedLocale;

    @ApiProperty()
    content: string;
}
