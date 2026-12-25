import { EConnectionType } from "../connection/connections.constants";
import { UserPlaytimeSource } from "./playtime.constants";
import { UserCumulativePlaytimeDto } from "./dto/user-cumulative-playtime.dto";
import { UserPlaytime } from "./entity/user-playtime.entity";
import { countedPlaytimes } from "./counted-playtime";
import { match } from "ts-pattern";

export function connectionToPlaytimeImportSource(
    connectionType: EConnectionType,
) {
    switch (connectionType) {
        case EConnectionType.PSN:
            return UserPlaytimeSource.PSN;
        case EConnectionType.STEAM:
            return UserPlaytimeSource.STEAM;
        case EConnectionType.XBOX:
            return UserPlaytimeSource.XBOX;
        case EConnectionType.EPIC_GAMES:
            return UserPlaytimeSource.EPICGAMES;
        case EConnectionType.GOG:
            return UserPlaytimeSource.GOG;
        case EConnectionType.NINTENDO:
            return UserPlaytimeSource.NSWITCH;
        case EConnectionType.RETROACHIEVEMENTS:
            return UserPlaytimeSource.RETROACHIEVEMENTS;
    }
}

export function playtimeSourceToConnectionType(
    playtimeSource: UserPlaytimeSource,
) {
    return match(playtimeSource)
        .with(UserPlaytimeSource.PSN, () => EConnectionType.PSN)
        .with(UserPlaytimeSource.STEAM, () => EConnectionType.STEAM)
        .with(UserPlaytimeSource.XBOX, () => EConnectionType.XBOX)
        .with(UserPlaytimeSource.EPICGAMES, () => EConnectionType.EPIC_GAMES)
        .with(UserPlaytimeSource.GOG, () => EConnectionType.GOG)
        .with(UserPlaytimeSource.NSWITCH, () => EConnectionType.NINTENDO)
        .with(
            UserPlaytimeSource.RETROACHIEVEMENTS,
            () => EConnectionType.RETROACHIEVEMENTS,
        )
        .otherwise(() => undefined);
}

export const toCumulativePlaytime = (
    userId: string,
    gameId: number,
    userPlaytimes: UserPlaytime[],
): UserCumulativePlaytimeDto => {
    const cumulativePlaytime: UserCumulativePlaytimeDto = {
        profileUserId: userId,
        gameId: gameId,
        recentPlaytimeSeconds: 0,
        totalPlayCount: 0,
        totalPlaytimeSeconds: 0,
        sessionCount: 0,
        lastPlayedDate: undefined,
        firstPlayedDate: undefined,
    };

    if (userPlaytimes == undefined || userPlaytimes.length === 0) {
        return cumulativePlaytime;
    }

    for (const userPlaytime of countedPlaytimes(userPlaytimes)) {
        cumulativePlaytime.recentPlaytimeSeconds +=
            userPlaytime.recentPlaytimeSeconds;
        cumulativePlaytime.totalPlaytimeSeconds +=
            userPlaytime.totalPlaytimeSeconds;
        cumulativePlaytime.totalPlayCount += userPlaytime.totalPlayCount;
        if (
            userPlaytime.firstPlayedDate != undefined &&
            (cumulativePlaytime.firstPlayedDate == undefined ||
                cumulativePlaytime.firstPlayedDate.getTime() <
                    userPlaytime.firstPlayedDate.getTime())
        ) {
            cumulativePlaytime.firstPlayedDate = userPlaytime.firstPlayedDate;
        }

        if (
            userPlaytime.lastPlayedDate != undefined &&
            (cumulativePlaytime.lastPlayedDate == undefined ||
                cumulativePlaytime.lastPlayedDate.getTime() <
                    userPlaytime.lastPlayedDate.getTime())
        ) {
            cumulativePlaytime.lastPlayedDate = userPlaytime.lastPlayedDate;
        }
    }

    return cumulativePlaytime;
};
