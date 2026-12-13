import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsArray, IsEnum, IsIn, ValidateIf } from "class-validator";
import {
    OnboardingFocusMode,
    OnboardingStatus,
    OnboardingStep,
    ONBOARDING_WRITABLE_STATUSES,
} from "../onboarding.constants";
import { IsBoundedArrayUnique } from "./bounded-array-unique";

/** An absent field is left alone; an explicit null is still rejected. */
const isProvided = (_: unknown, value: unknown) => value !== undefined;

/** A unique list of focus modes can never be longer than the enum itself. */
const FOCUS_MODES_LIMIT = Object.values(OnboardingFocusMode).length;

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
        maxItems: FOCUS_MODES_LIMIT,
        uniqueItems: true,
    })
    @ValidateIf(isProvided)
    @IsArray()
    @IsEnum(OnboardingFocusMode, { each: true })
    @IsBoundedArrayUnique(FOCUS_MODES_LIMIT)
    focusModes?: OnboardingFocusMode[];
}
