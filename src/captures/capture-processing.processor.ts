import { Processor } from "@nestjs/bullmq";
import { Job } from "bullmq";
import { WorkerHostProcessor } from "../utils/WorkerHostProcessor";
import {
    CAPTURE_PROCESSING_CONCURRENCY,
    CAPTURE_PROCESSING_QUEUE_NAME,
} from "./capture-processing.constants";
import { CapturesService } from "./captures.service";
import type { CaptureProcessingJobData } from "./capture-processing.constants";

@Processor(CAPTURE_PROCESSING_QUEUE_NAME, {
    concurrency: CAPTURE_PROCESSING_CONCURRENCY,
})
export class CaptureProcessingProcessor extends WorkerHostProcessor {
    constructor(private readonly capturesService: CapturesService) {
        super();
    }

    async process(job: Job<CaptureProcessingJobData>) {
        await this.capturesService.processCaptureJob(job.data, job);
    }
}
