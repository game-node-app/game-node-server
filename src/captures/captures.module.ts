import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { BillingModule } from "../billing/billing.module";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { UserConnection } from "../connection/entity/user-connection.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { GameExternalGame } from "../game/external-game/entity/game-external-game.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { NotificationsModule } from "../notifications/notifications.module";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Profile } from "../profile/entities/profile.entity";
import { SupporterPreferencesModule } from "../profile/supporter-preferences/supporter-preferences.module";
import { SearchModule } from "../search/search.module";
import { SteamSyncModule } from "../sync/steam/steam-sync.module";
import { ContentTranslationQueueModule } from "../translation/content-translation-queue.module";
import { UploadModule } from "../upload/upload.module";
import { CaptureProcessingProcessor } from "./capture-processing.processor";
import { CaptureProcessingQueueService } from "./capture-processing-queue.service";
import { CAPTURE_PROCESSING_QUEUE_NAME } from "./capture-processing.constants";
import { CapturesAlbumsController } from "./captures-albums.controller";
import { CapturesAlbumsService } from "./captures-albums.service";
import { CapturesHydrationHelper } from "./captures-hydration.util";
import { CapturesImageService } from "./captures-image.service";
import { CapturesShowcaseController } from "./captures-showcase.controller";
import { CapturesShowcaseService } from "./captures-showcase.service";
import { CapturesController } from "./captures.controller";
import { CapturesService } from "./captures.service";
import { CaptureAlbumItem } from "./entities/capture-album-item.entity";
import { CaptureAlbum } from "./entities/capture-album.entity";
import { CaptureComment } from "./entities/capture-comment.entity";
import { CaptureLike } from "./entities/capture-like.entity";
import { CaptureSave } from "./entities/capture-save.entity";
import { CaptureShowcase } from "./entities/capture-showcase.entity";
import { CaptureSpoilerVote } from "./entities/capture-spoiler-vote.entity";
import { Capture } from "./entities/capture.entity";

@Module({
    imports: [
        TypeOrmModule.forFeature([
            Capture,
            CaptureLike,
            CaptureSave,
            CaptureComment,
            CaptureSpoilerVote,
            CaptureShowcase,
            CaptureAlbum,
            CaptureAlbumItem,
            Profile,
            Game,
            GameExternalGame,
            UserPlaytime,
            UserFollow,
            CollectionEntry,
            UserConnection,
        ]),
        BillingModule,
        SupporterPreferencesModule,
        SearchModule,
        SteamSyncModule,
        UploadModule,
        ContentTranslationQueueModule,
        NotificationsModule,
        BullModule.registerQueue({
            name: CAPTURE_PROCESSING_QUEUE_NAME,
            defaultJobOptions: {
                attempts: 3,
                backoff: { type: "exponential", delay: 5000 },
                removeOnComplete: true,
                removeOnFail: true,
            },
        }),
    ],
    // Register static sub-prefix controllers before CapturesController (:id).
    controllers: [
        CapturesShowcaseController,
        CapturesAlbumsController,
        CapturesController,
    ],
    providers: [
        CapturesImageService,
        CapturesHydrationHelper,
        CapturesService,
        CapturesShowcaseService,
        CapturesAlbumsService,
        CaptureProcessingQueueService,
        CaptureProcessingProcessor,
    ],
    exports: [CapturesService, CapturesShowcaseService, CapturesAlbumsService],
})
export class CapturesModule {}
