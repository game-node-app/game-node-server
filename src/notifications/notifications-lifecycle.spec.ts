import {
    lockNotificationRoot,
    NOTIFICATION_ELIGIBILITY_SQL,
} from "./notifications-lifecycle.service";

describe("lockNotificationRoot for obtained_game_achievement activities", () => {
    const activityRow = {
        id: "act-1",
        profileUserId: "owner-1",
        type: "OBTAINED_GAME_ACHIEVEMENT",
        postId: null,
        reviewId: null,
        collectionId: null,
        collectionEntryId: null,
        userFollowId: null,
        obtainedGameAchievementActivityId: 42,
        obtainedAchievementId: null,
    };

    const makeManager = (ogaRows: unknown[]) => ({
        query: jest
            .fn()
            .mockResolvedValueOnce([activityRow])
            .mockResolvedValueOnce(ogaRows)
            .mockResolvedValueOnce([activityRow]),
    });

    it("returns null when the viewer cannot see the owner's library", async () => {
        const manager = makeManager([
            { id: 42, profileUserId: "owner-1", gameId: 777 },
        ]);
        const libraryAccess = {
            hiddenGameIdsForViewer: jest.fn().mockResolvedValue(null),
        };

        const root = await lockNotificationRoot(
            manager as any,
            "activity",
            "act-1",
            { viewerId: "stranger-1", libraryAccess: libraryAccess as any },
        );

        expect(root).toBeNull();
        expect(libraryAccess.hiddenGameIdsForViewer).toHaveBeenCalledWith(
            "stranger-1",
            "owner-1",
        );
    });

    it("returns null when the achievement's game is hidden from the viewer", async () => {
        const manager = makeManager([
            { id: 42, profileUserId: "owner-1", gameId: 777 },
        ]);
        const libraryAccess = {
            hiddenGameIdsForViewer: jest.fn().mockResolvedValue([777]),
        };

        const root = await lockNotificationRoot(
            manager as any,
            "activity",
            "act-1",
            { viewerId: "stranger-1", libraryAccess: libraryAccess as any },
        );

        expect(root).toBeNull();
    });

    it("returns the locked activity with gameId when visible to the viewer", async () => {
        const manager = makeManager([
            { id: 42, profileUserId: "owner-1", gameId: 777 },
        ]);
        const libraryAccess = {
            hiddenGameIdsForViewer: jest.fn().mockResolvedValue([999]),
        };

        const root = await lockNotificationRoot(
            manager as any,
            "activity",
            "act-1",
            { viewerId: "follower-1", libraryAccess: libraryAccess as any },
        );

        expect(root).toMatchObject({ id: "act-1", gameId: 777 });
    });

    it("returns null when the underlying obtained_game_achievement_activity row is missing", async () => {
        const manager = makeManager([]);
        const libraryAccess = {
            hiddenGameIdsForViewer: jest.fn().mockResolvedValue([]),
        };

        const root = await lockNotificationRoot(
            manager as any,
            "activity",
            "act-1",
            { viewerId: "owner-1", libraryAccess: libraryAccess as any },
        );

        expect(root).toBeNull();
        expect(libraryAccess.hiddenGameIdsForViewer).not.toHaveBeenCalled();
    });

    it("gates obtainedGameAchievementActivityId in NOTIFICATION_ELIGIBILITY_SQL", () => {
        expect(NOTIFICATION_ELIGIBILITY_SQL).toContain(
            "a.obtainedGameAchievementActivityId IS NULL",
        );
        expect(NOTIFICATION_ELIGIBILITY_SQL).toContain(
            "obtained_game_achievement_activity",
        );
        expect(NOTIFICATION_ELIGIBILITY_SQL).toContain(
            "lv_oga.profileUserId = inbox.recipientUserId",
        );
    });
});
