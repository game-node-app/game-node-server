import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { Queue } from "bullmq";
import { DataSource } from "typeorm";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import {
    createLibraryAccessService,
    createNotificationTestDataSource,
} from "../../test/notifications/notification-test-harness";
import { CollectionsService } from "../collections/collections.service";
import { Collection } from "../collections/entities/collection.entity";
import { CONTENT_TRANSLATION_QUEUE } from "./content-translation-queue.service";
import {
    FindTranslationsRequestDto,
    TranslationResponseDto,
} from "./dto/find-translations.dto";
import { TranslationReadService } from "./translation-read.service";
import {
    ContentTranslationSourceType,
    SupportedLocale,
} from "./translation.registry";
import { sha256Hex } from "./translation.text";

const strictValidation = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
});

describe("TranslationReadService (MySQL)", () => {
    let dataSource: DataSource;
    let service: TranslationReadService;
    let queue: Queue;
    const enqueue = jest.fn();
    const profileIds: string[] = [];

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        const collectionsService = new CollectionsService(
            dataSource.getRepository(Collection),
            {} as any,
            undefined,
            createLibraryAccessService(dataSource),
            { enqueue } as any,
        );
        service = new TranslationReadService(dataSource, collectionsService);
        queue = new Queue(CONTENT_TRANSLATION_QUEUE, {
            connection: testEnvironment(process.env).redis,
        });
        await queue.obliterate({ force: true });
    });

    afterAll(async () => {
        await queue?.obliterate({ force: true });
        await queue?.close();
        if (dataSource?.isInitialized) {
            if (profileIds.length) {
                const placeholders = profileIds.map(() => "?").join(", ");
                await dataSource.query(
                    `DELETE FROM \`library\` WHERE \`userId\` IN (${placeholders})`,
                    profileIds,
                );
                await dataSource.query(
                    `DELETE FROM \`profile\` WHERE \`userId\` IN (${placeholders})`,
                    profileIds,
                );
            }
            await dataSource.destroy();
        }
    });

    async function createProfile() {
        const userId = randomUUID();
        profileIds.push(userId);
        await dataSource.query(
            "INSERT INTO `profile` (`userId`, `username`) VALUES (?, ?)",
            [userId, `tr_${userId.slice(0, 12)}`],
        );
        return userId;
    }

    async function setBio(userId: string, bio: string) {
        await dataSource.query(
            "UPDATE `profile` SET `bio` = ? WHERE `userId` = ?",
            [bio, userId],
        );
    }

    async function storeTranslation(
        sourceType: ContentTranslationSourceType,
        fkColumn: string,
        sourceId: string,
        sourceText: string,
        targetLocale: SupportedLocale,
        content: string,
    ) {
        await dataSource.query(
            `INSERT INTO \`content_translation\`
                (\`id\`, \`sourceType\`, \`${fkColumn}\`, \`targetLocale\`, \`sourceLanguage\`, \`sourceChecksum\`, \`content\`, \`model\`)
            VALUES (?, ?, ?, ?, 'pt-BR', ?, ?, 'test-model')`,
            [
                randomUUID(),
                sourceType,
                sourceId,
                targetLocale,
                sha256Hex(sourceText),
                content,
            ],
        );
    }

    function find(
        sourceType: ContentTranslationSourceType,
        sourceIds: string[],
        targetLocale: SupportedLocale,
    ): Promise<TranslationResponseDto[]> {
        return service.findTranslations(undefined, {
            sourceType,
            sourceIds,
            targetLocale,
        });
    }

    it("returns a stored translation whose checksum matches the source", async () => {
        const userId = await createProfile();
        const bio = "Olá, eu sou o jogador.";
        await setBio(userId, bio);
        await storeTranslation(
            ContentTranslationSourceType.PROFILE_BIO,
            "profileUserId",
            userId,
            bio,
            "en",
            "Hello, I am the player.",
        );

        await expect(
            find(ContentTranslationSourceType.PROFILE_BIO, [userId], "en"),
        ).resolves.toEqual([
            {
                sourceId: userId,
                sourceLanguage: "pt-BR",
                targetLocale: "en",
                content: "Hello, I am the player.",
            },
        ]);
    });

    it("omits a missing translation and adds no job", async () => {
        const userId = await createProfile();
        await setBio(userId, "Sem tradução armazenada.");

        await expect(
            find(ContentTranslationSourceType.PROFILE_BIO, [userId], "en"),
        ).resolves.toEqual([]);

        const counts = await queue.getJobCounts();
        expect(Object.values(counts).every((count) => count === 0)).toBe(true);
        expect(enqueue).not.toHaveBeenCalled();
    });

    it("omits a translation after the source text changed", async () => {
        const userId = await createProfile();
        const oldBio = "Texto antes da edição.";
        await storeTranslation(
            ContentTranslationSourceType.PROFILE_BIO,
            "profileUserId",
            userId,
            oldBio,
            "en",
            "Text before the edit.",
        );
        await setBio(userId, "Texto depois da edição.");

        await expect(
            find(ContentTranslationSourceType.PROFILE_BIO, [userId], "en"),
        ).resolves.toEqual([]);
    });

    it("respects collection visibility", async () => {
        const ownerId = await createProfile();
        const viewerId = await createProfile();
        await dataSource.query("INSERT INTO `library` (`userId`) VALUES (?)", [
            ownerId,
        ]);
        const collectionId = randomUUID();
        await dataSource.query(
            "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`) VALUES (?, ?, 'Private', 0)",
            [collectionId, ownerId],
        );
        const description = "Minha coleção secreta.";
        await dataSource.query(
            "UPDATE `collection` SET `description` = ? WHERE `id` = ?",
            [description, collectionId],
        );
        await storeTranslation(
            ContentTranslationSourceType.COLLECTION_DESCRIPTION,
            "collectionId",
            collectionId,
            description,
            "en",
            "My secret collection.",
        );

        const dto = {
            sourceType: ContentTranslationSourceType.COLLECTION_DESCRIPTION,
            sourceIds: [collectionId],
            targetLocale: "en" as const,
        };
        await expect(service.findTranslations(viewerId, dto)).resolves.toEqual(
            [],
        );
        await expect(service.findTranslations(ownerId, dto)).resolves.toEqual([
            {
                sourceId: collectionId,
                sourceLanguage: "pt-BR",
                targetLocale: "en",
                content: "My secret collection.",
            },
        ]);
    });

    it("rejects more than 50 source ids", async () => {
        const body = {
            sourceType: ContentTranslationSourceType.PROFILE_BIO,
            sourceIds: Array.from({ length: 51 }, () => randomUUID()),
            targetLocale: "en",
        };

        await expect(
            strictValidation.transform(body, {
                type: "body",
                metatype: FindTranslationsRequestDto,
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects an unknown body property", async () => {
        const body = {
            sourceType: ContentTranslationSourceType.PROFILE_BIO,
            sourceIds: [randomUUID()],
            targetLocale: "en",
            viewerId: "someone",
        };

        await expect(
            strictValidation.transform(body, {
                type: "body",
                metatype: FindTranslationsRequestDto,
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });
});
