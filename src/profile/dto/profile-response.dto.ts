import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type {
    ProfileVideoErrorCode,
    ProfileVideoStatus,
} from "../entities/profile-video.entity";
import { Profile } from "../entities/profile.entity";
import { LibraryVisibility } from "../../libraries/library-visibility.constants";
import { CaptureCropDto } from "../../captures/dto/capture.dto";
import { EUserRoles } from "../../utils/constants";

export class ProfileCoverCaptureGameDto {
    @ApiProperty()
    id: number;
    @ApiProperty()
    name: string;
}

export class ProfileCoverCaptureResponseDto {
    @ApiProperty()
    id: string;
    @ApiProperty()
    imageUrl: string;
    @ApiProperty({ type: String, nullable: true })
    previewImageUrl: string | null;
    @ApiProperty({ type: () => CaptureCropDto, nullable: true })
    crop: CaptureCropDto | null;
    @ApiProperty({ type: () => ProfileCoverCaptureGameDto, nullable: true })
    game: ProfileCoverCaptureGameDto | null;
    @ApiProperty({ type: Number, nullable: true })
    playtimeMinutesAtCapture: number | null;
}

export class ProfileVideoResponseDto {
    @ApiProperty()
    filename: string;
    @ApiProperty({ example: "mp4" })
    extension: string;
    @ApiProperty({ example: "video/mp4" })
    mimetype: string;
    @ApiProperty()
    size: number;
    @ApiProperty()
    durationMs: number;
    @ApiProperty()
    width: number;
    @ApiProperty()
    height: number;
}

export class ProfileVideoUploadResponseDto {
    @ApiProperty({ enum: ["processing", "ready", "failed"] })
    status: ProfileVideoStatus;
    @ApiProperty({
        nullable: true,
        enum: [
            "conversion_failed",
            "output_too_large",
            "upload_failed",
            "source_missing",
            "timeout",
        ],
    })
    errorCode: ProfileVideoErrorCode | null;
}

export class ProfileVideoUploadsResponseDto {
    @ApiProperty({ type: () => ProfileVideoUploadResponseDto, nullable: true })
    avatar: ProfileVideoUploadResponseDto | null;
    @ApiProperty({ type: () => ProfileVideoUploadResponseDto, nullable: true })
    banner: ProfileVideoUploadResponseDto | null;
}

export class SupporterPreferencesResponseDto {
    @ApiProperty({ example: true, default: true })
    showBadge: boolean;
    @ApiProperty({
        type: String,
        nullable: true,
        example: "founder",
        default: null,
    })
    titleKey: string | null;
    @ApiProperty({ example: true, default: true })
    showAnimatedAvatarBorder: boolean;
    @ApiProperty({ example: true, default: true })
    showSupporterTheme: boolean;
    @ApiProperty({
        type: String,
        nullable: true,
        example: "#FF8800",
        default: null,
    })
    accentColor: string | null;
    @ApiProperty({ example: true, default: true })
    showOnSupportersWall: boolean;
    @ApiProperty({ example: false, default: false })
    showLiveProfile: boolean;
}

export class ProfileResponseDto extends Profile {
    @ApiProperty({
        enum: EUserRoles,
        isArray: true,
        description:
            "The profile's GameNode staff/user roles; role 'user' means no staff badge.",
    })
    roles: EUserRoles[];
    @ApiProperty({ enum: LibraryVisibility })
    declare libraryVisibility: LibraryVisibility;
    @ApiProperty({
        type: String,
        nullable: true,
        example: "cassio",
        description:
            "Public profile address, also returned by GET /v1/profile/by-slug/:slug.",
    })
    declare slug: string | null;
    @ApiProperty({ type: String, nullable: true })
    declare guildTitleKey: string | null;
    @ApiProperty({ type: String, nullable: true })
    declare guildFrameKey: string | null;
    @ApiProperty({
        description:
            "Whether the current viewer may see this profile's library games.",
        example: true,
    })
    canViewLibrary: boolean;
    @ApiProperty({
        description: "Whether the profile owner has supporter entitlement.",
        example: false,
    })
    isSupporter: boolean;
    @ApiProperty({
        type: () => SupporterPreferencesResponseDto,
        nullable: true,
        description: "Null while isSupporter is false.",
    })
    supporterPreferences: SupporterPreferencesResponseDto | null;
    @ApiProperty({ type: () => ProfileVideoResponseDto, nullable: true })
    avatarVideo: ProfileVideoResponseDto | null;
    @ApiProperty({ type: () => ProfileVideoResponseDto, nullable: true })
    bannerVideo: ProfileVideoResponseDto | null;
    @ApiProperty({
        type: () => ProfileCoverCaptureResponseDto,
        nullable: true,
        description:
            "Active cover capture chosen in the profile's showcase, when visible to the viewer.",
    })
    coverCapture: ProfileCoverCaptureResponseDto | null;
    /** Owner-only; absent from `GET /v1/profile/:id`. */
    @ApiPropertyOptional({ type: () => ProfileVideoUploadsResponseDto })
    videoUploads?: ProfileVideoUploadsResponseDto;
}
