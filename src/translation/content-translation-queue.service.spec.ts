import { Logger } from "@nestjs/common";
import {
    CONTENT_TRANSLATION_JOB_NAME,
    ContentTranslationQueueService,
} from "./content-translation-queue.service";
import { ContentTranslationSourceType } from "./translation.registry";

describe("ContentTranslationQueueService", () => {
    const add = jest.fn();
    const service = new ContentTranslationQueueService({ add } as any);
    let loggerError: jest.SpyInstance;

    beforeEach(() => {
        add.mockReset();
        loggerError = jest
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
    });

    afterEach(() => {
        loggerError.mockRestore();
    });

    it("adds the source identifiers without a jobId", async () => {
        add.mockResolvedValueOnce({});

        await service.enqueue(ContentTranslationSourceType.REVIEW, "review-1");

        expect(add).toHaveBeenCalledWith(CONTENT_TRANSLATION_JOB_NAME, {
            sourceType: "review",
            sourceId: "review-1",
        });
    });

    it("does not throw when the queue rejects, and logs the failure", async () => {
        add.mockRejectedValueOnce(new Error("redis unavailable"));

        await expect(
            service.enqueue(ContentTranslationSourceType.POST, "post-1"),
        ).resolves.toBeUndefined();

        expect(loggerError).toHaveBeenCalledWith(
            expect.stringContaining("post-1"),
        );
    });
});
