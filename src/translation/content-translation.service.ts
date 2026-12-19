import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import { MAX_USER_HTML_LENGTH } from "../utils/request-bounds";
import type { ContentTranslationJobData } from "./content-translation-queue.service";
import { ContentTranslation } from "./entity/content-translation.entity";
import { TRANSLATION_SOURCES } from "./translation.registry";
import {
    hasVisibleText,
    normalizeLanguage,
    sha256Hex,
    stripCodeFence,
    tagSignature,
    targetLocalesFor,
} from "./translation.text";
import { DETECT_MODEL, runWorkersAi, TRANSLATE_MODEL } from "./workers-ai";
import type {
    SupportedLocale,
    TranslationSource,
} from "./translation.registry";
import type { WorkersAiCredentials } from "./workers-ai";

const MAX_TRANSLATION_TOKENS = 8192;

const DETECT_SYSTEM_PROMPT =
    "Reply with only the BCP-47 language code of the user's text.";

const LANGUAGE_NAMES: Record<SupportedLocale, string> = {
    en: "English",
    "pt-BR": "Brazilian Portuguese",
};

function translateSystemPrompt(targetLocale: SupportedLocale): string {
    return `You translate user-written content for a gaming social network into ${LANGUAGE_NAMES[targetLocale]}. Keep the author's tone, slang, profanity and humor; use natural equivalents a gamer would say, not literal word-for-word translations. Keep game titles, character names and proper nouns as they are. If the input contains HTML, keep every tag exactly as it is, including attributes, and translate only the text. Reply with the translation only.`;
}

/** The provider answered, but its output cannot be stored for this source text. */
class TranslationContentError extends Error {}

@Injectable()
export class ContentTranslationService {
    private readonly logger = new Logger(ContentTranslationService.name);

    constructor(
        private readonly dataSource: DataSource,
        private readonly configService: ConfigService,
    ) {}

    async process(
        data: ContentTranslationJobData,
        options: { finalAttempt?: boolean } = {},
    ): Promise<void> {
        const { finalAttempt = true } = options;
        const source = TRANSLATION_SOURCES[data.sourceType];
        const text = await this.loadText(source, data.sourceId);

        const translations = this.dataSource.getRepository(ContentTranslation);
        // A soft-deleted source loads as undefined; a hard-deleted one already cascaded.
        if (!text || !hasVisibleText(text)) {
            await translations.delete({
                [source.fkColumn]: data.sourceId,
            } as any);
            return;
        }

        const checksum = sha256Hex(text);
        const existing = await translations.find({
            where: { [source.fkColumn]: data.sourceId } as any,
        });
        if (
            existing.length > 0 &&
            existing.every((row) => row.sourceChecksum === checksum)
        ) {
            return;
        }

        const credentials = this.credentials();
        if (!credentials) {
            this.logger.warn(
                `Skipping translation of ${data.sourceType} ${data.sourceId}: CLOUDFLARE_ACCOUNT_ID/CLOUDFLARE_AI_TOKEN are not set`,
            );
            return;
        }

        // Writes cap user text at this length; anything longer never came through a write path.
        if (text.length > MAX_USER_HTML_LENGTH) {
            this.logger.warn(
                `Skipping translation of ${data.sourceType} ${data.sourceId}: text is longer than ${MAX_USER_HTML_LENGTH} characters`,
            );
            return;
        }

        const detection = await runWorkersAi(credentials, DETECT_MODEL, {
            messages: [
                { role: "system", content: DETECT_SYSTEM_PROMPT },
                { role: "user", content: text },
            ],
            temperature: 0,
            max_tokens: 8,
        });
        const detected = detection.choices[0]?.message?.content?.trim();
        if (!detected) {
            throw new Error(
                `Empty language detection for ${data.sourceType} ${data.sourceId}`,
            );
        }
        const sourceLanguage = detected.slice(0, 16);
        const targets = targetLocalesFor(normalizeLanguage(sourceLanguage));

        // All provider calls finish before the transaction opens: a retry never holds a write lock.
        const translated = new Map<SupportedLocale, string>();
        try {
            for (const targetLocale of targets) {
                translated.set(
                    targetLocale,
                    await this.translate(credentials, text, targetLocale, data),
                );
            }
        } catch (error) {
            if (error instanceof TranslationContentError && finalAttempt) {
                await this.recordFailure(
                    data,
                    source,
                    targets,
                    sourceLanguage,
                    checksum,
                    error,
                );
            }
            throw error;
        }

        await this.dataSource.transaction(async (manager) => {
            const repository = manager.getRepository(ContentTranslation);
            await repository.upsert(
                targets.map((targetLocale) => ({
                    sourceType: data.sourceType,
                    [source.fkColumn]: data.sourceId,
                    targetLocale,
                    sourceLanguage,
                    sourceChecksum: checksum,
                    content: translated.get(targetLocale)!,
                    model: TRANSLATE_MODEL,
                    failedAt: null,
                    failureReason: null,
                })) as any,
                { conflictPaths: [source.fkColumn, "targetLocale"] },
            );
            await repository
                .createQueryBuilder()
                .delete()
                .where(`${source.fkColumn} = :sourceId`, {
                    sourceId: data.sourceId,
                })
                .andWhere("targetLocale NOT IN (:...targets)", { targets })
                .execute();
        });
    }

    private async loadText(
        source: TranslationSource,
        sourceId: string,
    ): Promise<string | null | undefined> {
        const row = await this.dataSource
            .createQueryBuilder()
            .select(`src.${source.textColumn}`, "text")
            .from(source.entity, "src")
            .where(`src.${source.idColumn} = :sourceId`, { sourceId })
            .getRawOne<{ text: string | null }>();
        return row?.text;
    }

    private credentials(): WorkersAiCredentials | null {
        const accountId = this.configService.get<string>(
            "CLOUDFLARE_ACCOUNT_ID",
        );
        const token = this.configService.get<string>("CLOUDFLARE_AI_TOKEN");
        return accountId && token ? { accountId, token } : null;
    }

    private async translate(
        credentials: WorkersAiCredentials,
        text: string,
        targetLocale: SupportedLocale,
        data: ContentTranslationJobData,
    ): Promise<string> {
        const result = await runWorkersAi(credentials, TRANSLATE_MODEL, {
            messages: [
                {
                    role: "system",
                    content: translateSystemPrompt(targetLocale),
                },
                { role: "user", content: text },
            ],
            temperature: 0.2,
            max_tokens: Math.min(
                MAX_TRANSLATION_TOKENS,
                Math.ceil(text.length / 2) + 256,
            ),
            chat_template_kwargs: { enable_thinking: false },
        });

        const choice = result.choices[0];
        const content = stripCodeFence(choice?.message?.content ?? "").trim();
        if (choice?.finish_reason === "length" || content.length === 0) {
            throw new TranslationContentError(
                `Translation of ${data.sourceType} ${data.sourceId} into ${targetLocale} was truncated or empty`,
            );
        }

        const expected = tagSignature(text);
        const actual = tagSignature(content);
        if (
            expected.length !== actual.length ||
            expected.some((tag, index) => tag !== actual[index])
        ) {
            throw new TranslationContentError(
                `Translation of ${data.sourceType} ${data.sourceId} into ${targetLocale} changed the HTML tags`,
            );
        }
        return content;
    }

    private async recordFailure(
        data: ContentTranslationJobData,
        source: TranslationSource,
        targets: SupportedLocale[],
        sourceLanguage: string,
        checksum: string,
        error: TranslationContentError,
    ): Promise<void> {
        const reason = error.message.slice(0, 255);
        try {
            await this.dataSource.transaction(async (manager) => {
                const repository = manager.getRepository(ContentTranslation);
                await repository.upsert(
                    targets.map((targetLocale) => ({
                        sourceType: data.sourceType,
                        [source.fkColumn]: data.sourceId,
                        targetLocale,
                        sourceLanguage,
                        sourceChecksum: checksum,
                        content: "",
                        model: TRANSLATE_MODEL,
                        failedAt: new Date(),
                        failureReason: reason,
                    })) as any,
                    { conflictPaths: [source.fkColumn, "targetLocale"] },
                );
                await repository
                    .createQueryBuilder()
                    .delete()
                    .where(`${source.fkColumn} = :sourceId`, {
                        sourceId: data.sourceId,
                    })
                    .andWhere("targetLocale NOT IN (:...targets)", { targets })
                    .execute();
            });
            this.logger.warn(
                `Marked translation of ${data.sourceType} ${data.sourceId} as failed until its text changes: ${reason}`,
            );
        } catch (recordError) {
            this.logger.error(
                recordError,
                `Unable to record translation failure for ${data.sourceType} ${data.sourceId}`,
            );
        }
    }
}
