import { Module } from "@nestjs/common";
import { PlaytimeService } from "./playtime.service";
import { DesktopPlaytimeService } from "./desktop-playtime.service";
import { PlaytimeController } from "./playtime.controller";
import { TypeOrmModule } from "@nestjs/typeorm";
import { UserPlaytime } from "./entity/user-playtime.entity";
import { PlaytimeHistoryService } from "./playtime-history.service";
import { UserPlaytimeHistory } from "./entity/user-playtime-history.entity";
import { UserPlaytimeStreamState } from "./entity/user-playtime-stream-state.entity";
import { UserPlaytimeStreamAlias } from "./entity/user-playtime-stream-alias.entity";
import { GameRepositoryModule } from "../game/game-repository/game-repository.module";
import { TimeToBeatModule } from "./time-to-beat/time-to-beat.module";
import { LibrariesModule } from "../libraries/libraries.module";
import { GuildQueueModule } from "../guild/guild-queue/guild-queue.module";

@Module({
    imports: [
        TypeOrmModule.forFeature([
            UserPlaytime,
            UserPlaytimeHistory,
            UserPlaytimeStreamState,
            UserPlaytimeStreamAlias,
        ]),
        GameRepositoryModule,
        TimeToBeatModule,
        LibrariesModule,
        GuildQueueModule,
    ],
    providers: [
        PlaytimeService,
        PlaytimeHistoryService,
        DesktopPlaytimeService,
    ],
    controllers: [PlaytimeController],
    exports: [PlaytimeService, PlaytimeHistoryService],
})
export class PlaytimeModule {}
