export interface Achievement {
    name: string;
    defaultvalue: number;
    displayName: string;
    hidden: number;
    description?: string;
    icon: string;
    icongray: string;
}

export interface GameStatsResponse {
    // Some games simply don't return this, or only expose `stats` without `achievements`.
    availableGameStats?: {
        achievements?: Achievement[];
        stats?: unknown[];
    };
}

/** One `IPublishedFileService/GetUserFiles` item, screenshot fields only. */
export interface SteamPublishedFile {
    publishedfileid: string;
    consumer_appid: number;
    file_url: string;
    preview_url?: string;
    time_created: number;
    title?: string;
    /** 0 = public. */
    visibility: number;
    image_width?: number;
    image_height?: number;
    file_size?: string;
    spoiler_tag?: boolean;
}

export interface SteamPublishedFilesResponse {
    total: number;
    items: SteamPublishedFile[];
}
