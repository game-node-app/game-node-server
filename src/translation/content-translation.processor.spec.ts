import { ContentTranslationProcessor } from "./content-translation.processor";
import { ContentTranslationSourceType } from "./translation.registry";

describe("ContentTranslationProcessor", () => {
    const process = jest.fn();
    const processor = new ContentTranslationProcessor({ process } as any);
    const data = {
        sourceType: ContentTranslationSourceType.REVIEW,
        sourceId: "review-1",
    };

    beforeEach(() => {
        process.mockReset().mockResolvedValue(undefined);
    });

    it("marks only the last BullMQ attempt as final", async () => {
        await processor.process({
            data,
            attemptsMade: 0,
            opts: { attempts: 5 },
        } as any);
        expect(process).toHaveBeenLastCalledWith(data, { finalAttempt: false });

        await processor.process({
            data,
            attemptsMade: 3,
            opts: { attempts: 5 },
        } as any);
        expect(process).toHaveBeenLastCalledWith(data, { finalAttempt: false });

        await processor.process({
            data,
            attemptsMade: 4,
            opts: { attempts: 5 },
        } as any);
        expect(process).toHaveBeenLastCalledWith(data, { finalAttempt: true });
    });

    it("treats a job with a single attempt as final", async () => {
        await processor.process({ data, attemptsMade: 0, opts: {} } as any);
        expect(process).toHaveBeenLastCalledWith(data, { finalAttempt: true });
    });
});
