import "reflect-metadata";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { Body, Controller, Post } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Test } from "@nestjs/testing";
import {
    OnboardingFocusMode,
    OnboardingStatus,
    OnboardingStep,
} from "./onboarding.constants";
import { UpdateOnboardingDto } from "./dto/update-onboarding.dto";
import { CompleteOnboardingDto } from "./dto/onboarding-complete.dto";
import {
    ONBOARDING_PICKS_LIMIT,
    OnboardingGamesDto,
} from "./dto/onboarding-games.dto";
import { CollectionEntryStatus } from "../collections/collections-entries/collections-entries.constants";
import type { INestApplication } from "@nestjs/common";

// Mirrors main.ts: ValidationPipe({ transform, enableImplicitConversion }).
const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

const validate = <T>(
    metatype: new (...args: any[]) => T,
    body: object,
): Promise<T> => pipe.transform(body, { type: "body", metatype }) as Promise<T>;

const pick = (gameId: number) => ({
    gameId,
    status: CollectionEntryStatus.PLAYING,
    isFavorite: false,
});

describe("UpdateOnboardingDto", () => {
    it.each([
        [{}],
        [{ status: OnboardingStatus.IN_PROGRESS }],
        [{ step: OnboardingStep.GAMES }],
        [{ status: OnboardingStatus.IN_PROGRESS, step: OnboardingStep.GAMES }],
        [{ focusModes: [] }],
        [{ focusModes: [OnboardingFocusMode.TRACK] }],
    ])("accepts %j", async (body) => {
        await expect(
            validate(UpdateOnboardingDto, body),
        ).resolves.toBeInstanceOf(UpdateOnboardingDto);
    });

    it.each([
        [{ status: OnboardingStatus.COMPLETED }],
        [{ step: "nonexistent" }],
        [{ focusModes: ["unknown"] }],
        [
            {
                focusModes: [
                    OnboardingFocusMode.TRACK,
                    OnboardingFocusMode.TRACK,
                ],
            },
        ],
        [{ status: null }],
        [{ step: null }],
        [{ focusModes: null }],
    ])("rejects %j", async (body) => {
        await expect(
            validate(UpdateOnboardingDto, body),
        ).rejects.toBeInstanceOf(BadRequestException);
    });
});

describe("CompleteOnboardingDto", () => {
    it.each([[{}], [{ focusModes: [] }], [{ focusModes: ["track"] }]])(
        "accepts %j",
        async (body) => {
            await expect(
                validate(CompleteOnboardingDto, body),
            ).resolves.toBeInstanceOf(CompleteOnboardingDto);
        },
    );

    it.each([
        [{ focusModes: null }],
        [{ focusModes: ["unknown"] }],
        [{ focusModes: ["track", "track"] }],
    ])("rejects %j", async (body) => {
        await expect(
            validate(CompleteOnboardingDto, body),
        ).rejects.toBeInstanceOf(BadRequestException);
    });
});

describe("OnboardingGamesDto", () => {
    it("accepts a single pick", async () => {
        await expect(
            validate(OnboardingGamesDto, { picks: [pick(1)] }),
        ).resolves.toBeInstanceOf(OnboardingGamesDto);
    });

    it.each([
        [{ picks: [] }],
        [{ picks: [pick(1), pick(1)] }],
        [
            {
                picks: Array.from({ length: 51 }, (_, index) =>
                    pick(index + 1),
                ),
            },
        ],
        [{ picks: [{ ...pick(1), status: CollectionEntryStatus.DROPPED }] }],
        [{ picks: [{ ...pick(1), isFavorite: undefined }] }],
        [{ picks: [{ gameId: 1, status: "playing" }] }],
        [{ picks: [null] }],
        [{ picks: [[]] }],
        [{ picks: ["x"] }],
    ])("rejects %j", async (body) => {
        await expect(validate(OnboardingGamesDto, body)).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });
});

describe("oversized arrays", () => {
    // ArrayUnique compares every pair, so 40,000 entries would block the event loop for minutes.
    const huge = Array.from({ length: 40_000 }, (_, index) => `value-${index}`);
    const cases: Array<[string, new (...args: any[]) => object, object]> = [
        ["UpdateOnboardingDto", UpdateOnboardingDto, { focusModes: huge }],
        ["CompleteOnboardingDto", CompleteOnboardingDto, { focusModes: huge }],
        ["OnboardingGamesDto", OnboardingGamesDto, { picks: huge }],
    ];

    it.each(cases)(
        "rejects %s without a quadratic comparison",
        async (_, metatype, body) => {
            const startedAt = performance.now();
            await expect(validate(metatype, body)).rejects.toBeInstanceOf(
                BadRequestException,
            );
            expect(performance.now() - startedAt).toBeLessThan(1000);
        },
    );
});

@Controller("onboarding-dto-test")
class OnboardingDtoTestController {
    @Post("update")
    update(@Body() body: UpdateOnboardingDto) {
        return body;
    }
    @Post("complete")
    complete(@Body() body: CompleteOnboardingDto) {
        return body;
    }
    @Post("games")
    games(@Body() body: OnboardingGamesDto) {
        return body;
    }
}

describe("onboarding OpenAPI schemas", () => {
    let app: INestApplication;

    beforeAll(async () => {
        const module = await Test.createTestingModule({
            controllers: [OnboardingDtoTestController],
        }).compile();
        app = module.createNestApplication();
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    it("publishes the array bounds every validator enforces", () => {
        const document = SwaggerModule.createDocument(
            app,
            new DocumentBuilder().setTitle("test").setVersion("1").build(),
        );
        const schemas = document.components?.schemas as Record<string, any>;
        const focusModes = {
            maxItems: Object.values(OnboardingFocusMode).length,
            uniqueItems: true,
        };

        expect(schemas.OnboardingGamesDto.properties.picks).toMatchObject({
            type: "array",
            minItems: 1,
            maxItems: ONBOARDING_PICKS_LIMIT,
            uniqueItems: true,
        });
        expect(schemas.UpdateOnboardingDto.properties.focusModes).toMatchObject(
            focusModes,
        );
        expect(
            schemas.CompleteOnboardingDto.properties.focusModes,
        ).toMatchObject(focusModes);
    });
});
