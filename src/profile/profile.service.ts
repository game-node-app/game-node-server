import {
    forwardRef,
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    Logger,
    Optional,
} from "@nestjs/common";
import { UpdateProfileDto } from "./dto/update-profile.dto";
import { InjectRepository } from "@nestjs/typeorm";
import { Profile } from "./entities/profile.entity";
import { In, Not, Repository } from "typeorm";
import type { EntityManager } from "typeorm";
import { UserOnboarding } from "../onboarding/entities/user-onboarding.entity";
import { isDuplicateProfileKeyError } from "./profile-errors";
import { ProfileAvatar } from "./entities/profile-avatar.entity";
import { generateUsername } from "unique-username-generator";
import {
    PROFILE_IMAGE_ALLOWED_IDENTIFIERS,
    UpdateProfileImageDto,
} from "./dto/update-profile-image.dto";
import { ProfileBanner } from "./entities/profile-banner.entity";
import { ProfileVideo } from "./entities/profile-video.entity";
import { FindAllProfileResponseItemDto } from "./dto/find-all-profile.dto";
import { AuthService } from "../auth/auth.service";
import type { AuthService as AuthServiceType } from "../auth/auth.service";
import { UploadService } from "../upload/upload.service";
import { NotificationsLifecycleService } from "../notifications/notifications-lifecycle.service";
import { cleanupStatisticsProfile } from "../statistics/statistics-target.repository";
import { LIBRARY_VISIBILITY_RANK } from "../libraries/library-visibility.constants";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { ContentTranslationSourceType } from "../translation/translation.registry";
import {
    isReservedProfileSlug,
    PROFILE_USERNAME_MAX_LENGTH,
    PROFILE_USERNAME_MIN_LENGTH,
    toProfileSlug,
} from "./profile-slug";
import type { SlugAvailabilityDto } from "./dto/slug-availability.dto";
import { length } from "class-validator";
import { ReportProfileField } from "../report/report.constants";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A generated candidate can lose a rare race for its username or address; retry it this often. */
const PROFILE_CREATE_ATTEMPTS = 5;
/** Username changes in the first 7 days of a profile neither check nor start the cooldown. */
const USERNAME_COOLDOWN_GRACE_MS = 7 * DAY_MS;
const USERNAME_COOLDOWN_MS = 30 * DAY_MS;

@Injectable()
export class ProfileService {
    private logger = new Logger(ProfileService.name);
    constructor(
        @InjectRepository(Profile)
        private profileRepository: Repository<Profile>,
        @InjectRepository(ProfileVideo)
        private profileVideoRepository: Repository<ProfileVideo>,
        // auth.service imports user-init.service, which imports this file.
        @Inject(forwardRef(() => AuthService))
        private readonly authService: AuthServiceType,
        private readonly uploadService: UploadService,
        private readonly contentTranslationQueue: ContentTranslationQueueService,
        @Optional()
        private readonly notificationsLifecycleService?: NotificationsLifecycleService,
    ) {}

    /**
     * Called at initial user registration: the profile and its onboarding state are created or
     * neither, so a retried sign-in can never see a profile that skipped onboarding forever.
     * @param userId
     */
    async create(userId: string) {
        for (let attempt = 1; attempt <= PROFILE_CREATE_ATTEMPTS; attempt++) {
            const candidate = await this.generateFreeUsername();
            if (!candidate) continue;
            const { username, slug } = candidate;

            try {
                await this.profileRepository.manager.transaction(
                    async (manager) => {
                        await manager
                            .getRepository(Profile)
                            .insert({ userId, username, slug });
                        await manager
                            .getRepository(UserOnboarding)
                            .createQueryBuilder()
                            .insert()
                            .into(UserOnboarding)
                            .values({ profileUserId: userId, focusModes: [] })
                            .orIgnore()
                            .execute();
                    },
                );
                return;
            } catch (error) {
                if (!isDuplicateProfileKeyError(error)) throw error;
                // The user's own profile: a concurrent init won, onboarding row included.
                if (await this.existsByUserId(userId)) return;
            }
        }

        throw new HttpException(
            "Could not create a profile",
            HttpStatus.INTERNAL_SERVER_ERROR,
        );
    }

    /** One random candidate, or null when it is already in use. */
    private async generateFreeUsername() {
        const username = generateUsername("-", 4, 20);
        const slug = toProfileSlug(username);
        // Two unique keys may be taken: the username and the address derived from it.
        const inUse =
            (await this.existsByUserName(username)) ||
            (slug !== null &&
                (isReservedProfileSlug(slug) ||
                    (await this.existsBySlug(slug))));
        return inUse ? null : { username, slug };
    }

    /**
     * Staff clearing of a reported profile, inside the caller's transaction. Returns the storage
     * and translation cleanup to run after commit.
     */
    async clearFields(
        manager: EntityManager,
        userId: string,
        fields: ReportProfileField[],
    ): Promise<(() => Promise<void>) | undefined> {
        const slots = PROFILE_IMAGE_ALLOWED_IDENTIFIERS.filter((slot) =>
            (fields as string[]).includes(slot),
        );
        const videos = manager.getRepository(ProfileVideo);
        // Slot rows first, like updateProfileImage; deleting them also cancels a running conversion.
        const slotVideos = slots.length
            ? await videos.find({
                  where: { profileUserId: userId, type: In(slots) },
                  order: { id: "ASC" },
                  lock: { mode: "pessimistic_write" },
              })
            : [];

        const profiles = manager.getRepository(Profile);
        const profile = await profiles.findOne({
            where: { userId },
            relations: { avatar: true, banner: true },
        });
        if (!profile) return undefined;

        const clearsBio = fields.includes(ReportProfileField.BIO);
        // The column is nullable; its public type predates that and is kept for clients.
        if (clearsBio) profile.bio = null as unknown as string;
        if (fields.includes(ReportProfileField.USERNAME)) {
            let candidate: Awaited<
                ReturnType<ProfileService["generateFreeUsername"]>
            > = null;
            for (
                let attempt = 1;
                !candidate && attempt <= PROFILE_CREATE_ATTEMPTS;
                attempt++
            ) {
                candidate = await this.generateFreeUsername();
            }
            if (!candidate) {
                throw new HttpException(
                    "Could not generate a username",
                    HttpStatus.INTERNAL_SERVER_ERROR,
                );
            }
            profile.username = candidate.username;
            profile.slug = candidate.slug;
            // No cooldown: the user did not pick this username and may choose another one now.
            profile.usernameLastUpdatedAt = null;
        }

        const { avatar, banner } = profile;
        const removed: { filename: string; extension: string }[] = [];
        if (slots.includes("avatar") && avatar) {
            profile.avatar = null;
            removed.push(avatar);
        }
        if (slots.includes("banner") && banner) {
            profile.banner = null;
            removed.push(banner);
        }
        await profiles.save(profile);
        if (avatar && !profile.avatar)
            await manager.getRepository(ProfileAvatar).delete(avatar.id);
        if (banner && !profile.banner)
            await manager.getRepository(ProfileBanner).delete(banner.id);
        if (slotVideos.length)
            await videos.delete(slotVideos.map((video) => video.id));

        return async () => {
            for (const image of removed)
                await this.deleteObject(`${image.filename}.${image.extension}`);
            for (const video of slotVideos)
                await this.deleteObject(
                    video.filename ? `${video.filename}.mp4` : null,
                );
            // The worker drops the translations of an empty bio.
            if (clearsBio)
                await this.contentTranslationQueue.enqueue(
                    ContentTranslationSourceType.PROFILE_BIO,
                    userId,
                );
        };
    }

    private async storeImage(
        userId: string,
        file: Express.Multer.File,
    ): Promise<{ fileName: string; fileExt: string; contentType?: string }> {
        try {
            const { fileName, fileExt, contentType } =
                await this.uploadService.save(userId, file);
            return { fileName, fileExt, contentType };
        } catch (e) {
            if (e instanceof HttpException) throw e;
            this.logger.error(e);
            throw new HttpException("Error saving profile image.", 500);
        }
    }

    public async updateProfileImage(
        userId: string,
        dto: UpdateProfileImageDto,
        file: Express.Multer.File,
    ) {
        await this.findOneByIdOrFail(userId);

        if (!file) return;
        if (!PROFILE_IMAGE_ALLOWED_IDENTIFIERS.includes(dto.type)) {
            throw new HttpException(
                "Invalid image type.",
                HttpStatus.BAD_REQUEST,
                {
                    cause: `Allowed values: ${PROFILE_IMAGE_ALLOWED_IDENTIFIERS}`,
                },
            );
        }

        const stored = await this.storeImage(userId, file);

        let replaced: { image: string | null; video: string | null };
        try {
            replaced = await this.profileRepository.manager.transaction(
                async (manager) => {
                    // Lock the slot row first: this serializes with the worker's
                    // publish transaction, which updates it before swapping images.
                    const videos = manager.getRepository(ProfileVideo);
                    const video = await videos.findOne({
                        where: { profileUserId: userId, type: dto.type },
                        lock: { mode: "pessimistic_write" },
                    });

                    const profiles = manager.getRepository(Profile);
                    const profile = await profiles.findOne({
                        where: { userId },
                        relations: { avatar: true, banner: true },
                    });
                    if (!profile) {
                        throw new HttpException(
                            "Profile not found",
                            HttpStatus.NOT_FOUND,
                        );
                    }

                    const previous =
                        dto.type === "avatar" ? profile.avatar : profile.banner;
                    const imageDetails = {
                        encoding: file.encoding,
                        filename: stored.fileName,
                        mimetype: stored.contentType ?? file.mimetype,
                        extension: stored.fileExt,
                        size: file.size,
                    };
                    if (dto.type === "avatar") {
                        const avatars = manager.getRepository(ProfileAvatar);
                        profile.avatar = await avatars.save(
                            avatars.create(imageDetails),
                        );
                    } else {
                        const banners = manager.getRepository(ProfileBanner);
                        profile.banner = await banners.save(
                            banners.create(imageDetails),
                        );
                    }
                    await profiles.save(profile);

                    if (previous) {
                        if (dto.type === "avatar") {
                            await manager
                                .getRepository(ProfileAvatar)
                                .delete(previous.id);
                        } else {
                            await manager
                                .getRepository(ProfileBanner)
                                .delete(previous.id);
                        }
                    }
                    if (video) await videos.delete(video.id);

                    return {
                        image: previous
                            ? `${previous.filename}.${previous.extension}`
                            : null,
                        video: video?.filename ? `${video.filename}.mp4` : null,
                    };
                },
            );
        } catch (error) {
            await this.deleteObject(`${stored.fileName}.${stored.fileExt}`);
            throw error;
        }

        await this.deleteObject(replaced.image);
        await this.deleteObject(replaced.video);
    }

    async findAll(): Promise<FindAllProfileResponseItemDto[]> {
        const profiles = await this.profileRepository.find();
        const lockouts = await this.authService.getLockoutStates(
            profiles.map((profile) => profile.userId),
        );

        return profiles.map((profile) => ({
            profile,
            isSuspended: lockouts.get(profile.userId)?.isSuspended ?? false,
            isBanned: lockouts.get(profile.userId)?.isBanned ?? false,
        }));
    }

    async findOneById(userId: string): Promise<Profile | null> {
        return await this.profileRepository.findOne({
            where: {
                userId,
            },
            relations: {
                avatar: true,
                banner: true,
            },
        });
    }

    async findOneByUsername(username: string): Promise<Profile | null> {
        return await this.profileRepository.findOne({
            where: {
                username,
            },
            relations: {
                avatar: true,
                banner: true,
            },
        });
    }

    /** Public profile read by its address; the column's collation makes the lookup case-insensitive. */
    async findOneBySlugOrFail(slug: string) {
        const profile = await this.profileRepository.findOne({
            where: { slug },
            relations: { avatar: true, banner: true },
        });
        if (!profile) {
            throw new HttpException("Profile not found", HttpStatus.NOT_FOUND);
        }
        return profile;
    }

    /**
     * Live check for the onboarding identity step: the viewer's own username is available, and an
     * out-of-rule length is reported instead of thrown so every keystroke can ask.
     */
    async checkSlugAvailability(
        userId: string,
        username: string,
    ): Promise<SlugAvailabilityDto> {
        // `update` stores this username unchanged, so its stored address is what the user keeps.
        const ownProfile = await this.profileRepository.findOne({
            where: { userId },
        });
        if (ownProfile?.username === username) {
            return { available: true, slug: ownProfile.slug, reason: null };
        }

        const slug = toProfileSlug(username);
        // Same predicate as the @Length on the update DTO: surrogate pairs count as one character.
        if (
            !length(
                username,
                PROFILE_USERNAME_MIN_LENGTH,
                PROFILE_USERNAME_MAX_LENGTH,
            )
        ) {
            return { available: false, slug, reason: "invalid" };
        }
        if (isReservedProfileSlug(slug)) {
            return { available: false, slug, reason: "reserved" };
        }
        // Two unique-key lookups: an OR of both with `userId <>` makes MySQL scan every profile.
        const [usernameTaken, slugTaken] = await Promise.all([
            this.existsByUserName(username, userId),
            slug ? this.existsBySlug(slug, userId) : false,
        ]);
        return usernameTaken || slugTaken
            ? { available: false, slug, reason: "taken" }
            : { available: true, slug, reason: null };
    }

    /** Batch counterpart of `findOneById`; missing ids are simply not returned. */
    async findManyByIds(userIds: string[]): Promise<Profile[]> {
        if (userIds.length === 0) return [];

        return await this.profileRepository.find({
            where: {
                userId: In(userIds),
            },
            relations: {
                avatar: true,
                banner: true,
            },
        });
    }

    /** Batch role lookup; missing ids are simply absent from the map. */
    async findRolesByUserIds(
        userIds: string[],
    ): Promise<Map<string, string[]>> {
        return this.authService.getUserRolesMany(userIds);
    }

    async findOneByIdOrFail(userId: string) {
        const profile = await this.findOneById(userId);
        if (!profile) {
            throw new HttpException("Profile not found", HttpStatus.NOT_FOUND);
        }
        return profile;
    }

    private async existsByUserName(username: string, excludeUserId?: string) {
        return await this.profileRepository.exists({
            where: {
                username,
                ...(excludeUserId ? { userId: Not(excludeUserId) } : {}),
            },
        });
    }

    private async existsByUserId(userId: string) {
        return await this.profileRepository.exists({ where: { userId } });
    }

    private async existsBySlug(slug: string, excludeUserId?: string) {
        return await this.profileRepository.exists({
            where: {
                slug,
                ...(excludeUserId ? { userId: Not(excludeUserId) } : {}),
            },
        });
    }

    async update(userId: string, updateProfileDto: UpdateProfileDto) {
        const profile = await this.findOneById(userId);
        if (!profile) {
            throw new HttpException(
                "Profile was not found",
                HttpStatus.NOT_FOUND,
            );
        }

        // Resending the current username is not a change: it must not start the cooldown again.
        const requestedUsername = updateProfileDto.username;
        if (requestedUsername && requestedUsername !== profile.username) {
            const usernameInUse = await this.existsByUserName(
                requestedUsername,
                userId,
            );
            if (usernameInUse) {
                throw new HttpException(
                    "A profile with the same username already exists",
                    HttpStatus.BAD_REQUEST,
                );
            }
            const slug = toProfileSlug(requestedUsername);
            if (isReservedProfileSlug(slug)) {
                throw new HttpException(
                    "This username is reserved.",
                    HttpStatus.BAD_REQUEST,
                );
            }
            if (slug && (await this.existsBySlug(slug, userId))) {
                throw new HttpException(
                    "The profile address of this username is already taken",
                    HttpStatus.BAD_REQUEST,
                );
            }
            const inGrace =
                Date.now() <
                profile.createdAt?.getTime() + USERNAME_COOLDOWN_GRACE_MS;
            if (
                !inGrace &&
                profile.usernameLastUpdatedAt &&
                profile.usernameLastUpdatedAt.getTime() >
                    Date.now() - USERNAME_COOLDOWN_MS
            ) {
                throw new HttpException(
                    "Username updated in the last 30 days. Please try again later.",
                    HttpStatus.BAD_REQUEST,
                );
            }
            profile.username = requestedUsername;
            profile.slug = slug;
            if (!inGrace) profile.usernameLastUpdatedAt = new Date();
        }
        profile.bio = updateProfileDto.bio ?? profile.bio;
        profile.customCoverMode =
            updateProfileDto.customCoverMode ?? profile.customCoverMode;
        const libraryVisibility = updateProfileDto.libraryVisibility;
        const becomesStricter =
            libraryVisibility !== undefined &&
            LIBRARY_VISIBILITY_RANK[libraryVisibility] >
                LIBRARY_VISIBILITY_RANK[profile.libraryVisibility];
        profile.libraryVisibility =
            libraryVisibility ?? profile.libraryVisibility;

        try {
            await this.profileRepository.save(profile);
        } catch (error) {
            // A concurrent profile took the same username or address between the checks above.
            if (isDuplicateProfileKeyError(error)) {
                throw new HttpException(
                    "A profile with the same username already exists",
                    HttpStatus.BAD_REQUEST,
                );
            }
            throw error;
        }

        if (updateProfileDto.bio !== undefined)
            void this.contentTranslationQueue.enqueue(
                ContentTranslationSourceType.PROFILE_BIO,
                userId,
            );

        // Notifications about the owner's entries can expose a level the new one hides.
        if (becomesStricter) {
            await this.notificationsLifecycleService?.invalidateLibraryContent(
                userId,
            );
        }
    }

    async deleteByUserId(userId: string) {
        // Read the media before the transaction: the FK cascades remove these rows.
        const profile = await this.profileRepository.findOne({
            where: { userId },
            relations: { avatar: true, banner: true },
        });
        const videos = await this.profileVideoRepository.find({
            where: { profileUserId: userId },
        });

        let deleted = false;
        await this.profileRepository.manager.transaction(async (manager) => {
            const repository = manager.getRepository(Profile);
            const lockedProfile = await repository.findOne({
                where: { userId },
                lock: { mode: "pessimistic_write" },
            });
            if (!lockedProfile) return;
            deleted = true;
            await this.notificationsLifecycleService?.invalidateProfile(
                userId,
                manager,
            );
            await cleanupStatisticsProfile(manager, userId);
            await repository.delete({ userId });
        });

        if (!deleted || !profile) return;
        await this.deleteObject(
            profile.avatar
                ? `${profile.avatar.filename}.${profile.avatar.extension}`
                : null,
        );
        await this.deleteObject(
            profile.banner
                ? `${profile.banner.filename}.${profile.banner.extension}`
                : null,
        );
        for (const video of videos) {
            await this.deleteObject(
                video.filename ? `${video.filename}.mp4` : null,
            );
        }
    }

    private async deleteObject(key: string | null): Promise<void> {
        if (!key) return;
        try {
            await this.uploadService.delete(key);
        } catch (error) {
            this.logger.warn(`Could not delete profile media ${key}: ${error}`);
        }
    }
}
