import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { RecommendationService } from "./recommendation.service";
import { RecommendationController } from "./recommendation.controller";
import { CollectionsEntriesModule } from "../collections/collections-entries/collections-entries.module";
import { GameRepositoryModule } from "../game/game-repository/game-repository.module";
import { GameFilterModule } from "../game/game-filter/game-filter.module";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { PickerSnooze } from "./picker/entities/picker-snooze.entity";
import { RecommendationPickerController } from "./picker/picker.controller";
import { RecommendationPickerService } from "./picker/picker.service";

@Module({
    imports: [
        CollectionsEntriesModule,
        GameRepositoryModule,
        GameFilterModule,
        TypeOrmModule.forFeature([CollectionEntry, PickerSnooze]),
    ],
    providers: [RecommendationService, RecommendationPickerService],
    controllers: [RecommendationController, RecommendationPickerController],
    exports: [RecommendationService],
})
export class RecommendationModule {}
