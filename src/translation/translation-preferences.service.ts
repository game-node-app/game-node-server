import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import {
    TRANSLATION_PREFERENCES_DEFAULTS,
    TranslationPreferencesResponseDto,
    UpdateTranslationPreferencesDto,
} from "./dto/translation-preferences.dto";
import { ContentTranslationPreference } from "./entity/content-translation-preference.entity";
import { normalizeKeepOriginalLanguages } from "./translation.text";

@Injectable()
export class TranslationPreferencesService {
    constructor(
        @InjectRepository(ContentTranslationPreference)
        private readonly repository: Repository<ContentTranslationPreference>,
    ) {}

    async findOrDefaults(
        userId: string,
    ): Promise<TranslationPreferencesResponseDto> {
        const row = await this.repository.findOneBy({ userId });
        if (!row) {
            return {
                autoTranslate: TRANSLATION_PREFERENCES_DEFAULTS.autoTranslate,
                keepOriginal: [
                    ...TRANSLATION_PREFERENCES_DEFAULTS.keepOriginal,
                ],
            };
        }
        return {
            autoTranslate: row.autoTranslate,
            keepOriginal: [...row.keepOriginal],
        };
    }

    async update(
        userId: string,
        dto: UpdateTranslationPreferencesDto,
    ): Promise<TranslationPreferencesResponseDto> {
        const keepOriginal = normalizeKeepOriginalLanguages(dto.keepOriginal);
        await this.repository.upsert(
            { userId, autoTranslate: dto.autoTranslate, keepOriginal },
            ["userId"],
        );
        return { autoTranslate: dto.autoTranslate, keepOriginal };
    }
}
