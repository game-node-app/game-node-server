import { IsISO8601, Matches } from "class-validator";
import { Game } from "../entities/game.entity";

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class GameReleaseCalendarRequestDto {
    /** First day, as YYYY-MM-DD. */
    @IsISO8601({ strict: true })
    @Matches(DAY_PATTERN)
    from: string;
    /** Last day (inclusive), as YYYY-MM-DD. */
    @IsISO8601({ strict: true })
    @Matches(DAY_PATTERN)
    to: string;
}

export class GameReleaseCalendarDayDto {
    /** YYYY-MM-DD */
    date: string;
    /** Every release of the day, not only the ones in `games`. */
    count: number;
    /** The day's first releases, in the order of the `upcoming` collection. */
    games: Game[];
}

export class GameReleaseCalendarResponseDto {
    /** Only days with releases, in ascending order. */
    days: GameReleaseCalendarDayDto[];
}
