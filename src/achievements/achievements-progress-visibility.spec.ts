import { AchievementsService } from "./achievements.service";

const definition = (id: string, metric: string) => ({
    id,
    metric,
    isHidden: false,
    tiers: [
        { level: 1, threshold: 10 },
        { level: 2, threshold: 50 },
    ],
});

function build(
    canViewLibrary: boolean,
    visibleEntryLevels: string[] = ["public"],
    hiddenGameIds: number[] = [],
) {
    const resolve = jest.fn().mockResolvedValue({
        canViewLibrary,
        visibleEntryLevels,
    });
    const hidden = jest.fn().mockResolvedValue(hiddenGameIds);
    const service = new AchievementsService(
        {
            find: jest.fn().mockResolvedValue([
                {
                    achievementId: "library",
                    tier: 1,
                    createdAt: new Date(),
                },
            ]),
        } as any,
        {} as any,
        {
            find: jest.fn().mockResolvedValue([
                { definitionId: "library", value: 37 },
                { definitionId: "finished", value: 4 },
                { definitionId: "followers", value: 12 },
            ]),
        } as any,
        {
            findEvaluable: jest
                .fn()
                .mockResolvedValue([
                    definition("library", "library_games"),
                    definition("finished", "games_finished"),
                    definition("followers", "followers"),
                ]),
        } as any,
        { resolve, hiddenGameIds: hidden } as any,
    );
    return { service, resolve, hiddenGameIds: hidden };
}

const values = (rows: { achievementId: string; value: number }[]) =>
    Object.fromEntries(rows.map((row) => [row.achievementId, row.value]));

describe("AchievementsService.getProgress library visibility", () => {
    it("hides exact library counts from a viewer who can't see the library", async () => {
        const { service, resolve } = build(false);

        const rows = await service.getProgress("owner", "stranger");

        expect(resolve).toHaveBeenCalledWith("stranger", "owner");
        // Only the obtained tier's threshold, which the public badge already shows.
        expect(values(rows)).toEqual({
            library: 10,
            finished: 0,
            followers: 12,
        });
    });

    it("hides them from anonymous viewers too", async () => {
        const { service } = build(false);

        const rows = await service.getProgress("owner", undefined);

        expect(values(rows).library).toBe(10);
    });

    it("keeps exact counts for viewers who can see every entry", async () => {
        const { service, hiddenGameIds } = build(true, ["public", "followers"]);

        const rows = await service.getProgress("owner", "follower");

        expect(hiddenGameIds).toHaveBeenCalledWith("owner", [
            "public",
            "followers",
        ]);
        expect(values(rows)).toEqual({
            library: 37,
            finished: 4,
            followers: 12,
        });
    });

    it("hides exact counts when some entries are hidden from the viewer", async () => {
        const { service, hiddenGameIds } = build(true, ["public"], [42]);

        const rows = await service.getProgress("owner", "stranger");

        expect(values(rows)).toEqual({
            library: 10,
            finished: 0,
            followers: 12,
        });
        expect(hiddenGameIds).toHaveBeenCalledWith("owner", ["public"]);
    });

    it("keeps exact counts for the owner without resolving access", async () => {
        const { service, resolve, hiddenGameIds } = build(false);

        const rows = await service.getProgress("owner", "owner");

        expect(resolve).not.toHaveBeenCalled();
        expect(hiddenGameIds).not.toHaveBeenCalled();
        expect(values(rows).library).toBe(37);
    });
});
