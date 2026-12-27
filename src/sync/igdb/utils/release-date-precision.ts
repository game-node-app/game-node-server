import { EReleaseDatePrecision } from "../../../game/game-repository/game-repository.constants";

/** Every dated value of IGDB's `date_formats`, most precise first. */
const PRECISION_BY_FORMAT = {
    YYYYMMDD: EReleaseDatePrecision.Day,
    YYYYMM: EReleaseDatePrecision.Month,
    YYYYQ1: EReleaseDatePrecision.Quarter,
    YYYYQ2: EReleaseDatePrecision.Quarter,
    YYYYQ3: EReleaseDatePrecision.Quarter,
    YYYYQ4: EReleaseDatePrecision.Quarter,
    YYYY: EReleaseDatePrecision.Year,
};

/**
 * How exact a raw IGDB game's `first_release_date` is, from the release dates that share it.
 * One platform with an exact day is enough to make the date exact.
 */
export function resolveReleaseDatePrecision(
    game: Record<string, any>,
): EReleaseDatePrecision | null {
    const formats = game.release_dates
        ?.filter((release: any) => release.date === game.first_release_date)
        .map((release: any) => release.date_format?.format);
    const match = Object.entries(PRECISION_BY_FORMAT).find(([format]) =>
        formats?.includes(format),
    );
    return match?.[1] ?? null;
}
