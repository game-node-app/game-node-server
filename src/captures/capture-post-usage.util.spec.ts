import { loadCapturePostUsages } from "./capture-post-usage.util";

describe("capture post usages", () => {
    const capture = (id: string, profileUserId: string) => ({
        id,
        profileUserId,
    });

    test("loads owner-only live post usages in one query", async () => {
        const query = jest.fn(async () => [
            {
                captureId: "capture-1",
                postId: "post-2",
                gameId: "20",
                gameName: "Celeste",
            },
            {
                captureId: "capture-1",
                postId: "post-1",
                gameId: 10,
                gameName: "Hollow Knight",
            },
        ]);

        const usages = await loadCapturePostUsages(
            { query } as any,
            [
                capture("capture-1", "owner"),
                capture("capture-2", "owner"),
                capture("capture-3", "other"),
            ],
            "owner",
        );

        expect(query).toHaveBeenCalledTimes(1);
        const [sql, params] = query.mock.calls[0] as unknown as [
            string,
            unknown[],
        ];
        expect(sql).toContain("post_capture");
        expect(sql).toContain("deletedAt IS NULL");
        expect(sql).toContain("p.profileUserId = ?");
        expect(params).toEqual([["capture-1", "capture-2"], "owner"]);
        expect(usages.get("capture-1")).toEqual([
            { postId: "post-2", gameId: 20, gameName: "Celeste" },
            { postId: "post-1", gameId: 10, gameName: "Hollow Knight" },
        ]);
        expect(usages.get("capture-2")).toEqual([]);
        expect(usages.has("capture-3")).toBe(false);
    });

    test("does not query when the viewer owns none of the captures", async () => {
        const query = jest.fn(async () => []);
        const usages = await loadCapturePostUsages(
            { query } as any,
            [capture("capture-1", "owner")],
            "viewer",
        );
        expect(query).not.toHaveBeenCalled();
        expect(usages.size).toBe(0);

        const anonymous = await loadCapturePostUsages(
            { query } as any,
            [capture("capture-1", "owner")],
            undefined,
        );
        expect(query).not.toHaveBeenCalled();
        expect(anonymous.size).toBe(0);
    });
});
