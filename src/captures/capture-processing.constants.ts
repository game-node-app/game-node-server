export const CAPTURE_PROCESSING_QUEUE_NAME = "capture-processing";
export const CAPTURE_PROCESSING_JOB_NAME = "process-capture";

const configuredConcurrency = Number(
    process.env.CAPTURE_PROCESSING_CONCURRENCY,
);
export const CAPTURE_PROCESSING_CONCURRENCY =
    Number.isInteger(configuredConcurrency) && configuredConcurrency > 0
        ? configuredConcurrency
        : 2;

export interface CaptureProcessingJobData {
    captureId: string;
    pinToShowcase: boolean;
}
