import { ActivityType } from "../activities-queue/activities-queue.constants";
import type { ActivityScanRow } from "../activities-repository/activities-repository.service";
import {
    type ActivityLightGroup,
    appendToGroups,
    createDayFormatter,
    summarizeGroup,
} from "./activity-groups.util";

const row = (
    id: string,
    type: ActivityType,
    overrides: Partial<ActivityScanRow> = {},
): ActivityScanRow => ({
    id,
    type,
    profileUserId: "u1",
    createdAtCursor: "2026-01-02 12:00:00.000000",
    gameId: null,
    obtained: 0,
    ...overrides,
});

const build = (rows: ActivityScanRow[], limit = 10, timeZone = "UTC") => {
    const groups: ActivityLightGroup[] = [];
    const day = createDayFormatter(timeZone);
    const taken = rows.map((item) =>
        appendToGroups(groups, item, day(item), limit),
    );
    return { groups, taken };
};
const ids = (groups: ActivityLightGroup[]) =>
    groups.map((group) => group.rows.map((item) => item.id));

describe("activity groups", () => {
    const {
        OBTAINED_GAME_ACHIEVEMENT,
        COLLECTION_ENTRY,
        REVIEW,
        ACHIEVEMENT_UNLOCKED,
    } = ActivityType;

    it("merges consecutive achievements of one person and game", () => {
        const { groups } = build([
            row("a", OBTAINED_GAME_ACHIEVEMENT, { gameId: 1, obtained: 3 }),
            row("b", OBTAINED_GAME_ACHIEVEMENT, { gameId: 1, obtained: 2 }),
            row("c", OBTAINED_GAME_ACHIEVEMENT, { gameId: 2, obtained: 1 }),
        ]);
        expect(ids(groups)).toEqual([["a", "b"], ["c"]]);
        expect(summarizeGroup(groups[0]).totalCount).toBe(5);
    });

    it("never merges reviews or different people", () => {
        const { groups } = build([
            row("a", REVIEW, { gameId: 1 }),
            row("b", REVIEW, { gameId: 1 }),
            row("c", ACHIEVEMENT_UNLOCKED),
            row("d", ACHIEVEMENT_UNLOCKED, { profileUserId: "u2" }),
        ]);
        expect(ids(groups)).toEqual([["a"], ["b"], ["c"], ["d"]]);
    });

    it("splits groups at midnight of the requested time zone", () => {
        const rows = [
            row("a", COLLECTION_ENTRY, {
                createdAtCursor: "2026-01-02 01:00:00.000000",
            }),
            row("b", COLLECTION_ENTRY, {
                createdAtCursor: "2026-01-01 23:00:00.000000",
            }),
        ];
        expect(ids(build(rows).groups)).toEqual([["a"], ["b"]]);
        const local = build(rows, 10, "America/Sao_Paulo").groups;
        expect(ids(local)).toEqual([["a", "b"]]);
        expect(local[0].day).toBe("2026-01-01");
    });

    it("leaves out only the row that opens a group past the limit", () => {
        const { groups, taken } = build(
            [
                row("a", COLLECTION_ENTRY),
                row("b", COLLECTION_ENTRY),
                row("c", REVIEW),
            ],
            1,
        );
        expect(taken).toEqual([true, true, false]);
        expect(ids(groups)).toEqual([["a", "b"]]);
    });

    it("counts each added game once", () => {
        const { groups } = build([
            row("a", COLLECTION_ENTRY, { gameId: 1 }),
            row("b", COLLECTION_ENTRY, { gameId: 1 }),
            row("c", COLLECTION_ENTRY, { gameId: 2 }),
        ]);
        expect(summarizeGroup(groups[0])).toEqual({
            previewIds: ["a", "c"],
            totalCount: 2,
        });
    });
});
