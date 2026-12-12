import { InjectQueue } from "@nestjs/bullmq";
import { Injectable } from "@nestjs/common";
import { Queue } from "bullmq";
import {
    CAPTURE_PROCESSING_JOB_NAME,
    CAPTURE_PROCESSING_QUEUE_NAME,
} from "./capture-processing.constants";
import type { CaptureProcessingJobData } from "./capture-processing.constants";

@Injectable()
export class CaptureProcessingQueueService {
    constructor(
        @InjectQueue(CAPTURE_PROCESSING_QUEUE_NAME)
        private readonly queue: Queue<CaptureProcessingJobData>,
    ) {}

    enqueue(captureId: string, pinToShowcase: boolean) {
        return this.queue.add(
            CAPTURE_PROCESSING_JOB_NAME,
            { captureId, pinToShowcase },
            { jobId: captureId },
        );
    }

    /** Waiting, active or delayed only; completed/failed jobs are removed. */
    async hasLiveJob(captureId: string): Promise<boolean> {
        const job = await this.queue.getJob(captureId);
        if (!job) return false;
        const state = await job.getState();
        return state === "waiting" || state === "active" || state === "delayed";
    }
}
