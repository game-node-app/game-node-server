import { forwardRef, Module } from "@nestjs/common";
import { ReviewsService } from "./reviews.service";
import { ReviewsController } from "./reviews.controller";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Review } from "./entities/review.entity";
import { ReviewHistory } from "./entities/review-history.entity";
import { ReviewCapture } from "./entities/review-capture.entity";
import { CapturesModule } from "../captures/captures.module";
import { ProfileModule } from "../profile/profile.module";
import { ActivitiesQueueModule } from "../activities/activities-queue/activities-queue.module";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { CollectionsEntriesModule } from "../collections/collections-entries/collections-entries.module";
import { AchievementsModule } from "../achievements/achievements.module";
import { LevelModule } from "../level/level.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { GuildQueueModule } from "../guild/guild-queue/guild-queue.module";
import { ContentTranslationQueueModule } from "../translation/content-translation-queue.module";
import { LibrariesModule } from "../libraries/libraries.module";
import { StatisticsModule } from "../statistics/statistics.module";

@Module({
    imports: [
        StatisticsModule,
        TypeOrmModule.forFeature([
            Review,
            ReviewHistory,
            ReviewCapture,
            CollectionEntry,
        ]),
        CapturesModule,
        ProfileModule,
        LibrariesModule,
        forwardRef(() => ActivitiesQueueModule),
        AchievementsModule,
        forwardRef(() => CollectionsEntriesModule),
        forwardRef(() => NotificationsModule),
        LevelModule,
        GuildQueueModule,
        ContentTranslationQueueModule,
    ],
    controllers: [ReviewsController],
    providers: [ReviewsService],
    exports: [ReviewsService],
})
export class ReviewsModule {}
