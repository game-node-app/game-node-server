import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsArray, IsEnum, ValidateIf } from "class-validator";
import { OnboardingFocusMode } from "../onboarding.constants";
import { IsBoundedArrayUnique } from "./bounded-array-unique";
import { OnboardingStateDto } from "./onboarding-state.dto";

/** An absent field is left alone; an explicit null is still rejected. */
const isProvided = (_: unknown, value: unknown) => value !== undefined;

/** A unique list of focus modes can never be longer than the enum itself. */
const FOCUS_MODES_LIMIT = Object.values(OnboardingFocusMode).length;

export class CompleteOnboardingDto {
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
