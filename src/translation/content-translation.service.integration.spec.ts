import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { createAwardsTestDatabase } from "../../test/awards/awards-test-database";
import { ContentTranslationService } from "./content-translation.service";
import { TranslationReadService } from "./translation-read.service";
import { ContentTranslationSourceType } from "./translation.registry";
import { sha256Hex } from "./translation.text";
import { DETECT_MODEL, runWorkersAi, TRANSLATE_MODEL } from "./workers-ai";
import type { WorkersAiResult } from "./workers-ai";

// Model ids come from an unmocked module; the rest of workers-ai is mocked.
jest.mock("./workers-ai", () => ({
    ...require("./workers-ai.models"),
    runWorkersAi: jest.fn(),
}));

const mockedRunWorkersAi = runWorkersAi as jest.MockedFunction<
    typeof runWorkersAi
>;

type AiBody = {
    messages: { role: string; content: string }[];
    temperature: number;
    max_tokens: number;
    chat_template_kwargs?: { enable_thinking: boolean };
};

function aiResult(
    content: string,
    finishReason: string | null = "stop",
): WorkersAiResult {
    return { choices: [{ message: { content }, finish_reason: finishReason }] };
}

describe("ContentTranslationService (integration)", () => {
    let cleanup: () => Promise<void>;
    let dataSource: DataSource;
    let service: ContentTranslationService;
    let config: Record<string, string | undefined>;
    let detectedLanguage: string;
    let translations: Record<string, string>;

    const createProfile = async (
        bio: string | null = null,
    ): Promise<string> => {
        const userId = randomUUID();
        await dataSource.query(
            "INSERT INTO profile (userId, username, bio, createdAt, updatedAt) VALUES (?, ?, ?, NOW(), NOW())",
            [userId, `u_${userId.slice(0, 16)}`, bio],
        );
        await dataSource.query(
            "INSERT IGNORE INTO library (userId) VALUES (?)",
            [userId],
        );
        return userId;
    };

    // One game per review: collection_entry is unique per (library, game).
    let nextGameId = 2;

    const createReview = async (
        content: string | null,
        profileUserId: string,
    ): Promise<string> => {
        const id = randomUUID();
        const collectionEntryId = randomUUID();
        const gameId = nextGameId++;
        await dataSource.query(
            "INSERT INTO game (id, name, slug) VALUES (?, ?, ?)",
            [
                gameId,
                `Translation fixture ${gameId}`,
                `translation-fixture-${gameId}`,
            ],
        );
        await dataSource.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, ?, ?, 'planned')",
            [collectionEntryId, gameId, profileUserId],
        );
        await dataSource.query(
            `INSERT INTO review (id, content, rating, gameId, profileUserId, collectionEntryId, createdAt, updatedAt)
             VALUES (?, ?, 4, ?, ?, ?, NOW(), NOW())`,
            [id, content, gameId, profileUserId, collectionEntryId],
        );
        return id;
    };

    const createReviewComment = async (
        content: string,
        reviewId: string,
        profileUserId: string,
    ): Promise<string> => {
        const id = randomUUID();
        await dataSource.query(
            `INSERT INTO review_comment (id, content, profileUserId, reviewId, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, NOW(), NOW())`,
            [id, content, profileUserId, reviewId],
        );
        return id;
    };

    const createPost = async (
        content: string,
        profileUserId: string,
    ): Promise<string> => {
        const id = randomUUID();
        await dataSource.query(
            `INSERT INTO post (id, content, profileUserId, gameId, createdAt, updatedAt)
             VALUES (?, ?, ?, 1, NOW(), NOW())`,
            [id, content, profileUserId],
        );
        return id;
    };

    const storedRows = async (fkColumn: string, sourceId: string) =>
        dataSource.query(
            `SELECT targetLocale, sourceLanguage, sourceChecksum, content, model
             FROM content_translation WHERE \`${fkColumn}\` = ? ORDER BY targetLocale`,
            [sourceId],
        );

    const failureRows = async (fkColumn: string, sourceId: string) =>
        dataSource.query(
            `SELECT targetLocale, content, failureReason, failedAt
             FROM content_translation
             WHERE \`${fkColumn}\` = ? ORDER BY targetLocale`,
            [sourceId],
        );

    beforeAll(async () => {
        ({ source: dataSource, destroy: cleanup } =
            await createAwardsTestDatabase("content_translation_process_test"));
        await dataSource.query(
            "INSERT INTO game (id, name, slug) VALUES (1, 'Translation fixture', 'translation-fixture')",
        );
        config = {};
        service = new ContentTranslationService(dataSource, {
            get: (key: string) => config[key],
        } as any);
    });

    afterAll(async () => {
        await cleanup?.();
    });

    beforeEach(async () => {
        config = {
            CLOUDFLARE_ACCOUNT_ID: "account-id",
            CLOUDFLARE_AI_TOKEN: "api-token",
        };
        detectedLanguage = "pt-BR";
        translations = {};

        mockedRunWorkersAi.mockReset();
        mockedRunWorkersAi.mockImplementation(
            async (_credentials, model, body) => {
                if (model === DETECT_MODEL) return aiResult(detectedLanguage);
                const system = (body as AiBody).messages[0].content;
                const target = system.includes("Brazilian Portuguese")
                    ? "pt-BR"
                    : "en";
                return aiResult(translations[target]);
            },
        );

        await dataSource.query("DELETE FROM content_translation");
        await dataSource.query("DELETE FROM review_comment");
        await dataSource.query("DELETE FROM activity_comment");
        await dataSource.query("DELETE FROM post_comment");
        await dataSource.query("DELETE FROM review");
        await dataSource.query("DELETE FROM post");
        await dataSource.query("DELETE FROM collection_entry");
        await dataSource.query("DELETE FROM library");
        await dataSource.query("DELETE FROM profile");
    });

    it("stores only en for a Portuguese review and uses the documented provider settings", async () => {
        const profileUserId = await createProfile();
        const text = "<p>Review em português</p>";
        const reviewId = await createReview(text, profileUserId);
        translations.en = "<p>Review in Portuguese</p>";

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });

        expect(await storedRows("reviewId", reviewId)).toEqual([
            {
                targetLocale: "en",
                sourceLanguage: "pt-BR",
                sourceChecksum: sha256Hex(text),
                content: "<p>Review in Portuguese</p>",
                model: TRANSLATE_MODEL,
            },
        ]);

        const detectBody = mockedRunWorkersAi.mock.calls[0][2] as AiBody;
        expect(detectBody).toMatchObject({
            temperature: 0,
            max_tokens: 8,
        });
        expect(detectBody.messages[1]).toEqual({
            role: "user",
            content: text,
        });
        expect(mockedRunWorkersAi.mock.calls[0][0]).toEqual({
            accountId: "account-id",
            token: "api-token",
        });

        const translateBody = mockedRunWorkersAi.mock.calls[1][2] as AiBody;
        expect(translateBody.temperature).toBe(0.2);
        expect(translateBody.max_tokens).toBe(
            Math.min(8192, Math.ceil(text.length / 2) + 256),
        );
        expect(translateBody.chat_template_kwargs).toEqual({
            enable_thinking: false,
        });
        expect(translateBody.messages[0].content).toContain(
            "gaming social network into English.",
        );
        expect(translateBody.messages[0].content).toContain(
            "keep every tag exactly as it is, including attributes",
        );
    });

    it("stores both locales for a Spanish post", async () => {
        const profileUserId = await createProfile();
        const text = "<p>Publicación en español</p>";
        const postId = await createPost(text, profileUserId);
        detectedLanguage = "es";
        translations = {
            en: "<p>Post in English</p>",
            "pt-BR": "<p>Post em português</p>",
        };

        await service.process({
            sourceType: ContentTranslationSourceType.POST,
            sourceId: postId,
        });

        const rows = await storedRows("postId", postId);
        expect(rows.map((row: any) => row.targetLocale)).toEqual([
            "en",
            "pt-BR",
        ]);
        expect(rows.every((row: any) => row.sourceLanguage === "es")).toBe(
            true,
        );
    });

    it("hides and then deletes the translations of a soft-deleted post", async () => {
        const profileUserId = await createProfile();
        const postId = await createPost(
            "<p>Publicación borrada</p>",
            profileUserId,
        );
        detectedLanguage = "es";
        translations = {
            en: "<p>Deleted post</p>",
            "pt-BR": "<p>Post apagado</p>",
        };
        await service.process({
            sourceType: ContentTranslationSourceType.POST,
            sourceId: postId,
        });
        await dataSource.query(
            "UPDATE post SET deletedAt = NOW() WHERE id = ?",
            [postId],
        );

        const reader = new TranslationReadService(
            dataSource,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        await expect(
            reader.findTranslations(undefined, {
                sourceType: ContentTranslationSourceType.POST,
                sourceIds: [postId],
                targetLocale: "en",
            }),
        ).resolves.toEqual([]);

        await service.process({
            sourceType: ContentTranslationSourceType.POST,
            sourceId: postId,
        });
        expect(await storedRows("postId", postId)).toHaveLength(0);
    });

    it("makes zero provider calls when the text is unchanged", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Texto estável</p>",
            profileUserId,
        );
        translations.en = "<p>Stable text</p>";

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });
        mockedRunWorkersAi.mockClear();

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });

        expect(mockedRunWorkersAi).not.toHaveBeenCalled();
        expect(await storedRows("reviewId", reviewId)).toHaveLength(1);
    });

    it("replaces the row with a new checksum when the text is edited", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Texto original</p>",
            profileUserId,
        );
        translations.en = "<p>Original text</p>";

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });
        await dataSource.query("UPDATE review SET content = ? WHERE id = ?", [
            "<p>Texto editado</p>",
            reviewId,
        ]);
        translations.en = "<p>Edited text</p>";

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });

        const rows = await storedRows("reviewId", reviewId);
        expect(rows).toHaveLength(1);
        expect(rows[0].content).toBe("<p>Edited text</p>");
        expect(rows[0].sourceChecksum).toBe(sha256Hex("<p>Texto editado</p>"));
    });

    it("removes the old locale when an edit changes the language", async () => {
        const profileUserId = await createProfile("English bio");
        detectedLanguage = "en";
        translations = { "pt-BR": "Bio em português" };

        await service.process({
            sourceType: ContentTranslationSourceType.PROFILE_BIO,
            sourceId: profileUserId,
        });
        expect(await storedRows("profileUserId", profileUserId)).toHaveLength(
            1,
        );

        await dataSource.query("UPDATE profile SET bio = ? WHERE userId = ?", [
            "Bio em português",
            profileUserId,
        ]);
        detectedLanguage = "pt-BR";
        translations = { en: "Bio in English" };

        await service.process({
            sourceType: ContentTranslationSourceType.PROFILE_BIO,
            sourceId: profileUserId,
        });

        const rows = await storedRows("profileUserId", profileUserId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            targetLocale: "en",
            content: "Bio in English",
        });
    });

    it("deletes the rows when the text is cleared", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Será apagado</p>",
            profileUserId,
        );
        translations.en = "<p>Will be deleted</p>";

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });
        expect(await storedRows("reviewId", reviewId)).toHaveLength(1);

        await dataSource.query(
            "UPDATE review SET content = NULL WHERE id = ?",
            [reviewId],
        );
        mockedRunWorkersAi.mockClear();

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });

        expect(mockedRunWorkersAi).not.toHaveBeenCalled();
        expect(await storedRows("reviewId", reviewId)).toHaveLength(0);
    });

    it("records a permanent failure when the translated tags differ", async () => {
        const profileUserId = await createProfile();
        const postId = await createPost(
            "<p>Publicación <b>con negrita</b></p>",
            profileUserId,
        );
        detectedLanguage = "es";
        translations = {
            en: "<p>Post <b>with bold</b></p>",
            "pt-BR": "<p>Post <b>em negrito</p>",
        };

        await expect(
            service.process({
                sourceType: ContentTranslationSourceType.POST,
                sourceId: postId,
            }),
        ).rejects.toThrow("changed the HTML tags");

        const rows = await failureRows("postId", postId);
        expect(rows).toHaveLength(2);
        expect(rows).toEqual([
            expect.objectContaining({
                targetLocale: "en",
                content: "",
                failureReason: expect.stringContaining("changed the HTML tags"),
                failedAt: expect.any(Date),
            }),
            expect.objectContaining({
                targetLocale: "pt-BR",
                content: "",
                failureReason: expect.stringContaining("changed the HTML tags"),
                failedAt: expect.any(Date),
            }),
        ]);

        const reader = new TranslationReadService(
            dataSource,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        await expect(
            reader.findTranslations(undefined, {
                sourceType: ContentTranslationSourceType.POST,
                sourceIds: [postId],
                targetLocale: "en",
            }),
        ).resolves.toEqual([]);
    });

    it("throws when the output adds an attribute after a quoted >", async () => {
        const profileUserId = await createProfile();
        const postId = await createPost(
            '<p><a title="1 > 0">Publicación</a></p>',
            profileUserId,
        );
        detectedLanguage = "es";
        translations = {
            en: '<p><a title="1 > 0" href="/changed">Post</a></p>',
            "pt-BR": '<p><a title="1 > 0">Publicação</a></p>',
        };

        await expect(
            service.process(
                {
                    sourceType: ContentTranslationSourceType.POST,
                    sourceId: postId,
                },
                { finalAttempt: false },
            ),
        ).rejects.toThrow("changed the HTML tags");

        expect(await storedRows("postId", postId)).toHaveLength(0);
    });

    it("does not record content failures before the final attempt", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Texto original</p>",
            profileUserId,
        );
        translations.en = "";

        await expect(
            service.process(
                {
                    sourceType: ContentTranslationSourceType.REVIEW,
                    sourceId: reviewId,
                },
                { finalAttempt: false },
            ),
        ).rejects.toThrow("was truncated or empty");

        expect(await storedRows("reviewId", reviewId)).toHaveLength(0);
    });

    it("does not record provider errors as permanent failures", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Texto original</p>",
            profileUserId,
        );
        mockedRunWorkersAi
            .mockResolvedValueOnce(aiResult("pt-BR"))
            .mockRejectedValueOnce(new Error("Workers AI request failed: 429"));

        await expect(
            service.process({
                sourceType: ContentTranslationSourceType.REVIEW,
                sourceId: reviewId,
            }),
        ).rejects.toThrow("Workers AI request failed: 429");

        expect(await storedRows("reviewId", reviewId)).toHaveLength(0);
    });

    it("clears the recorded failure when the edited text translates", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Teclado com falha</p>",
            profileUserId,
        );
        translations.en = "";
        await expect(
            service.process({
                sourceType: ContentTranslationSourceType.REVIEW,
                sourceId: reviewId,
            }),
        ).rejects.toThrow("was truncated or empty");
        expect(await failureRows("reviewId", reviewId)).toHaveLength(1);

        await dataSource.query("UPDATE review SET content = ? WHERE id = ?", [
            "<p>Texto editado</p>",
            reviewId,
        ]);
        translations.en = "<p>Edited text</p>";
        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });

        const rows = await failureRows("reviewId", reviewId);
        expect(rows).toEqual([
            expect.objectContaining({
                targetLocale: "en",
                content: "<p>Edited text</p>",
                failureReason: null,
                failedAt: null,
            }),
        ]);
    });

    it("skips provider calls while the failed checksum is unchanged", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Texto que falha</p>",
            profileUserId,
        );
        translations.en = "";
        await expect(
            service.process({
                sourceType: ContentTranslationSourceType.REVIEW,
                sourceId: reviewId,
            }),
        ).rejects.toThrow("was truncated or empty");
        mockedRunWorkersAi.mockClear();

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });

        expect(mockedRunWorkersAi).not.toHaveBeenCalled();
    });

    it("does nothing when the source row no longer exists", async () => {
        await expect(
            service.process({
                sourceType: ContentTranslationSourceType.REVIEW,
                sourceId: randomUUID(),
            }),
        ).resolves.toBeUndefined();

        expect(mockedRunWorkersAi).not.toHaveBeenCalled();
    });

    it("makes zero calls and stores nothing without credentials", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Sem credenciais</p>",
            profileUserId,
        );
        delete config.CLOUDFLARE_ACCOUNT_ID;

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });

        expect(mockedRunWorkersAi).not.toHaveBeenCalled();
        expect(await storedRows("reviewId", reviewId)).toHaveLength(0);
    });

    it("cascades comment translations when the review is deleted", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Review para cascata</p>",
            profileUserId,
        );
        const commentId = await createReviewComment(
            "<p>Comentário para cascata</p>",
            reviewId,
            profileUserId,
        );
        translations.en = "<p>English output</p>";

        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW,
            sourceId: reviewId,
        });
        await service.process({
            sourceType: ContentTranslationSourceType.REVIEW_COMMENT,
            sourceId: commentId,
        });
        expect(await storedRows("reviewId", reviewId)).toHaveLength(1);
        expect(await storedRows("reviewCommentId", commentId)).toHaveLength(1);

        await dataSource.query("DELETE FROM review WHERE id = ?", [reviewId]);

        expect(
            await dataSource.query(
                "SELECT id FROM content_translation WHERE reviewId = ? OR reviewCommentId = ?",
                [reviewId, commentId],
            ),
        ).toHaveLength(0);
    });
});
