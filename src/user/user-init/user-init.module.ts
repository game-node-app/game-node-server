import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { UserInitService } from "./user-init.service";
import { LibrariesModule } from "../../libraries/libraries.module";
import { ProfileModule } from "../../profile/profile.module";
import { LevelModule } from "../../level/level.module";
import { UserOnboarding } from "../../onboarding/entities/user-onboarding.entity";

@Module({
    exports: [UserInitService],
    imports: [
        LibrariesModule,
        ProfileModule,
        LevelModule,
        TypeOrmModule.forFeature([UserOnboarding]),
    ],
    providers: [UserInitService],
})
export class UserInitModule {}
