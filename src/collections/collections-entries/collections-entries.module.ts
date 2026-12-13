import { forwardRef, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { CollectionEntry } from "./entities/collection-entry.entity";
import { ActivitiesQueueModule } from "../../activities/activities-queue/activities-queue.module";
import { CollectionsEntriesController } from "./collections-entries.controller";
import { CollectionsEntriesService } from "./collections-entries.service";
import { GamePlatform } from "../../game/game-repository/entities/game-platform.entity";
import { AchievementsModule } from "../../achievements/achievements.module";
import { LevelModule } from "../../level/level.module";
import { CollectionsModule } from "../collections.module";
import { CollectionEntryToCollection } from "./entities/collection-entry-to-collection.entity";
import { CollectionEntryStatusHistory } from "./entities/collection-entry-status-history.entity";
import { GameRepositoryModule } from "../../game/game-repository/game-repository.module";
import { CollectionsOrderingService } from "./order/collections-ordering.service";
import { CollectionsOrderingController } from "./order/collections-ordering.controller";
import { NotificationsModule } from "../../notifications/notifications.module";
import { UserGameCover } from "../../game/game-cover/entities/user-game-cover.entity";
import { LibrariesModule } from "../../libraries/libraries.module";
import { GuildQueueModule } from "../../guild/guild-queue/guild-queue.module";
import { LibrarySummaryController } from "./summary/library-summary.controller";
import { LibrarySummaryService } from "./summary/library-summary.service";
import { CollectionsEntriesBulkController } from "./bulk/collections-entries-bulk.controller";
import { CollectionsEntriesBulkService } from "./bulk/collections-entries-bulk.service";

@Module({
    imports: [
        TypeOrmModule.forFeature([
            CollectionEntry,
            GamePlatform,
            CollectionEntryToCollection,
            CollectionEntryStatusHistory,
            UserGameCover,
        ]),
        forwardRef(() => ActivitiesQueueModule),
        AchievementsModule,
        LevelModule,
        forwardRef(() => CollectionsModule),
        GameRepositoryModule,
        NotificationsModule,
        LibrariesModule,
        GuildQueueModule,
    ],
    controllers: [
        CollectionsEntriesController,
        CollectionsOrderingController,
        LibrarySummaryController,
        CollectionsEntriesBulkController,
    ],
    providers: [
        CollectionsEntriesService,
        CollectionsOrderingService,
        LibrarySummaryService,
        CollectionsEntriesBulkService,
    ],
    exports: [
        CollectionsEntriesService,
        CollectionsEntriesBulkService,
        CollectionsOrderingService,
    ],
})
export class CollectionsEntriesModule {}
