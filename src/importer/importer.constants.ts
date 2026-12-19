export enum EImporterSource {
    STEAM = "steam",
    PSN = "psn",
    XBOX = "xbox",
    EPIC_GAMES = "epicgames",
    NINTENDO = "nintendo",
    GOG = "gog",
    AMAZON_GAMES = "amazongames",
    RETROACHIEVEMENTS = "retroachievements",
}

export enum EImporterOrderBy {
    PLAYTIME = "playtime",
    LAST_PLAYED = "lastPlayed",
    NAME = "name",
}

export enum EImporterErrorCode {
    LIBRARY_PRIVATE = "LIBRARY_PRIVATE",
    REAUTH_REQUIRED = "REAUTH_REQUIRED",
    PROVIDER_THROTTLED = "PROVIDER_THROTTLED",
    PROVIDER_UNAVAILABLE = "PROVIDER_UNAVAILABLE",
    PROVIDER_SYNC_FAILED = "PROVIDER_SYNC_FAILED",
}
