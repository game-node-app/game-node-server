import {
    BadRequestException,
    Body,
    Controller,
    Get,
    HttpCode,
    HttpStatus,
    MaxFileSizeValidator,
    Param,
    ParseFilePipe,
    Patch,
    Post,
    Put,
    Query,
    UploadedFile,
    UseGuards,
    UseInterceptors,
} from "@nestjs/common";
import { ProfileService } from "./profile.service";
import { UpdateProfileDto } from "./dto/update-profile.dto";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiConsumes, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import sharp from "sharp";
import { Session } from "../auth/session.decorator";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { UpdateProfileImageDto } from "./dto/update-profile-image.dto";
import { Roles } from "../auth/roles.decorator";
import { EUserRoles } from "../utils/constants";
import { FindAllProfileResponseItemDto } from "./dto/find-all-profile.dto";
import { FindProfilesByIdsDto } from "./dto/find-profiles-by-ids.dto";
import { ProfileResponseDto } from "./dto/profile-response.dto";
import {
    SlugAvailabilityDto,
    SlugAvailabilityQueryDto,
} from "./dto/slug-availability.dto";
import { ProfileVideoService } from "./profile-video/profile-video.service";
import { SupporterPreferencesService } from "./supporter-preferences/supporter-preferences.service";
import { LibraryAccessService } from "../libraries/library-access.service";
import { BillingService } from "../billing/billing.service";
import { CapturesShowcaseService } from "../captures/captures-showcase.service";
import type { SessionContainer } from "../auth/session.decorator";

const PROFILE_IMAGE_MAX_BYTES = 10 * 1024 * 1000;

/** Design 10: reject anything whose decoded content is not JPEG or PNG. */
async function assertProfileImageContent(file: Express.Multer.File) {
    let format: string | undefined;
    try {
        format = (await sharp(file.buffer).metadata()).format;
    } catch {
        format = undefined;
    }
    if (format !== "jpeg" && format !== "png") {
        throw new BadRequestException("Profile images must be PNG or JPEG.");
    }
}

@Controller("profile")
@ApiTags("profile")
@UseGuards(AuthGuard)
export class ProfileController {
    constructor(
        private readonly profileService: ProfileService,
        private readonly profileVideoService: ProfileVideoService,
        private readonly supporterPreferencesService: SupporterPreferencesService,
        private readonly libraryAccessService: LibraryAccessService,
        private readonly billingService: BillingService,
        private readonly capturesShowcaseService: CapturesShowcaseService,
    ) {}

    @Patch()
    async update(
        @Session() session: SessionContainer,
        @Body() updateProfileDto: UpdateProfileDto,
    ) {
        return await this.profileService.update(
            session.getUserId(),
            updateProfileDto,
        );
    }

    @Put("image")
    @ApiConsumes("multipart/form-data")
    @UseInterceptors(
        FileInterceptor("file", {
            limits: { fileSize: PROFILE_IMAGE_MAX_BYTES },
        }),
    )
    async updateImage(
        @Session() session: SessionContainer,
        @Body() updateImageDto: UpdateProfileImageDto,
        @UploadedFile(
            new ParseFilePipe({
                fileIsRequired: false,
                validators: [
                    new MaxFileSizeValidator({
                        maxSize: PROFILE_IMAGE_MAX_BYTES,
                    }),
                ],
            }),
        )
        file: Express.Multer.File,
    ) {
        if (file) await assertProfileImageContent(file);
        await this.profileService.updateProfileImage(
            session.getUserId(),
            updateImageDto,
            file,
        );
    }

    private async findWithVideos(
        userId: string,
        includeUploads: boolean,
        viewerId: string | undefined,
    ) {
        // Design 1: entitlement and roles run alongside the profile read.
        const [profile, isSupporter, rolesById] = await Promise.all([
            this.profileService.findOneByIdOrFail(userId),
            this.profileVideoService.isSupporter(userId),
            this.profileService.findRolesByUserIds([userId]),
        ]);
        const access =
            viewerId === userId
                ? {
                      libraryVisibility: profile.libraryVisibility,
                      canViewLibrary: true,
                  }
                : await this.libraryAccessService.resolve(viewerId, userId);
        const [videos, supporterPreferences, coverCapture] = await Promise.all([
            this.profileVideoService.findForProfileRead(
                userId,
                includeUploads,
                isSupporter,
            ),
            isSupporter
                ? this.supporterPreferencesService.findOrDefaults(userId)
                : null,
            this.capturesShowcaseService.findCoverCaptureForProfile(
                userId,
                viewerId,
                isSupporter,
            ),
        ]);
        return {
            ...profile,
            roles: rolesById.get(profile.userId) ?? [],
            libraryVisibility: access.libraryVisibility,
            ...videos,
            isSupporter,
            supporterPreferences,
            canViewLibrary: access.canViewLibrary,
            coverCapture,
        };
    }

    /**
     * Batch counterpart of `GET /v1/profile/:id`: one profile query, one entitlement query and
     * one library-access resolution, with videos and preferences read only for supporters.
     */
    private async findManyWithVideos(
        userIds: string[],
        viewerId: string | undefined,
    ) {
        const [profiles, supporterIds, rolesById] = await Promise.all([
            this.profileService.findManyByIds(userIds),
            this.billingService.findSupporterUserIdsIn(userIds),
            this.profileService.findRolesByUserIds(userIds),
        ]);
        const supporterIdList = profiles
            .filter((profile) => supporterIds.has(profile.userId))
            .map((profile) => profile.userId);
        const [access, videos, preferences, coverCaptures] = await Promise.all([
            this.libraryAccessService.resolveMany(viewerId, profiles),
            this.profileVideoService.findForProfileReadMany(supporterIdList),
            this.supporterPreferencesService.findOrDefaultsMany(
                supporterIdList,
            ),
            this.capturesShowcaseService.findCoverCapturesForProfiles(
                profiles.map((profile) => profile.userId),
                viewerId,
                supporterIds,
            ),
        ]);
        const profilesById = new Map(
            profiles.map((profile) => [profile.userId, profile]),
        );

        return userIds.flatMap((userId) => {
            const profile = profilesById.get(userId);
            const profileAccess = access.get(userId);
            if (!profile || !profileAccess) return [];
            const isSupporter = supporterIds.has(userId);

            return [
                {
                    ...profile,
                    roles: rolesById.get(profile.userId) ?? [],
                    libraryVisibility: profileAccess.libraryVisibility,
                    ...(videos.get(userId) ?? {
                        avatarVideo: null,
                        bannerVideo: null,
                    }),
                    isSupporter,
                    supporterPreferences: isSupporter
                        ? (preferences.get(userId) ?? null)
                        : null,
                    canViewLibrary: profileAccess.canViewLibrary,
                    coverCapture: coverCaptures.get(userId) ?? null,
                },
            ];
        });
    }

    /**
     * Used to access own profile
     * @param session
     */
    @Get()
    @ApiOkResponse({
        type: ProfileResponseDto,
    })
    async findOwn(@Session() session: SessionContainer) {
        const userId = session.getUserId();
        return await this.findWithVideos(userId, true, userId);
    }

    @Get("all")
    @Roles([EUserRoles.ADMIN, EUserRoles.MOD])
    @ApiOkResponse({
        type: FindAllProfileResponseItemDto,
        isArray: true,
    })
    async findAll() {
        return await this.profileService.findAll();
    }

    @Post("all")
    @Public()
    @HttpCode(HttpStatus.OK)
    @ApiOkResponse({
        type: ProfileResponseDto,
        isArray: true,
    })
    async findManyByIds(
        @Session() session: SessionContainer,
        @Body() dto: FindProfilesByIdsDto,
    ) {
        return await this.findManyWithVideos(
            [...new Set(dto.userIds)],
            session?.getUserId(),
        );
    }

    /**
     * Public profile by its address (`gamenode.app/:slug`); declared before GET :id.
     */
    @Get("by-slug/:slug")
    @Public()
    @ApiOkResponse({
        type: ProfileResponseDto,
    })
    async findOneBySlug(
        @Session() session: SessionContainer,
        @Param("slug") slug: string,
    ) {
        const profile = await this.profileService.findOneBySlugOrFail(slug);
        return await this.findWithVideos(
            profile.userId,
            false,
            session?.getUserId(),
        );
    }

    /**
     * Live check for the onboarding identity step; never throws on an out-of-rule length.
     */
    @Get("slug-available")
    @ApiOkResponse({
        type: SlugAvailabilityDto,
    })
    async slugAvailable(
        @Session() session: SessionContainer,
        @Query() query: SlugAvailabilityQueryDto,
    ) {
        return await this.profileService.checkSlugAvailability(
            session.getUserId(),
            query.username,
        );
    }

    /**
     * Used to access other users' profiles
     * @param session
     * @param profileId
     */
    @Get(":id")
    @Public()
    @ApiOkResponse({
        type: ProfileResponseDto,
    })
    async findOneById(
        @Session() session: SessionContainer,
        @Param("id") profileId: string,
    ) {
        return await this.findWithVideos(
            profileId,
            false,
            session?.getUserId(),
        );
    }
}
