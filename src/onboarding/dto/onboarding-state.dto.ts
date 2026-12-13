import { ApiProperty } from "@nestjs/swagger";
import {
    OnboardingFocusMode,
    OnboardingStatus,
    OnboardingStep,
} from "../onboarding.constants";

export class OnboardingStateDto {
    @ApiProperty({ enum: OnboardingStatus, enumName: "OnboardingStatus" })
    status: OnboardingStatus;
    @ApiProperty({ enum: OnboardingStep, enumName: "OnboardingStep" })
    step: OnboardingStep;
    @ApiProperty({
        enum: OnboardingFocusMode,
        enumName: "OnboardingFocusMode",
        isArray: true,
    })
    focusModes: OnboardingFocusMode[];
    @ApiProperty({ type: String, format: "date-time", nullable: true })
    completedAt: string | null;
}
