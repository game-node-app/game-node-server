import { ValidationPipe } from "@nestjs/common";
import { FindReviewFeedDto, ReviewFeedCriteria } from "./find-review-feed.dto";
import {
    FindGameReviewsFeedDto,
    GameReviewsFeedSort,
} from "./find-game-reviews-feed.dto";
import {
    FindProfileReviewsFeedDto,
    ProfileReviewsFeedSort,
} from "./find-profile-reviews-feed.dto";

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

    test("parses trending", async () => {
        const dto = await transform({ criteria: "trending" });
        expect(dto.criteria).toBe(ReviewFeedCriteria.TRENDING);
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

async function transformDto(cls: any, query: Record<string, unknown>) {
    return pipe.transform(query, { type: "query", metatype: cls });
}

describe("FindGameReviewsFeedDto", () => {
    test("defaults to trending with page size 20", async () => {
        const dto =
            await transformDto(FindGameReviewsFeedDto, {});

        expect(dto.sort).toBe(GameReviewsFeedSort.TRENDING);
        expect(dto.rating).toBeUndefined();
        expect(dto.withContent).toBeUndefined();
        expect(dto.cursor).toBeUndefined();
        expect(dto.limit).toBe(20);
    });

    test("parses sort, integer rating, boolean content filter, cursor and limit", async () => {
        const dto = await transformDto(FindGameReviewsFeedDto, {
            sort: "rating",
            rating: "4",
            withContent: "true",
            cursor: "abc",
            limit: "15",
        });

        expect(dto.sort).toBe(GameReviewsFeedSort.RATING);
        expect(dto.rating).toBe(4);
        expect(dto.withContent).toBe(true);
        expect(dto.cursor).toBe("abc");
        expect(dto.limit).toBe(15);

        expect(
            (await transformDto(FindGameReviewsFeedDto, { sort: "recent" }))
                .sort,
        ).toBe(GameReviewsFeedSort.RECENT);
        expect(
            (
                await transformDto(FindGameReviewsFeedDto, {
                    withContent: "0",
                })
            ).withContent,
        ).toBe(false);
        expect(
            (
                await transformDto(FindGameReviewsFeedDto, {
                    rating: "",
                    cursor: "",
                })
            ).rating,
        ).toBeUndefined();
        expect(
            (
                await transformDto(FindGameReviewsFeedDto, {
                    cursor: "   ",
                })
            ).cursor,
        ).toBeUndefined();
    });

    test("clamps limit above the page cap", async () => {
        const dto = await transformDto(FindGameReviewsFeedDto, {
            limit: "500",
        });
        expect(dto.limit).toBe(100);
    });

    test("rejects invalid sort, non-integer or out-of-range rating and oversized cursor", async () => {
        await expect(
            transformDto(FindGameReviewsFeedDto, { sort: "invalid" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindGameReviewsFeedDto, { rating: "4.5" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindGameReviewsFeedDto, { rating: "0" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindGameReviewsFeedDto, { rating: "6" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindGameReviewsFeedDto, { cursor: "x".repeat(257) }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindGameReviewsFeedDto, { limit: "0" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindGameReviewsFeedDto, { limit: "2.5" }),
        ).rejects.toThrow();
    });
});

describe("FindProfileReviewsFeedDto", () => {
    test("defaults to recent with page size 20", async () => {
        const dto =
            await transformDto(FindProfileReviewsFeedDto, {});

        expect(dto.sort).toBe(ProfileReviewsFeedSort.RECENT);
        expect(dto.rating).toBeUndefined();
        expect(dto.withContent).toBeUndefined();
        expect(dto.cursor).toBeUndefined();
        expect(dto.limit).toBe(20);
    });

    test("parses half-star rating, sort, content and pagination", async () => {
        const dto = await transformDto(FindProfileReviewsFeedDto, {
            sort: "rating",
            rating: "4.5",
            withContent: "1",
            cursor: "abc",
            limit: "15",
        });

        expect(dto.sort).toBe(ProfileReviewsFeedSort.RATING);
        expect(dto.rating).toBe(4.5);
        expect(dto.withContent).toBe(true);
        expect(dto.cursor).toBe("abc");
        expect(dto.limit).toBe(15);

        expect(
            (
                await transformDto(FindProfileReviewsFeedDto, {
                    rating: "0.5",
                })
            ).rating,
        ).toBe(0.5);
        expect(
            (
                await transformDto(FindProfileReviewsFeedDto, {
                    withContent: "false",
                })
            ).withContent,
        ).toBe(false);
        expect(
            (
                await transformDto(FindProfileReviewsFeedDto, {
                    rating: "",
                })
            ).rating,
        ).toBeUndefined();
    });

    test("clamps limit above the page cap", async () => {
        const dto = await transformDto(FindProfileReviewsFeedDto, {
            limit: "500",
        });
        expect(dto.limit).toBe(100);
    });

    test("rejects invalid sort, out-of-range rating and oversized cursor", async () => {
        await expect(
            transformDto(FindProfileReviewsFeedDto, { sort: "trending" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindProfileReviewsFeedDto, { rating: "0" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindProfileReviewsFeedDto, { rating: "5.5" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindProfileReviewsFeedDto, { rating: "4.3" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindProfileReviewsFeedDto, { cursor: "x".repeat(257) }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindProfileReviewsFeedDto, { limit: "0" }),
        ).rejects.toThrow();
        await expect(
            transformDto(FindProfileReviewsFeedDto, { limit: "2.5" }),
        ).rejects.toThrow();
    });
});
