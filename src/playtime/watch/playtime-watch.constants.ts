import type { PlayerSyncOwner } from "../../sync/player-data/player-sync-state.service";
import type { EConnectionType } from "../../connection/connections.constants";
import { UserPlaytimeSource } from "../playtime.constants";

export const PLAYTIME_WATCH_QUEUE_NAME = "playtime-watch-queue";
export const PLAYTIME_WATCH_QUEUE_JOB_NAME = "playtime-watch-queue-job";

export interface PlaytimeWatchJob {
    userId: string;
    owner?: PlayerSyncOwner;
    /** A playtime source, or the connection type on capability-aware full refreshes. */
    source: UserPlaytimeSource | EConnectionType;
}

export type PlaytimeWatchJobProgress = {
    gameName?: string;
    totalPlaytimeSeconds?: number;
    totalUpdatedGames?: number;
    platform?: string;
    error?: string;
};
