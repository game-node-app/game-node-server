import { Module } from "@nestjs/common";
import { ProfileService } from "./profile.service";
import { ProfileController } from "./profile.controller";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Profile } from "./entities/profile.entity";
import { ProfileAvatar } from "./entities/profile-avatar.entity";
import { ProfileBanner } from "./entities/profile-banner.entity";
import { ProfileVideo } from "./entities/profile-video.entity";
import { NotificationsModule } from "../notifications/notifications.module";
import { ProfileVideoModule } from "./profile-video/profile-video.module";
import { SupporterPreferencesModule } from "./supporter-preferences/supporter-preferences.module";
import { LibrariesModule } from "../libraries/libraries.module";
import { BillingModule } from "../billing/billing.module";
import { CapturesModule } from "../captures/captures.module";
import { ContentTranslationQueueModule } from "../translation/content-translation-queue.module";
import { ProfileSlugBackfillService } from "./profile-slug-backfill.service";
import { ProfileSlugBackfillScheduler } from "./profile-slug-backfill.scheduler";
import { UserOnboarding } from "../onboarding/entities/user-onboarding.entity";

@Module({
    imports: [
        // UserOnboarding: create() writes it with the profile (entity only, OnboardingModule would cycle).
        TypeOrmModule.forFeature([
            Profile,
            ProfileAvatar,
            ProfileBanner,
            ProfileVideo,
            UserOnboarding,
        ]),
        NotificationsModule,
        ProfileVideoModule,
        SupporterPreferencesModule,
        LibrariesModule,
        BillingModule,
        CapturesModule,
        ContentTranslationQueueModule,
    ],
    controllers: [ProfileController],
    providers: [
        ProfileService,
        ProfileSlugBackfillService,
        ProfileSlugBackfillScheduler,
    ],
    exports: [ProfileService],
})
export class ProfileModule {}
