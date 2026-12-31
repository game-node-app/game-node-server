import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DailyModule } from "../daily/daily.module";
import { DailyDuel } from "./entity/daily-duel.entity";
import { DailyDuelController } from "./daily-duel.controller";
import { DailyDuelService } from "./daily-duel.service";

@Module({
    imports: [TypeOrmModule.forFeature([DailyDuel]), DailyModule],
    providers: [DailyDuelService],
    controllers: [DailyDuelController],
})
export class DailyDuelModule {}
