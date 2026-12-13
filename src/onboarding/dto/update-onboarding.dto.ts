import { ApiPropertyOptional } from "@nestjs/swagger";
import {
    ArrayUnique,
    IsArray,
    IsEnum,
    IsIn,
    ValidateIf,
} from "class-validator";
import {
    OnboardingFocusMode,
    OnboardingStatus,
    OnboardingStep,
    ONBOARDING_WRITABLE_STATUSES,
} from "../onboarding.constants";

/** An absent field is left alone; an explicit null is still rejected. */
const isProvided = (_: unknown, value: unknown) => value !== undefined;

export class UpdateOnboardingDto {
    @ApiPropertyOptional({ enum: ONBOARDING_WRITABLE_STATUSES })
    @ValidateIf(isProvided)
    @IsIn(ONBOARDING_WRITABLE_STATUSES)
    status?: OnboardingStatus;
    @ApiPropertyOptional({ enum: OnboardingStep, enumName: "OnboardingStep" })
    @ValidateIf(isProvided)
    @IsEnum(OnboardingStep)
    step?: OnboardingStep;
    @ApiPropertyOptional({
        enum: OnboardingFocusMode,
        enumName: "OnboardingFocusMode",
        isArray: true,
    })
    @ValidateIf(isProvided)
    @IsArray()
    @IsEnum(OnboardingFocusMode, { each: true })
    @ArrayUnique()
    focusModes?: OnboardingFocusMode[];
}
