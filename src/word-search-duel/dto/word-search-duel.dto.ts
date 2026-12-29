import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsIn,
    IsInt,
    IsOptional,
    Max,
    Min,
} from "class-validator";
import { DUEL_CARDS } from "../duel-rules";
import type { DuelCard, DuelReason, DuelStatus } from "../duel-rules";
import { DUEL_DIFFICULTIES, DUEL_SIZES } from "../duel-board";
import type { DuelDifficulty, DuelLevel, DuelSize } from "../duel-board";

export class WordSearchDuelCreateRequestDto {
    @IsOptional()
    @IsIn(DUEL_SIZES)
    size?: DuelSize;

    @IsOptional()
    @IsIn(DUEL_DIFFICULTIES)
    difficulty?: DuelDifficulty;
}

export class WordSearchDuelSelectRequestDto {
    /** Cell indexes (`row * size + column`) of a straight line. */
    @IsArray()
    @ArrayMinSize(4)
    @ArrayMaxSize(12)
    @IsInt({ each: true })
    @Min(0, { each: true })
    @Max(143, { each: true })
    path: number[];
}

export class WordSearchDuelCardRequestDto {
    @IsIn(DUEL_CARDS)
    card: DuelCard;
}

export class WordSearchDuelOpponentDto {
    userId: string;
    ready: boolean;
    found: number;
    cards: number;
    /** Set while they are away from a running match. */
    forfeitAt: string | null;
}

export class WordSearchDuelWordDto {
    /** Empty while the title is hidden. */
    name: string;
    length: number;
    done: boolean;
    level?: DuelLevel;
    cells?: number[];
    coverUrl?: string;
    /** The first letter, when a hint revealed it. */
    hint?: string;
    /** The cell it starts on, when a compass lit it. */
    start?: number;
}

export class WordSearchDuelEffectDto {
    card: DuelCard;
    from: string;
    until: string;
    quadrant: number | null;
    reflected: boolean;
}

export class WordSearchDuelDto {
    id: string;
    status: DuelStatus;
    /** To read the other times against, whatever the device clock says. */
    serverTime: string;
    isHost: boolean;
    joined: boolean;
    ready: boolean;
    opponent: WordSearchDuelOpponentDto | null;
    /** The viewer isn't in the match and may join it. */
    open: boolean;
    hostId: string;
    expiresAt: string | null;
    startsAt: string | null;
    endsAt: string | null;
    difficulty: DuelDifficulty;
    /** Side of the grid. */
    size: number;
    theme: string | null;
    rows: string[];
    words: WordSearchDuelWordDto[];
    hand: DuelCard[];
    cooldownUntil: string | null;
    effect: WordSearchDuelEffectDto | null;
    shielded: boolean;
    blockedAt: string | null;
    mirrored: boolean;
    reflectedAt: string | null;
    /** No line is read before this, after wrong ones. */
    penaltyUntil: string | null;
    winnerId: string | null;
    reason: DuelReason | null;
}

export class WordSearchDuelHistoryItemDto {
    id: string;
    opponentId: string;
    /** Null on a draw. */
    winnerId: string | null;
    reason: DuelReason;
    found: number;
    opponentFound: number;
    theme: string | null;
    finishedAt: string;
}
