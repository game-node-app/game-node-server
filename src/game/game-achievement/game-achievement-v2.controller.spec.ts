import { GameAchievementV2Controller } from "./game-achievement-v2.controller";

describe("GameAchievementV2Controller public game catalog", () => {
    const makeResponse = () => ({ setHeader: jest.fn() }) as any;
    const makeController = (result: { groups: any[]; complete: boolean }) =>
        new GameAchievementV2Controller(
            {
                findAllByGameIdForRead: jest.fn().mockResolvedValue(result),
            } as any,
            {} as any,
            {} as any,
            {} as any,
        );

    it("edge-caches complete catalogs", async () => {
        const groups = [{ source: 1, achievements: [{ externalId: "a" }] }];
        const controller = makeController({ groups, complete: true });
        const res = makeResponse();
        await expect(controller.findAllByGameId(7, res)).resolves.toBe(groups);
        expect(res.setHeader).toHaveBeenCalledWith(
            "Cache-Control",
            "public, max-age=300, stale-while-revalidate=3600",
        );
    });

    it("never edge-caches a partial catalog while warming", async () => {
        const controller = makeController({ groups: [], complete: false });
        const res = makeResponse();
        await expect(controller.findAllByGameId(7, res)).resolves.toEqual([]);
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    });
});
