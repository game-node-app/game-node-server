import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { GameExternalGame } from "./entity/game-external-game.entity";
import { ExternalGameService } from "./external-game.service";
import { UnmappedExternalGame } from "./entity/unmapped-external-game.entity";
import { UnmappedExternalGameOwner } from "./entity/unmapped-external-game-owner.entity";
import { ExternalGameController } from "./external-game.controller";
import { ExternalGameMappingsService } from "./external-game-mappings.service";
import { PsnExtraMappings } from "./entity/psn-extra-mappings.entity";
import { SearchModule } from "../../search/search.module";
import { UnmappedMatchingService } from "./unmapped-matching.service";

@Module({
    imports: [
        TypeOrmModule.forFeature([
            GameExternalGame,
            UnmappedExternalGame,
            UnmappedExternalGameOwner,
            PsnExtraMappings,
        ]),
        SearchModule,
    ],
    controllers: [ExternalGameController],
    providers: [
        ExternalGameService,
        ExternalGameMappingsService,
        UnmappedMatchingService,
    ],
    exports: [
        ExternalGameService,
        ExternalGameMappingsService,
        UnmappedMatchingService,
    ],
})
export class ExternalGameModule {}
