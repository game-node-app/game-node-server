import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { CollectionsModule } from "../collections/collections.module";
import { CapturesModule } from "../captures/captures.module";
import { CommentModule } from "../comment/comment.module";
import { ContentTranslationQueueModule } from "./content-translation-queue.module";
import { ContentTranslationProcessor } from "./content-translation.processor";
import { ContentTranslationService } from "./content-translation.service";
import { ContentTranslationSweepService } from "./content-translation-sweep.service";
import { ContentTranslation } from "./entity/content-translation.entity";
import { ContentTranslationPreference } from "./entity/content-translation-preference.entity";
import { TranslationController } from "./translation.controller";
import { TranslationPreferencesService } from "./translation-preferences.service";
import { TranslationReadService } from "./translation-read.service";

@Module({
    imports: [
        TypeOrmModule.forFeature([
            ContentTranslation,
            ContentTranslationPreference,
        ]),
        ContentTranslationQueueModule,
        CollectionsModule,
        CapturesModule,
        CommentModule,
    ],
    controllers: [TranslationController],
    providers: [
        ContentTranslationService,
        ContentTranslationProcessor,
        ContentTranslationSweepService,
        TranslationReadService,
        TranslationPreferencesService,
    ],
})
export class TranslationModule {}
