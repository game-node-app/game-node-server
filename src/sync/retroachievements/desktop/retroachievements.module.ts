import { Module } from "@nestjs/common";
import { ConnectionsModule } from "../../../connection/connections.module";
import { RetroAchievementsSyncModule } from "../retroachievements-sync.module";
import { RetroAchievementsController } from "./retroachievements.controller";
import { RetroAchievementsService } from "./retroachievements.service";

@Module({
    imports: [ConnectionsModule, RetroAchievementsSyncModule],
    controllers: [RetroAchievementsController],
    providers: [RetroAchievementsService],
})
export class RetroAchievementsModule {}
