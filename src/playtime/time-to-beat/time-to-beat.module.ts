import { Module } from "@nestjs/common";
import { TimeToBeatController } from "./time-to-beat.controller";
import { TimeToBeatService } from "./time-to-beat.service";
import { GuildTimeToBeatModule } from "../../guild/guild-time-to-beat.module";

@Module({
    imports: [GuildTimeToBeatModule],
    controllers: [TimeToBeatController],
    providers: [TimeToBeatService],
})
export class TimeToBeatModule {}
