import { In, MoreThanOrEqual } from "typeorm";
import { buildGameFilterFindOptions } from "./build-game-filter-find-options";

describe("buildGameFilterFindOptions", () => {
    it("applies the minimum rating count alongside relation filters", () => {
        const options = buildGameFilterFindOptions({
            genres: [31],
            minCriticReviewCount: 1,
        });

        expect(options.genres).toEqual({ id: In([31]) });
        expect(options.totalRatingCount).toEqual(MoreThanOrEqual(1));
    });

    it("ignores an invalid minimum rating count", () => {
        const options = buildGameFilterFindOptions({
            minCriticReviewCount: Number.NaN,
        });

        expect(options.totalRatingCount).toBeUndefined();
    });
});
