import {
    getReviewFeedFocusArtUrl,
    hasReviewHtmlContent,
} from "./review-feed-hydration";

describe("review feed hydration helpers", () => {
    test("detects media and visible text like the client review variant", () => {
        expect(hasReviewHtmlContent(null)).toBe(false);
        expect(hasReviewHtmlContent("<p>&nbsp; </p>")).toBe(false);
        expect(hasReviewHtmlContent("<p><img src='x'></p>")).toBe(true);
        expect(hasReviewHtmlContent("<p>Curto</p>")).toBe(true);
        expect(
            hasReviewHtmlContent(
                '<div data-review-captures="00000000-0000-4000-8000-000000000001"></div>',
            ),
        ).toBe(true);
    });

    test("picks the sharpest sharp-enough artwork at 1080p", () => {
        expect(
            getReviewFeedFocusArtUrl(
                [
                    {
                        url: "//images.igdb.com/igdb/image/upload/t_thumb/low.jpg",
                        width: 640,
                        height: 360,
                    },
                    {
                        url: "//images.igdb.com/igdb/image/upload/t_thumb/high.jpg",
                        width: 1920,
                        height: 1080,
                    },
                ],
                [],
            ),
        ).toBe("https://images.igdb.com/igdb/image/upload/t_1080p/high.jpg");
        expect(getReviewFeedFocusArtUrl([], [])).toBeNull();
    });

    test("falls back to a screenshot when artworks are too soft", () => {
        expect(
            getReviewFeedFocusArtUrl(
                [
                    {
                        url: "//images.igdb.com/igdb/image/upload/t_thumb/soft.jpg",
                        width: 1280,
                        height: 720,
                    },
                ],
                [
                    {
                        url: "//images.igdb.com/igdb/image/upload/t_thumb/shot.jpg",
                        width: 1920,
                        height: 1080,
                    },
                ],
            ),
        ).toBe("https://images.igdb.com/igdb/image/upload/t_1080p/shot.jpg");
    });
});
