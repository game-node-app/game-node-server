import { ReviewsController } from "./reviews.controller";

describe("ReviewsController single review viewer", () => {
    function setup() {
        const reviewsService = {
            findOneByUserIdAndGameId: jest.fn(async () => null),
        };
        const controller = new ReviewsController(reviewsService as any);
        return { controller, reviewsService };
    }

    test("passes the optional session viewer instead of the requested author", async () => {
        const { controller, reviewsService } = setup();

        await controller.findOneByUserIdAndGameId(
            { getUserId: () => "viewer-1" } as any,
            "author-1",
            10,
        );
        expect(reviewsService.findOneByUserIdAndGameId).toHaveBeenCalledWith(
            "author-1",
            10,
            "viewer-1",
        );
    });

    test("passes no viewer for anonymous requests", async () => {
        const { controller, reviewsService } = setup();

        await controller.findOneByUserIdAndGameId(undefined, "author-1", 10);
        expect(reviewsService.findOneByUserIdAndGameId).toHaveBeenCalledWith(
            "author-1",
            10,
            undefined,
        );
    });
});
