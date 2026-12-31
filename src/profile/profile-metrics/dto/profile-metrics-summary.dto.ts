import { Period } from "../../../utils/period";

/**
 * Periods accepted by the summary. Windows are rolling (the last 7, 30 or 365
 * days up to now), so a card shared on a Monday is not empty.
 */
export type ProfileMetricsSummaryPeriod =
    | Period.WEEK
    | Period.MONTH
    | Period.YEAR;

export class ProfileMetricsSummaryGameDto {
    gameId: number;
    /** Playtime in the window, summed over every source and platform. */
    totalPlaytimeSeconds: number;
}

export class ProfileMetricsSummaryNamedTotalDto {
    id: number;
    name: string;
    totalPlaytimeSeconds: number;
}

export class ProfileMetricsSummaryWindowDto {
    totalPlaytimeSeconds: number;
    /** @deprecated Always 0: the server no longer estimates playtime. Kept for older clients. */
    estimatedPlaytimeSeconds: number;
    /** Distinct games with playtime in the window. */
    totalGames: number;
}

/**
 * Playtime figures come from observed cumulative totals. Increments are
 * attributed to the observation that ended them; a game's first observation
 * counts only when all of it was played in the window. Values are not exact
 * play sessions or dates.
 */
export class ProfileMetricsSummaryResponseDto {
    period: ProfileMetricsSummaryPeriod;
    current: ProfileMetricsSummaryWindowDto;
    /**
     * The window of the same length that ends where the current one starts.
     */
    previous: ProfileMetricsSummaryWindowDto;
    /** The five most played games of the current window, most played first. */
    topGames: ProfileMetricsSummaryGameDto[];
    /**
     * Every game with playtime in the current window, most played first.
     * `topGames` is its first five.
     */
    playedGames: ProfileMetricsSummaryGameDto[];
    /**
     * Genre with the most playtime. A game counts fully toward each of its
     * genres. `null` when nothing was played or the games have no genre.
     */
    topGenre: ProfileMetricsSummaryNamedTotalDto | null;
    topPlatform: ProfileMetricsSummaryNamedTotalDto | null;
    playedInPeriod: number;
    finishedInPeriod: number;
    reviewedInPeriod: number;
}
