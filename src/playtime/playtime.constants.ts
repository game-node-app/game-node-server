export enum UserPlaytimeSource {
    STEAM = "steam",
    PSN = "psn",
    XBOX = "xbox",
    EPICGAMES = "epicgames",
    GOG = "gog",
    BATTLENET = "battlenet",
    EMULATOR = "emulator",
    NWII = "nwii",
    NWIIU = "nwiiu",
    NSWITCH = "nswitch",
    RETROACHIEVEMENTS = "retroachievements",
    /** Measured by GameNode Desktop itself, for games without a store counter. */
    DESKTOP = "desktop",
}

/**
 * GameNode Desktop and RetroAchievements both measure an emulated game. For one
 * user, game and platform only the source with the larger total has a current row
 * and new history. `PlaytimeService` settles this when it writes, from the stream
 * states, which keep the raw total of both.
 */
export const TWIN_PLAYTIME_SOURCES: Partial<
    Record<UserPlaytimeSource, UserPlaytimeSource>
> = {
    [UserPlaytimeSource.DESKTOP]: UserPlaytimeSource.RETROACHIEVEMENTS,
    [UserPlaytimeSource.RETROACHIEVEMENTS]: UserPlaytimeSource.DESKTOP,
};

export enum PlaytimeFiterPeriod {
    WEEK = "week",
    MONTH = "month",
    YEAR = "year",
    ALL = "all",
}

export const PlaytimeFilterPeriodToMinusDays = {
    [PlaytimeFiterPeriod.WEEK]: 7,
    [PlaytimeFiterPeriod.MONTH]: 30,
    [PlaytimeFiterPeriod.YEAR]: 365,
    [PlaytimeFiterPeriod.ALL]: 365 * 100,
};
