import { IsInt, Min } from "class-validator";

export class DailyCardPlayRequestDto {
    @IsInt()
    @Min(1)
    cardId: number;
}

export class DailyCardVoteRequestDto {
    @IsInt()
    @Min(1)
    winnerId: number;
    @IsInt()
    @Min(1)
    loserId: number;
}

export class DailyCardDto {
    id: number;
    en: string;
    pt: string;
    /** Prompts only: the game whose art backs the card, when it names a franchise. */
    gameId?: number;
}

export class DailyCardResultDto {
    card: DailyCardDto;
    /** How many players put this card on the table. */
    players: number;
    wins: number;
    duels: number;
    /** A few of those players, to credit them. */
    userIds: string[];
}

export class DailyCardsYesterdayDto {
    prompt: DailyCardDto;
    playedCard: DailyCardDto | null;
    /** The next duel to judge; `null` when there is none left or the voter is done. */
    pair: DailyCardDto[] | null;
    votesLeft: number;
    /** Current standings, hidden while there is still a duel to judge. */
    results: DailyCardResultDto[] | null;
}

export class DailyCardsResponseDto {
    date: string;
    nextResetAt: string;
    prompt: DailyCardDto;
    /** Empty for guests. */
    hand: DailyCardDto[];
    playedCard: DailyCardDto | null;
    yesterday: DailyCardsYesterdayDto;
}
