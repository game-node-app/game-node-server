import { ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { AuthService } from "../auth/auth.service";
import { ContentTranslationPreference } from "./entity/content-translation-preference.entity";
import { TranslationController } from "./translation.controller";
import { TranslationPreferencesService } from "./translation-preferences.service";
import { TranslationReadService } from "./translation-read.service";
import type { INestApplication } from "@nestjs/common";

describe("TranslationController", () => {
    let app: INestApplication;
    let currentUserId: string | null;
    let stored: Map<string, ContentTranslationPreference>;
    let repository: { findOneBy: jest.Mock; upsert: jest.Mock };
    let auth: { getSession: jest.Mock };
    let translationReadService: { findTranslations: jest.Mock };

    beforeEach(async () => {
        currentUserId = "user-1";
        stored = new Map();
        repository = {
            findOneBy: jest.fn(
                async ({ userId }: { userId: string }) =>
                    stored.get(userId) ?? null,
            ),
            upsert: jest.fn(
                async (values: Partial<ContentTranslationPreference>) => {
                    stored.set(
                        values.userId as string,
                        values as ContentTranslationPreference,
                    );
                },
            ),
        };
        auth = {
            getSession: jest.fn(async () =>
                currentUserId
                    ? { user: { id: currentUserId, role: "user" } }
                    : null,
            ),
        };
        translationReadService = { findTranslations: jest.fn(async () => []) };

        const moduleRef = await Test.createTestingModule({
            controllers: [TranslationController],
            providers: [
                TranslationPreferencesService,
                {
                    provide: getRepositoryToken(ContentTranslationPreference),
                    useValue: repository,
                },
                {
                    provide: TranslationReadService,
                    useValue: translationReadService,
                },
                { provide: AuthService, useValue: auth },
            ],
        }).compile();

        app = moduleRef.createNestApplication();
        // Mirrors main.ts.
        app.useGlobalPipes(
            new ValidationPipe({
                transform: true,
                transformOptions: { enableImplicitConversion: true },
            }),
        );
        await app.init();
    });

    afterEach(async () => {
        await app.close();
    });

    function getPreferences() {
        return request(app.getHttpServer()).get("/translations/preferences");
    }

    function putPreferences(body: Record<string, unknown>) {
        return request(app.getHttpServer())
            .put("/translations/preferences")
            .send(body);
    }

    it("returns 401 for a signed-out GET", async () => {
        currentUserId = null;

        const response = await getPreferences();

        expect(response.status).toBe(401);
        expect(repository.findOneBy).not.toHaveBeenCalled();
    });

    it("returns 401 for a signed-out PUT", async () => {
        currentUserId = null;

        const response = await putPreferences({
            autoTranslate: false,
            keepOriginal: [],
        });

        expect(response.status).toBe(401);
        expect(repository.upsert).not.toHaveBeenCalled();
    });

    it("returns the defaults when no preference row exists", async () => {
        const response = await getPreferences();

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            autoTranslate: true,
            keepOriginal: [],
        });
        expect(repository.findOneBy).toHaveBeenCalledWith({
            userId: "user-1",
        });
        expect(stored.has("user-1")).toBe(false);
    });

    it("normalizes, persists and reads back the preferences", async () => {
        const putResponse = await putPreferences({
            autoTranslate: false,
            keepOriginal: ["pt-BR", "ES", "pt"],
        });

        expect(putResponse.status).toBe(200);
        expect(putResponse.body).toEqual({
            autoTranslate: false,
            keepOriginal: ["pt", "es"],
        });
        expect(repository.upsert).toHaveBeenCalledWith(
            {
                userId: "user-1",
                autoTranslate: false,
                keepOriginal: ["pt", "es"],
            },
            ["userId"],
        );

        const getResponse = await getPreferences();

        expect(getResponse.status).toBe(200);
        expect(getResponse.body).toEqual({
            autoTranslate: false,
            keepOriginal: ["pt", "es"],
        });
    });

    it("isolates the preferences of each signed-in user", async () => {
        await putPreferences({
            autoTranslate: false,
            keepOriginal: ["pt"],
        });

        currentUserId = "user-2";
        const otherUserResponse = await getPreferences();

        expect(otherUserResponse.status).toBe(200);
        expect(otherUserResponse.body).toEqual({
            autoTranslate: true,
            keepOriginal: [],
        });
        expect(repository.findOneBy).toHaveBeenLastCalledWith({
            userId: "user-2",
        });
        expect(stored.get("user-1")).toEqual({
            userId: "user-1",
            autoTranslate: false,
            keepOriginal: ["pt"],
        });
        expect(stored.has("user-2")).toBe(false);
    });

    it.each([
        { autoTranslate: false, keepOriginal: [], userId: "user-2" },
        { autoTranslate: "false", keepOriginal: [] },
        { autoTranslate: false, keepOriginal: ["english"] },
        {
            autoTranslate: false,
            keepOriginal: Array.from({ length: 51 }, () => "pt"),
        },
    ])("returns 400 and stores nothing for %j", async (body) => {
        const response = await putPreferences(body);

        expect(response.status).toBe(400);
        expect(repository.upsert).not.toHaveBeenCalled();
    });

    it("keeps POST /translations public", async () => {
        currentUserId = null;

        const response = await request(app.getHttpServer())
            .post("/translations")
            .send({
                sourceType: "profile_bio",
                sourceIds: [randomUUID()],
                targetLocale: "en",
            });

        expect(response.status).toBe(200);
        expect(translationReadService.findTranslations).toHaveBeenCalledWith(
            undefined,
            expect.objectContaining({ sourceType: "profile_bio" }),
        );
    });
});
