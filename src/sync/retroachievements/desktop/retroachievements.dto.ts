import { ApiProperty } from "@nestjs/swagger";

export class RetroAchievementsHashedGameDto {
    @ApiProperty({ type: "integer" })
    id: number;
    title: string;
    @ApiProperty({
        type: [String],
        description: "Lowercase MD5 hashes, made with the rules of rcheevos.",
    })
    hashes: string[];
}

export class RetroAchievementsConsoleHashesDto {
    @ApiProperty({ type: [RetroAchievementsHashedGameDto] })
    games: RetroAchievementsHashedGameDto[];
}

export class RetroAchievementsAccountDto {
    @ApiProperty({ description: "Stable id of the RetroAchievements account." })
    id: string;
    name: string;
}

export class RetroAchievementsProgressItemDto {
    id: string;
    name: string;
    @ApiProperty({ type: String, nullable: true })
    description: string | null;
    points: number;
    iconUrl: string;
    @ApiProperty({
        description: "Percentage of the players of the game who have it.",
        minimum: 0,
        maximum: 100,
    })
    globalPercentage: number;
    @ApiProperty({ type: String, format: "date-time", nullable: true })
    unlockedAt: string | null;
}

export class RetroAchievementsGameProgressDto {
    account: RetroAchievementsAccountDto;
    @ApiProperty({
        type: [RetroAchievementsProgressItemDto],
        description: "Empty for a game without achievements.",
    })
    achievements: RetroAchievementsProgressItemDto[];
}
