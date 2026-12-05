import "reflect-metadata";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { UpdateTranslationPreferencesDto } from "./translation-preferences.dto";

// Mirrors main.ts: ValidationPipe({ transform, enableImplicitConversion }).
const globalPipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});
// Mirrors TranslationController's @UsePipes.
const strictValidation = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
});

const transform = (pipe: ValidationPipe, body: object) =>
    pipe.transform(body, {
        type: "body",
        metatype: UpdateTranslationPreferencesDto,
    }) as Promise<UpdateTranslationPreferencesDto>;

function describeWithPipe(name: string, pipe: ValidationPipe) {
    describe(name, () => {
        it.each([
            { autoTranslate: true, keepOriginal: [] },
            {
                autoTranslate: false,
                keepOriginal: ["pt", "es", "pt-BR", "fil"],
            },
        ])("accepts %j", async (body) => {
            await expect(transform(pipe, body)).resolves.toBeInstanceOf(
                UpdateTranslationPreferencesDto,
            );
        });

        it.each([[{ keepOriginal: [] }], [{ autoTranslate: true }]])(
            "rejects a missing field: %j",
            async (body) => {
                await expect(transform(pipe, body)).rejects.toBeInstanceOf(
                    BadRequestException,
                );
            },
        );

        it.each([["false"], ["true"], [1], [null]])(
            "rejects non-boolean autoTranslate %j",
            async (autoTranslate) => {
                await expect(
                    transform(pipe, { autoTranslate, keepOriginal: [] }),
                ).rejects.toBeInstanceOf(BadRequestException);
            },
        );

        it.each([["pt"], [null], [{}]])(
            "rejects non-array keepOriginal %j",
            async (keepOriginal) => {
                await expect(
                    transform(pipe, { autoTranslate: true, keepOriginal }),
                ).rejects.toBeInstanceOf(BadRequestException);
            },
        );

        it.each([[123], [null], [true]])(
            "rejects non-string keepOriginal entries %j",
            async (entry) => {
                await expect(
                    transform(pipe, {
                        autoTranslate: true,
                        keepOriginal: [entry],
                    }),
                ).rejects.toBeInstanceOf(BadRequestException);
            },
        );

        it.each(["", "a", "english", "pt-", "pt\n", "123", "<script>"])(
            "rejects invalid language code %j",
            async (code) => {
                await expect(
                    transform(pipe, {
                        autoTranslate: true,
                        keepOriginal: [code],
                    }),
                ).rejects.toBeInstanceOf(BadRequestException);
            },
        );

        it("accepts 50 keepOriginal items", async () => {
            await expect(
                transform(pipe, {
                    autoTranslate: true,
                    keepOriginal: Array.from({ length: 50 }, () => "pt"),
                }),
            ).resolves.toBeInstanceOf(UpdateTranslationPreferencesDto);
        });

        it("rejects more than 50 keepOriginal items", async () => {
            await expect(
                transform(pipe, {
                    autoTranslate: true,
                    keepOriginal: Array.from({ length: 51 }, () => "pt"),
                }),
            ).rejects.toBeInstanceOf(BadRequestException);
        });
    });
}

describe("UpdateTranslationPreferencesDto", () => {
    describeWithPipe("with the main.ts global pipe", globalPipe);
    describeWithPipe(
        "with the controller's strictValidation pipe",
        strictValidation,
    );

    it("rejects unknown properties with strictValidation", async () => {
        await expect(
            transform(strictValidation, {
                autoTranslate: true,
                keepOriginal: [],
                userId: "other",
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });
});
