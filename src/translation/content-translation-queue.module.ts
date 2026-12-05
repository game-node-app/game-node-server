import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import {
    CONTENT_TRANSLATION_QUEUE,
    ContentTranslationQueueService,
} from "./content-translation-queue.service";

@Module({
    imports: [
        BullModule.registerQueue({
            name: CONTENT_TRANSLATION_QUEUE,
            defaultJobOptions: {
                attempts: 5,
                backoff: { type: "exponential", delay: 60_000 },
                removeOnComplete: true,
                removeOnFail: true,
            },
        }),
    ],
    providers: [ContentTranslationQueueService],
    exports: [ContentTranslationQueueService, BullModule],
})
export class ContentTranslationQueueModule {}
