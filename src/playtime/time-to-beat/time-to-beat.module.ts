import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { IgdbSyncModule } from "../../sync/igdb/igdb-sync.module";
import { GameTimeToBeat } from "../entity/game-time-to-beat.entity";
import { TimeToBeatController } from "./time-to-beat.controller";
import { TimeToBeatService } from "./time-to-beat.service";

@Module({
    imports: [IgdbSyncModule, TypeOrmModule.forFeature([GameTimeToBeat])],
    controllers: [TimeToBeatController],
    providers: [TimeToBeatService],
    exports: [TimeToBeatService],
})
export class TimeToBeatModule {}
