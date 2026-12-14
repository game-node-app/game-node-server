import { GameAchievementSyncModule } from "./sync/game-achievement-sync.module";
import { PlayerDataModule } from "../../sync/player-data/player-data.module";
import { GogSyncModule } from "../../sync/gog/gog-sync.module";
import { forwardRef, Module } from "@nestjs/common";
import { ExternalGameModule } from "../external-game/external-game.module";
import { GameAchievementService } from "./game-achievement.service";
import { GameAchievementController } from "./game-achievement.controller";
import { SteamSyncModule } from "../../sync/steam/steam-sync.module";
import { ConnectionsModule } from "../../connection/connections.module";
import { PsnSyncModule } from "../../sync/psn/psn-sync.module";
import { XboxSyncModule } from "../../sync/xbox/xbox-sync.module";
import { RetroAchievementsSyncModule } from "../../sync/retroachievements/retroachievements-sync.module";
import { GameAchievementV2Controller } from "./game-achievement-v2.controller";
import { GameRepositoryModule } from "../game-repository/game-repository.module";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ObtainedGameAchievement } from "./entity/obtained-game-achievement.entity";
import { GameObtainedAchievementService } from "./game-obtained-achievement.service";
import { ObtainedGameAchievementActivity } from "./entity/obtained-game-achievement-activity.entity";
import { GameAchievementActivityService } from "./game-achievement-activity.service";
import { ActivitiesQueueModule } from "../../activities/activities-queue/activities-queue.module";
import { GameCompletionStatus } from "./entity/game-completion-status.entity";
import { GameAchievementStatusService } from "./game-achievement-status.service";
import { GuildQueueModule } from "../../guild/guild-queue/guild-queue.module";
import { GameAchievementCatalog } from "./entity/game-achievement-catalog.entity";
import { LibrariesModule } from "../../libraries/libraries.module";

@Module({
    imports: [
        PlayerDataModule,
        forwardRef(() => GameAchievementSyncModule),
        TypeOrmModule.forFeature([
            ObtainedGameAchievement,
            ObtainedGameAchievementActivity,
            GameCompletionStatus,
            GameAchievementCatalog,
        ]),
        ExternalGameModule,
        SteamSyncModule,
        PsnSyncModule,
        XboxSyncModule,
        RetroAchievementsSyncModule,
        forwardRef(() => GogSyncModule),
        forwardRef(() => ConnectionsModule),
        GameRepositoryModule,
        forwardRef(() => ActivitiesQueueModule),
        GuildQueueModule,
        LibrariesModule,
    ],
    providers: [
        GameAchievementService,
        GameObtainedAchievementService,
        GameAchievementActivityService,
        GameAchievementStatusService,
    ],
    exports: [
        GameAchievementService,
        GameObtainedAchievementService,
        GameAchievementActivityService,
        GameAchievementStatusService,
    ],
    controllers: [GameAchievementController, GameAchievementV2Controller],
})
export class GameAchievementModule {}
