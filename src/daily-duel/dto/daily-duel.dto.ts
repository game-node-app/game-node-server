import {
    IsBoolean,
    IsIn,
    IsInt,
    IsOptional,
    Max,
    Min,
    ValidateIf,
} from "class-validator";
import { ApiProperty } from "@nestjs/swagger";
import { DailyStatus } from "../../daily/daily.constants";
import { DailyPlayStateDto } from "../../daily/dto/daily-response.dto";
import type { DuelStatus } from "../../duel/duel-lifecycle";
import { DAILY_DUEL_MODES } from "../daily-duel-rules";
import type { DailyDuelMode, DailyDuelReason } from "../daily-duel-rules";

export class DailyDuelCreateRequestDto {
    @ApiProperty({ enum: DAILY_DUEL_MODES })
    @IsIn(DAILY_DUEL_MODES)
    mode: DailyDuelMode;
}

export class DailyDuelGuessRequestDto {
    /** The game being played, so a late request can't count on the next one. */
    @IsInt()
    @Min(0)
    @Max(4)
    round: number;

    /** The guessed game, or `null` to skip. Ignored with `hint`. */
    @ApiProperty({ type: "integer", nullable: true, required: false })
    @ValidateIf((dto) => !dto.hint && dto.gameId !== null)
    @IsInt()
    @Min(1)
    gameId?: number | null;

    /** Specs only: reveals a column at the cost of an attempt. */
    @IsOptional()
    @IsBoolean()
    hint?: boolean;
}

export class DailyDuelOpponentDto {
    userId: string;
    ready: boolean;
    /** How each game they finished ended, in order. */
    @ApiProperty({ enum: DailyStatus, isArray: true })
    results: DailyStatus[];
    /** Set while they are away from a running match. */
    forfeitAt: string | null;
}

export class DailyDuelDto {
    id: string;
    @ApiProperty({ enum: DAILY_DUEL_MODES })
    mode: DailyDuelMode;
    status: DuelStatus;
    /** To read the other times against, whatever the device clock says. */
    serverTime: string;
    isHost: boolean;
    joined: boolean;
    ready: boolean;
    opponent: DailyDuelOpponentDto | null;
    /** The viewer isn't in the match and may join it. */
    open: boolean;
    hostId: string;
    expiresAt: string | null;
    startsAt: string | null;
    endsAt: string | null;
    /** Games in the match. */
    total: number;
    /** The viewer's games so far, the last one being played; all of them once over. */
    rounds: DailyPlayStateDto[];
    winnerId: string | null;
    reason: DailyDuelReason | null;
}

export class DailyDuelHistoryItemDto {
    id: string;
    @ApiProperty({ enum: DAILY_DUEL_MODES })
    mode: DailyDuelMode;
    opponentId: string;
    /** Null on a draw. */
    winnerId: string | null;
    reason: DailyDuelReason;
    solved: number;
    opponentSolved: number;
    finishedAt: string;
}
