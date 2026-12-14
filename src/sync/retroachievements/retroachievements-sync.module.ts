import { Module } from "@nestjs/common";
import { PlayerProviderBudgetModule } from "../player-provider-budget.module";
import { RetroAchievementsSyncService } from "./retroachievements-sync.service";

@Module({
    imports: [PlayerProviderBudgetModule],
    providers: [RetroAchievementsSyncService],
    exports: [RetroAchievementsSyncService],
})
export class RetroAchievementsSyncModule {}
