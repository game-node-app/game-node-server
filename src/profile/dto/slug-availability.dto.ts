import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsString } from "class-validator";
import {
    PROFILE_USERNAME_MAX_LENGTH,
    PROFILE_USERNAME_MIN_LENGTH,
} from "../profile-slug";

export type SlugAvailabilityReason = "taken" | "reserved" | "invalid";

export class SlugAvailabilityQueryDto {
    @ApiPropertyOptional({
        description: "Username typed into the onboarding identity step.",
        minLength: PROFILE_USERNAME_MIN_LENGTH,
        maxLength: PROFILE_USERNAME_MAX_LENGTH,
    })
    @IsString()
    username: string;
}

export class SlugAvailabilityDto {
    @ApiProperty({
        example: true,
        description:
            "False for a taken or reserved address; an out-of-rule length is reported as invalid.",
    })
    available: boolean;
    @ApiProperty({
        type: String,
        nullable: true,
        example: "cassio",
        description:
            "Normalised username; null when it has no latin characters.",
    })
    slug: string | null;
    @ApiProperty({ enum: ["taken", "reserved", "invalid"], nullable: true })
    reason: SlugAvailabilityReason | null;
}
