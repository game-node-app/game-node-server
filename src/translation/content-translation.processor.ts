import { Processor } from "@nestjs/bullmq";
import { Job } from "bullmq";
import { WorkerHostProcessor } from "../utils/WorkerHostProcessor";
import { CONTENT_TRANSLATION_QUEUE } from "./content-translation-queue.service";
import { ContentTranslationService } from "./content-translation.service";
import type { ContentTranslationJobData } from "./content-translation-queue.service";

@Processor(CONTENT_TRANSLATION_QUEUE, { concurrency: 1 })
export class ContentTranslationProcessor extends WorkerHostProcessor {
    constructor(
        private readonly contentTranslationService: ContentTranslationService,
    ) {
        super();
    }

    async process(job: Job<ContentTranslationJobData>): Promise<void> {
        await this.contentTranslationService.process(job.data);
    }
}
