import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DailyModule } from "../daily/daily.module";
import { WordSearchDuel } from "./entity/word-search-duel.entity";
import { WordSearchDuelController } from "./word-search-duel.controller";
import { WordSearchDuelService } from "./word-search-duel.service";

@Module({
    imports: [TypeOrmModule.forFeature([WordSearchDuel]), DailyModule],
    providers: [WordSearchDuelService],
    controllers: [WordSearchDuelController],
})
export class WordSearchDuelModule {}
