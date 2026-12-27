import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DailyCardsController } from "./daily-cards.controller";
import { DailyCardsService } from "./daily-cards.service";
import { DailyCardPlay } from "./entity/daily-card-play.entity";
import { DailyCardVote } from "./entity/daily-card-vote.entity";

@Module({
    imports: [TypeOrmModule.forFeature([DailyCardPlay, DailyCardVote])],
    providers: [DailyCardsService],
    controllers: [DailyCardsController],
})
export class DailyCardsModule {}
