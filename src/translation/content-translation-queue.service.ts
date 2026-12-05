import { InjectQueue } from "@nestjs/bullmq";
import { Injectable, Logger } from "@nestjs/common";
import { Queue } from "bullmq";
import { ContentTranslationSourceType } from "./translation.registry";

export const CONTENT_TRANSLATION_QUEUE = "content-translation";
export const CONTENT_TRANSLATION_JOB_NAME = "translate";

export type ContentTranslationJobData = {
    sourceType: ContentTranslationSourceType;
    sourceId: string;
};

@Injectable()
export class ContentTranslationQueueService {
    private readonly logger = new Logger(ContentTranslationQueueService.name);

    constructor(
        @InjectQueue(CONTENT_TRANSLATION_QUEUE)
        private readonly queue: Queue<ContentTranslationJobData>,
    ) {}

    /**
     * Enqueues after the originating write commits. Never rejects, and callers
     * don't await it: a slow or unavailable queue must not delay or fail the write.
     */
    async enqueue(
        sourceType: ContentTranslationSourceType,
        sourceId: string,
    ): Promise<void> {
        try {
            await this.queue.add(CONTENT_TRANSLATION_JOB_NAME, {
                sourceType,
                sourceId,
            });
        } catch (error) {
            this.logger.error(
                `Unable to enqueue content translation for ${sourceType} ${sourceId}: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
        }
    }
}
