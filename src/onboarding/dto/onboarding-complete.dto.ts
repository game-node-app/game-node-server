import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ArrayUnique, IsArray, IsEnum, ValidateIf } from "class-validator";
import { OnboardingFocusMode } from "../onboarding.constants";
import { OnboardingStateDto } from "./onboarding-state.dto";

/** An absent field is left alone; an explicit null is still rejected. */
const isProvided = (_: unknown, value: unknown) => value !== undefined;

export class CompleteOnboardingDto {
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

export class OnboardingMilestoneDto {
    @ApiProperty()
    achievementId: string;
    @ApiProperty({ description: "The user now holds the inaugural tier." })
    unlocked: boolean;
    @ApiProperty({ description: "This request was the one that granted it." })
    justUnlocked: boolean;
    @ApiProperty()
    expReward: number;
    @ApiProperty()
    requiredGames: number;
}

export class OnboardingLevelDto {
    @ApiProperty()
    currentLevel: number;
    @ApiProperty()
    currentLevelExp: number;
    @ApiProperty()
    levelUpExpCost: number;
}

export class OnboardingCompletionDto {
    @ApiProperty({ type: OnboardingStateDto })
    state: OnboardingStateDto;
    @ApiProperty()
    totalGames: number;
    @ApiProperty({ type: OnboardingMilestoneDto })
    milestone: OnboardingMilestoneDto;
    @ApiProperty({ type: OnboardingLevelDto })
    level: OnboardingLevelDto;
}
