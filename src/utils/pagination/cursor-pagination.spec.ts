import { buildCursorPaginationResponse } from "./buildPaginationResponse";

describe("buildCursorPaginationResponse", () => {
    it("reports no next page when the fetched row count equals the page size", () => {
        const response = buildCursorPaginationResponse(
            [[{ id: 1 }, { id: 2 }], 2],
            { limit: 2 },
        );
        expect(response.pagination.hasNextPage).toBe(false);
    });

    it("reports a next page when one extra row was fetched", () => {
        const response = buildCursorPaginationResponse(
            [[{ id: 1 }, { id: 2 }], 3],
            { limit: 2 },
        );
        expect(response.pagination.hasNextPage).toBe(true);
    });
});
