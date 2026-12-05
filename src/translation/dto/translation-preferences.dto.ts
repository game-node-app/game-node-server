import { ApiProperty } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
    ArrayMaxSize,
    IsArray,
    IsBoolean,
    IsString,
    Matches,
} from "class-validator";

// `$` alone would accept a trailing newline; the lookahead anchors the real end.
const END = "(?![\\s\\S])";
/** Primary subtag plus optional alphanumeric subtags: "pt", "pt-BR", "zh-Hans". */
const LANGUAGE_TAG = new RegExp(
    `^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8})*${END}`,
);

export const TRANSLATION_PREFERENCES_DEFAULTS = {
    autoTranslate: true,
    keepOriginal: [] as readonly string[],
};

export class TranslationPreferencesResponseDto {
    @ApiProperty({ type: Boolean })
    autoTranslate: boolean;

    @ApiProperty({
        type: [String],
        description:
            "Primary BCP-47 language subtags kept in their original language (e.g. 'pt', 'es').",
    })
    keepOriginal: string[];
}

export class UpdateTranslationPreferencesDto {
    // `@Type(() => Object)` keeps the raw value so the global implicit
    // conversion cannot turn "true", "false" or 1 into a boolean before validation.
    @ApiProperty({ type: Boolean })
    @Type(() => Object)
    @IsBoolean()
    autoTranslate: boolean;

    // `@Type(() => Object)` keeps the raw value so the global implicit
    // conversion cannot reshape it into an array or string before validation.
    // The CLI plugin serializes a RegExp variable as its name, so Swagger gets the literal pattern.
    @ApiProperty({
        type: [String],
        maxItems: 50,
        pattern: LANGUAGE_TAG.source,
        description:
            "Up to 50 BCP-47 language tags kept in their original language (e.g. 'pt', 'pt-BR').",
    })
    @Type(() => Object)
    @IsArray()
    @ArrayMaxSize(50)
    @IsString({ each: true })
    @Matches(LANGUAGE_TAG, { each: true })
    keepOriginal: string[];
}
