export interface RetroAchievementsProgressEntry {
    gameId: number;
    title: string;
    consoleId: number;
    consoleName: string;
    maxPossible: number;
    numAwarded: number;
    numAwardedHardcore: number;
    lastAwardedAt: Date | null;
}

/** One game of a console, with the hashes of the files that are this game. */
export interface RetroAchievementsHashedGame {
    id: number;
    title: string;
    hashes: string[];
}

export interface RetroAchievementsAchievement {
    id: string;
    title: string;
    description: string | null;
    points: number;
    badgeUrl: string;
    numAwarded: number;
    obtainedAt: Date | null;
}

export interface RetroAchievementsGame {
    gameId: number;
    title: string;
    consoleId: number;
    numDistinctPlayers: number;
    achievements: RetroAchievementsAchievement[];
}

export interface RetroAchievementsGameProgress extends RetroAchievementsGame {
    playtimeSeconds: number;
}
