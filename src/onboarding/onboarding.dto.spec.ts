import "reflect-metadata";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import {
    OnboardingFocusMode,
    OnboardingStatus,
    OnboardingStep,
} from "./onboarding.constants";
import { UpdateOnboardingDto } from "./dto/update-onboarding.dto";
import { CompleteOnboardingDto } from "./dto/onboarding-complete.dto";
import { OnboardingGamesDto } from "./dto/onboarding-games.dto";
import { CollectionEntryStatus } from "../collections/collections-entries/collections-entries.constants";

// Mirrors main.ts: ValidationPipe({ transform, enableImplicitConversion }).
const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

const validate = <T>(metatype: new () => T, body: object): Promise<T> =>
    pipe.transform(body, { type: "body", metatype }) as Promise<T>;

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
    ])("rejects %j", async (body) => {
        await expect(validate(OnboardingGamesDto, body)).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });
});
