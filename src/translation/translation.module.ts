import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { CollectionsModule } from "../collections/collections.module";
import { ContentTranslationQueueModule } from "./content-translation-queue.module";
import { ContentTranslationProcessor } from "./content-translation.processor";
import { ContentTranslationService } from "./content-translation.service";
import { ContentTranslationSweepService } from "./content-translation-sweep.service";
import { ContentTranslation } from "./entity/content-translation.entity";
import { TranslationController } from "./translation.controller";
import { TranslationReadService } from "./translation-read.service";

@Module({
    imports: [
        TypeOrmModule.forFeature([ContentTranslation]),
        ContentTranslationQueueModule,
        CollectionsModule,
    ],
    controllers: [TranslationController],
    providers: [
        ContentTranslationService,
        ContentTranslationProcessor,
        ContentTranslationSweepService,
        TranslationReadService,
    ],
})
export class TranslationModule {}
