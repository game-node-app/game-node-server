import { ApiProperty } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsBoolean,
    IsIn,
    IsInt,
    IsObject,
    Min,
    ValidateNested,
} from "class-validator";
import { ONBOARDING_PICK_STATUSES } from "../onboarding.constants";
import type { CollectionEntryStatus } from "../../collections/collections-entries/collections-entries.constants";
import { IsBoundedArrayUnique } from "./bounded-array-unique";

/** The games onboarding step allows at most this many picks per request. */
export const ONBOARDING_PICKS_LIMIT = 50;

export class OnboardingGamePickDto {
    @ApiProperty()
    @IsInt()
    @Min(1)
    gameId: number;
    @ApiProperty({
        enum: ONBOARDING_PICK_STATUSES,
        enumName: "OnboardingPickStatus",
    })
    @IsIn(ONBOARDING_PICK_STATUSES)
    status: CollectionEntryStatus;
    @ApiProperty()
    @IsBoolean()
    isFavorite: boolean;
}

export class OnboardingGamesDto {
    @ApiProperty({
        type: [OnboardingGamePickDto],
        minItems: 1,
        maxItems: ONBOARDING_PICKS_LIMIT,
        uniqueItems: true,
    })
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(ONBOARDING_PICKS_LIMIT)
    @IsObject({ each: true })
    @IsBoundedArrayUnique<OnboardingGamePickDto>(
        ONBOARDING_PICKS_LIMIT,
        (pick) => pick.gameId,
    )
    @ValidateNested({ each: true })
    @Type(() => OnboardingGamePickDto)
    picks: OnboardingGamePickDto[];
}

export class OnboardingGamesResultDto {
    @ApiProperty({ description: "Games created or changed by this request." })
    savedCount: number;
    @ApiProperty({
        description: "Games in the user's library after the request.",
    })
    totalGames: number;
    /** Entries this call created. The client may only undo these; the rest was already in the library. */
    @ApiProperty({ type: [Number] })
    createdGameIds: number[];
}
