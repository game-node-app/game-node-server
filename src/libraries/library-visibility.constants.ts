export enum LibraryVisibility {
    Public = "public",
    Followers = "followers",
    Private = "private",
}

/** How the viewer is related to the owner of the library. */
export enum LibraryAudience {
    Owner = "owner",
    Follower = "follower",
    Everyone = "everyone",
}

/** Ordered from the least to the most restrictive level. */
export const LIBRARY_VISIBILITY_LEVELS: readonly LibraryVisibility[] = [
    LibraryVisibility.Public,
    LibraryVisibility.Followers,
    LibraryVisibility.Private,
];

/** Levels that are not visible to anonymous or unrelated viewers. */
export const NON_PUBLIC_VISIBILITY_LEVELS: readonly LibraryVisibility[] = [
    LibraryVisibility.Followers,
    LibraryVisibility.Private,
];

/** A viewer sees a level when their audience rank is at least the level's rank. */
export const LIBRARY_VISIBILITY_RANK: Record<LibraryVisibility, number> = {
    [LibraryVisibility.Public]: 0,
    [LibraryVisibility.Followers]: 1,
    [LibraryVisibility.Private]: 2,
};

export const LIBRARY_AUDIENCE_RANK: Record<LibraryAudience, number> = {
    [LibraryAudience.Everyone]: 0,
    [LibraryAudience.Follower]: 1,
    [LibraryAudience.Owner]: 2,
};

export type LibraryAccess = {
    audience: LibraryAudience;
    libraryVisibility: LibraryVisibility;
    canViewLibrary: boolean;
    visibleEntryLevels: LibraryVisibility[];
};

export function audienceSatisfiesLevel(
    audience: LibraryAudience,
    level: LibraryVisibility,
): boolean {
    return LIBRARY_AUDIENCE_RANK[audience] >= LIBRARY_VISIBILITY_RANK[level];
}

/** Entry levels a viewer in this audience may see, from the least to the most restrictive. */
export function levelsSatisfiedByAudience(
    audience: LibraryAudience,
): LibraryVisibility[] {
    return LIBRARY_VISIBILITY_LEVELS.filter((level) =>
        audienceSatisfiesLevel(audience, level),
    );
}

/**
 * Effective visibility: both the library ceiling and the entry level must allow the audience.
 */
export function isEntryVisible(
    audience: LibraryAudience,
    libraryVisibility: LibraryVisibility,
    entryVisibility: LibraryVisibility,
): boolean {
    return (
        audienceSatisfiesLevel(audience, libraryVisibility) &&
        audienceSatisfiesLevel(audience, entryVisibility)
    );
}

/**
 * Entry levels the audience may see for this library, or an empty list when the library itself
 * is hidden.
 */
export function visibleEntryLevels(
    audience: LibraryAudience,
    libraryVisibility: LibraryVisibility,
): LibraryVisibility[] {
    return audienceSatisfiesLevel(audience, libraryVisibility)
        ? levelsSatisfiedByAudience(audience)
        : [];
}

const sqlLevels = (audience: LibraryAudience) =>
    levelsSatisfiedByAudience(audience)
        .map((level) => `'${level}'`)
        .join(", ");

/**
 * SQL predicate for queries that span several owners. Access is relative to the value bound to
 * `viewerParam` (the viewer id, or null for an anonymous viewer). The owner is matched on
 * `entryAlias`.libraryUserId; otherwise the library ceiling comes from `profile` and the entry
 * level from `entryAlias`.visibility, with `followers` checked through `user_follow`.
 */
export function entryVisibilitySql(
    entryAlias = "entry",
    viewerParam = "viewerId",
): string {
    const everyoneLevels = sqlLevels(LibraryAudience.Everyone);
    const followerLevels = sqlLevels(LibraryAudience.Follower);

    return `(
            ${entryAlias}.libraryUserId = :${viewerParam}
            OR EXISTS (
                SELECT 1
                FROM profile lv_profile
                WHERE lv_profile.userId = ${entryAlias}.libraryUserId
                AND (
                    (
                        lv_profile.libraryVisibility IN (${everyoneLevels})
                        AND ${entryAlias}.visibility IN (${everyoneLevels})
                    )
                    OR (
                        lv_profile.libraryVisibility IN (${followerLevels})
                        AND ${entryAlias}.visibility IN (${followerLevels})
                        AND EXISTS (
                            SELECT 1
                            FROM user_follow lv_follow
                            WHERE lv_follow.followerUserId = :${viewerParam}
                            AND lv_follow.followedUserId = ${entryAlias}.libraryUserId
                        )
                    )
                )
            )
        )`;
}

/**
 * Negated SQL visibility predicate for entries already filtered to `NON_PUBLIC_VISIBILITY_LEVELS`.
 * Guards against SQL NULL 3-valued logic when `viewerParam` is null (anonymous viewer).
 */
export function hiddenNonPublicEntrySql(
    entryAlias = "entry",
    viewerParam = "viewerId",
): string {
    const followerLevels = levelsSatisfiedByAudience(LibraryAudience.Follower)
        .map((level) => `'${level}'`)
        .join(", ");
    const followerOnlyLevels = levelsSatisfiedByAudience(
        LibraryAudience.Follower,
    )
        .filter(
            (level) => !audienceSatisfiesLevel(LibraryAudience.Everyone, level),
        )
        .map((level) => `'${level}'`)
        .join(", ");

    return `NOT (
            (:${viewerParam} IS NOT NULL AND ${entryAlias}.libraryUserId = :${viewerParam})
            OR (
                :${viewerParam} IS NOT NULL
                AND ${entryAlias}.visibility IN (${followerOnlyLevels})
                AND EXISTS (
                    SELECT 1
                    FROM profile lv_profile
                    WHERE lv_profile.userId = ${entryAlias}.libraryUserId
                    AND lv_profile.libraryVisibility IN (${followerLevels})
                )
                AND EXISTS (
                    SELECT 1
                    FROM user_follow lv_follow
                    WHERE lv_follow.followerUserId = :${viewerParam}
                    AND lv_follow.followedUserId = ${entryAlias}.libraryUserId
                )
            )
        )`;
}

/**
 * Negated SQL visibility predicate for public entries in libraries already filtered to
 * `NON_PUBLIC_VISIBILITY_LEVELS`. Disjoint from `hiddenNonPublicEntrySql`.
 */
export function hiddenNonPublicLibrarySql(
    profileAlias = "lv_profile",
    viewerParam = "viewerId",
): string {
    const followerOnlyLevels = levelsSatisfiedByAudience(
        LibraryAudience.Follower,
    )
        .filter(
            (level) => !audienceSatisfiesLevel(LibraryAudience.Everyone, level),
        )
        .map((level) => `'${level}'`)
        .join(", ");

    return `NOT (
            (:${viewerParam} IS NOT NULL AND ${profileAlias}.userId = :${viewerParam})
            OR (
                :${viewerParam} IS NOT NULL
                AND ${profileAlias}.libraryVisibility IN (${followerOnlyLevels})
                AND EXISTS (
                    SELECT 1
                    FROM user_follow lv_follow
                    WHERE lv_follow.followerUserId = :${viewerParam}
                    AND lv_follow.followedUserId = ${profileAlias}.userId
                )
            )
        )`;
}

/**
 * SQL predicate for game-scoped library data (such as obtained game achievements) that may not have
 * a `collection_entry` row. Mirrors `LibraryAccessService.hiddenGameIdsForViewer`: the owner always
 * sees it; otherwise the owner's library ceiling must allow the viewer and no `collection_entry`
 * for `(ownerExpr, gameIdExpr)` may hide that game from them.
 */
export function libraryGameVisibilitySql(
    ownerExpr: string,
    gameIdExpr: string,
    viewerParam = "viewerId",
): string {
    const everyoneLevels = sqlLevels(LibraryAudience.Everyone);
    const followerLevels = sqlLevels(LibraryAudience.Follower);

    return `(
            ${ownerExpr} = :${viewerParam}
            OR EXISTS (
                SELECT 1
                FROM profile lv_profile
                WHERE lv_profile.userId = ${ownerExpr}
                AND (
                    (
                        lv_profile.libraryVisibility IN (${everyoneLevels})
                        AND NOT EXISTS (
                            SELECT 1
                            FROM collection_entry lv_entry
                            WHERE lv_entry.libraryUserId = ${ownerExpr}
                            AND lv_entry.gameId = ${gameIdExpr}
                            AND lv_entry.visibility NOT IN (${everyoneLevels})
                        )
                    )
                    OR (
                        lv_profile.libraryVisibility IN (${followerLevels})
                        AND NOT EXISTS (
                            SELECT 1
                            FROM collection_entry lv_entry
                            WHERE lv_entry.libraryUserId = ${ownerExpr}
                            AND lv_entry.gameId = ${gameIdExpr}
                            AND lv_entry.visibility NOT IN (${followerLevels})
                        )
                        AND EXISTS (
                            SELECT 1
                            FROM user_follow lv_follow
                            WHERE lv_follow.followerUserId = :${viewerParam}
                            AND lv_follow.followedUserId = ${ownerExpr}
                        )
                    )
                )
            )
        )`;
}

/** SQL predicate checking viewer access to an activity's `ObtainedGameAchievementActivity`. */
export function obtainedGameAchievementActivityVisibilitySql(
    activityAlias = "activity",
    viewerParam = "viewerId",
): string {
    return `EXISTS (
            SELECT 1
            FROM obtained_game_achievement_activity lv_oga
            INNER JOIN game_external_game lv_eg ON lv_eg.id = lv_oga.externalGameId
            WHERE lv_oga.id = ${activityAlias}.obtainedGameAchievementActivityId
            AND ${libraryGameVisibilitySql("lv_oga.profileUserId", "lv_eg.gameId", viewerParam)}
        )`;
}
