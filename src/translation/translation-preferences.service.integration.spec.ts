import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { Profile } from "../profile/entities/profile.entity";
import { ProfileVideo } from "../profile/entities/profile-video.entity";
import { ProfileService } from "../profile/profile.service";
import { ContentTranslationPreference } from "./entity/content-translation-preference.entity";
import { TranslationPreferencesService } from "./translation-preferences.service";
import { TranslationReadService } from "./translation-read.service";
import { ContentTranslationSourceType } from "./translation.registry";
import { sha256Hex } from "./translation.text";

describe("Translation preferences persistence (MySQL)", () => {
    let dataSource: DataSource;
    let service: TranslationPreferencesService;
    let profiles: ProfileService;
    const profileIds: string[] = [];

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        service = new TranslationPreferencesService(
            dataSource.getRepository(ContentTranslationPreference),
        );
        profiles = new ProfileService(
            dataSource.getRepository(Profile),
            dataSource.getRepository(ProfileVideo),
            {} as any,
            { delete: jest.fn() } as any,
            { enqueue: jest.fn() } as any,
        );
    });

    afterAll(async () => {
        if (dataSource?.isInitialized) {
            if (profileIds.length) {
                const placeholders = profileIds.map(() => "?").join(", ");
                await dataSource.query(
                    `DELETE FROM \`profile\` WHERE \`userId\` IN (${placeholders})`,
                    profileIds,
                );
            }
            await dataSource.destroy();
        }
    });

    async function createProfile(): Promise<string> {
        const userId = randomUUID();
        profileIds.push(userId);
        await dataSource.getRepository(Profile).insert({
            userId,
            username: `tr-pref-${userId.slice(0, 8)}`,
        });
        return userId;
    }

    function countRows(userId: string) {
        return dataSource
            .getRepository(ContentTranslationPreference)
            .countBy({ userId });
    }

    it("returns the defaults without creating a row", async () => {
        const userId = await createProfile();

        await expect(service.findOrDefaults(userId)).resolves.toEqual({
            autoTranslate: true,
            keepOriginal: [],
        });
        expect(await countRows(userId)).toBe(0);
    });

    it("persists the first save with primary-subtag normalization", async () => {
        const userId = await createProfile();

        await expect(
            service.update(userId, {
                autoTranslate: false,
                keepOriginal: ["pt-BR", "ES", "pt"],
            }),
        ).resolves.toEqual({
            autoTranslate: false,
            keepOriginal: ["pt", "es"],
        });

        await expect(service.findOrDefaults(userId)).resolves.toEqual({
            autoTranslate: false,
            keepOriginal: ["pt", "es"],
        });
        expect(await countRows(userId)).toBe(1);
    });

    it("overwrites the existing row on a second save", async () => {
        const userId = await createProfile();
        await service.update(userId, {
            autoTranslate: false,
            keepOriginal: ["pt", "es"],
        });

        await expect(
            service.update(userId, { autoTranslate: true, keepOriginal: [] }),
        ).resolves.toEqual({ autoTranslate: true, keepOriginal: [] });

        await expect(service.findOrDefaults(userId)).resolves.toEqual({
            autoTranslate: true,
            keepOriginal: [],
        });
        expect(await countRows(userId)).toBe(1);
    });

    it("isolates the preferences per user", async () => {
        const userA = await createProfile();
        const userB = await createProfile();
        await service.update(userA, {
            autoTranslate: false,
            keepOriginal: ["pt"],
        });

        await expect(service.findOrDefaults(userB)).resolves.toEqual({
            autoTranslate: true,
            keepOriginal: [],
        });

        await service.update(userB, {
            autoTranslate: true,
            keepOriginal: ["es"],
        });

        await expect(service.findOrDefaults(userA)).resolves.toEqual({
            autoTranslate: false,
            keepOriginal: ["pt"],
        });
    });

    it("removes the preference row when the profile is deleted", async () => {
        const userId = await createProfile();
        await service.update(userId, {
            autoTranslate: false,
            keepOriginal: ["pt"],
        });
        expect(await countRows(userId)).toBe(1);

        // The same path UserAccountService uses to delete an account.
        await profiles.deleteByUserId(userId);

        expect(await countRows(userId)).toBe(0);
        expect(
            await dataSource.getRepository(Profile).countBy({ userId }),
        ).toBe(0);
    });

    it("keeps serving stored translations to a viewer who saved preferences", async () => {
        const userId = await createProfile();
        const bio = "Olá, eu sou o jogador.";
        await dataSource.query(
            "UPDATE `profile` SET `bio` = ? WHERE `userId` = ?",
            [bio, userId],
        );
        await dataSource.query(
            `INSERT INTO \`content_translation\`
                (\`id\`, \`sourceType\`, \`profileUserId\`, \`targetLocale\`, \`sourceLanguage\`, \`sourceChecksum\`, \`content\`, \`model\`)
            VALUES (?, ?, ?, 'en', 'pt-BR', ?, ?, 'test-model')`,
            [
                randomUUID(),
                ContentTranslationSourceType.PROFILE_BIO,
                userId,
                sha256Hex(bio),
                "Hello, I am the player.",
            ],
        );
        await service.update(userId, {
            autoTranslate: false,
            keepOriginal: ["pt"],
        });

        const readService = new TranslationReadService(
            dataSource,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );

        await expect(
            readService.findTranslations(userId, {
                sourceType: ContentTranslationSourceType.PROFILE_BIO,
                sourceIds: [userId],
                targetLocale: "en",
            }),
        ).resolves.toEqual([
            {
                sourceId: userId,
                sourceLanguage: "pt-BR",
                targetLocale: "en",
                content: "Hello, I am the player.",
            },
        ]);
    });
});
