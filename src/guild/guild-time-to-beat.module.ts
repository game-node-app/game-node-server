import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { IgdbSyncModule } from "../sync/igdb/igdb-sync.module";
import { GameTimeToBeat } from "./entities/game-time-to-beat.entity";
import { GuildTimeToBeatService } from "./guild-time-to-beat.service";

@Module({
    imports: [IgdbSyncModule, TypeOrmModule.forFeature([GameTimeToBeat])],
    providers: [GuildTimeToBeatService],
    exports: [GuildTimeToBeatService],
})
export class GuildTimeToBeatModule {}
