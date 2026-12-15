import { ValidationPipe } from "@nestjs/common";
import { FindReviewFeedDto, ReviewFeedCriteria } from "./find-review-feed.dto";

const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

async function transform(query: Record<string, unknown>) {
    return pipe.transform(query, {
        type: "query",
        metatype: FindReviewFeedDto,
    });
}

describe("FindReviewFeedDto", () => {
    test("defaults to the general feed with pagination defaults", async () => {
        const dto = await transform({});

        expect(dto.criteria).toBe(ReviewFeedCriteria.ALL);
        expect(dto.rating).toBeUndefined();
        expect(dto.withContent).toBeUndefined();
        expect(dto.offset).toBe(0);
        expect(dto.limit).toBe(30);
    });

    test("parses criteria, fractional ratings and boolean content filter", async () => {
        const dto = await transform({
            criteria: "following",
            rating: "4.5",
            withContent: "true",
            cursor: "MjAyNi0xMi0xNSAxMjozNDo1Ni4xMjM0NTZ8cmV2aWV3LTE=",
            offset: "10",
            limit: "15",
        });

        expect(dto.criteria).toBe(ReviewFeedCriteria.FOLLOWING);
        expect(dto.rating).toBe(4.5);
        expect(dto.withContent).toBe(true);
        expect(dto.cursor).toBe(
            "MjAyNi0xMi0xNSAxMjozNDo1Ni4xMjM0NTZ8cmV2aWV3LTE=",
        );
        expect(dto.offset).toBe(10);
        expect(dto.limit).toBe(15);

        expect((await transform({ withContent: "0" })).withContent).toBe(false);
        expect((await transform({ withContent: "false" })).withContent).toBe(
            false,
        );
        expect((await transform({ withContent: "1" })).withContent).toBe(true);
    });

    test("parses trending and the translation target locale", async () => {
        const dto = await transform({
            criteria: "trending",
            targetLocale: "pt-BR",
        });
        expect(dto.criteria).toBe(ReviewFeedCriteria.TRENDING);
        expect(dto.targetLocale).toBe("pt-BR");
        await expect(transform({ targetLocale: "fr" })).rejects.toThrow();
    });

    test("rejects an unknown criteria and ratings outside the ruler range", async () => {
        await expect(transform({ criteria: "invalid" })).rejects.toThrow();
        await expect(transform({ rating: "0" })).rejects.toThrow();
        await expect(transform({ rating: "5.5" })).rejects.toThrow();
        await expect(transform({ cursor: "x".repeat(257) })).rejects.toThrow();
        await expect(transform({ limit: "0" })).rejects.toThrow();
    });

    test("rejects fractional pagination values", async () => {
        await expect(transform({ limit: "2.5" })).rejects.toThrow();
        await expect(transform({ offset: "0.5" })).rejects.toThrow();
    });
});
