import { Module } from "@nestjs/common";
import { TimeToBeatModule } from "../playtime/time-to-beat/time-to-beat.module";
import { GuildTimeToBeatService } from "./guild-time-to-beat.service";

@Module({
    imports: [TimeToBeatModule],
    providers: [GuildTimeToBeatService],
    exports: [GuildTimeToBeatService],
})
export class GuildTimeToBeatModule {}
