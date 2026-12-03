import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { TimeToBeatController } from "./time-to-beat.controller";
import { TimeToBeatService } from "./time-to-beat.service";
import { IgdbSyncModule } from "../../sync/igdb/igdb-sync.module";
import { GameTimeToBeat } from "../../guild/entities/game-time-to-beat.entity";
import { Game } from "../../game/game-repository/entities/game.entity";

@Module({
    imports: [
        IgdbSyncModule,
        TypeOrmModule.forFeature([GameTimeToBeat, Game]),
    ],
    controllers: [TimeToBeatController],
    providers: [TimeToBeatService],
})
export class TimeToBeatModule {}
