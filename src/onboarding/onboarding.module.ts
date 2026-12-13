import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { OnboardingService } from "./onboarding.service";
import { OnboardingController } from "./onboarding.controller";
import { UserOnboarding } from "./entities/user-onboarding.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { CollectionsEntriesModule } from "../collections/collections-entries/collections-entries.module";
import { PreferredPlatformModule } from "../preferred-platform/preferred-platform.module";
import { AchievementsModule } from "../achievements/achievements.module";
import { LevelModule } from "../level/level.module";

@Module({
    imports: [
        TypeOrmModule.forFeature([UserOnboarding, Game]),
        CollectionsEntriesModule,
        PreferredPlatformModule,
        AchievementsModule,
        LevelModule,
    ],
    controllers: [OnboardingController],
    providers: [OnboardingService],
    exports: [OnboardingService],
})
export class OnboardingModule {}
