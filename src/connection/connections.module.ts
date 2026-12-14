import { GogSyncModule } from "../sync/gog/gog-sync.module";
import { GogConnectionAuthProvider } from "../sync/gog/gog-connection-auth.provider";
import { AmazonSyncModule } from "../sync/amazon/amazon-sync.module";
import { AmazonConnectionAuthProvider } from "../sync/amazon/amazon-connection-auth.provider";
import { PlayerDataModule } from "../sync/player-data/player-data.module";
import { forwardRef, Module } from "@nestjs/common";
import { ConnectionsService } from "./connections.service";
import { ConnectionsController } from "./connections.controller";
import { TypeOrmModule } from "@nestjs/typeorm";
import { UserConnection } from "./entity/user-connection.entity";
import { UserConnectionCredential } from "./entity/user-connection-credential.entity";
import { SteamSyncModule } from "../sync/steam/steam-sync.module";
import { SteamConnectionAuthProvider } from "../sync/steam/steam-connection-auth.provider";
import { PsnSyncModule } from "../sync/psn/psn-sync.module";
import { RetroAchievementsSyncModule } from "../sync/retroachievements/retroachievements-sync.module";
import { RetroAchievementsSyncService } from "../sync/retroachievements/retroachievements-sync.service";
import { PlaytimeModule } from "../playtime/playtime.module";
import { PlaytimeWatchModule } from "../playtime/watch/playtime-watch.module";
import { XboxSyncModule } from "../sync/xbox/xbox-sync.module";
import { XboxConnectionAuthProvider } from "../sync/xbox/xbox-connection-auth.provider";
import { EpicSyncModule } from "../sync/epic/epic-sync.module";
import { NintendoSyncModule } from "../sync/nintendo/nintendo-sync.module";
import { NintendoConnectionAuthProvider } from "../sync/nintendo/nintendo-connection-auth.provider";
import { EpicConnectionAuthProvider } from "../sync/epic/epic-connection-auth.provider";
import { CollectionsModule } from "../collections/collections.module";
import { ConnectionCredentialCryptoService } from "./connection-credential-crypto.service";
import { ConnectionCredentialService } from "./connection-credential.service";
import { ConnectionAuthStateService } from "./connection-auth-state.service";
import { ConnectionProviderRegistry } from "./connection-provider.registry";
import { EConnectionType } from "./connections.constants";
import { PlayerProviderBudgetModule } from "../sync/player-provider-budget.module";
import { ConnectionProviderModule } from "./connection-provider.module";
import { PsnSyncService } from "../sync/psn/psn-sync.service";
import { ConnectionsSummaryService } from "./connections-summary.service";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { PlayerConnectionSync } from "../sync/player-data/entity/player-connection-sync.entity";
import { ImporterProcessedEntry } from "../importer/entity/importer-processed-entry.entity";
import { ImporterIgnoredEntry } from "../importer/entity/importer-ignored-entry.entity";
import type { OnModuleInit } from "@nestjs/common";

@Module({
    imports: [
        PlayerProviderBudgetModule,
        ConnectionProviderModule,
        PlayerDataModule,
        TypeOrmModule.forFeature([
            UserConnection,
            UserConnectionCredential,
            CollectionEntry,
            PlayerConnectionSync,
            ImporterProcessedEntry,
            ImporterIgnoredEntry,
        ]),
        SteamSyncModule,
        PsnSyncModule,
        RetroAchievementsSyncModule,
        PlaytimeModule,
        XboxSyncModule,
        EpicSyncModule,
        NintendoSyncModule,
        forwardRef(() => GogSyncModule),
        forwardRef(() => AmazonSyncModule),
        forwardRef(() => PlaytimeWatchModule),
        forwardRef(() => CollectionsModule),
    ],
    providers: [
        ConnectionsService,
        ConnectionsSummaryService,
        ConnectionCredentialCryptoService,
        ConnectionCredentialService,
        ConnectionAuthStateService,
    ],
    controllers: [ConnectionsController],
    exports: [
        ConnectionsService,
        ConnectionsSummaryService,
        ConnectionCredentialCryptoService,
        ConnectionCredentialService,
        ConnectionAuthStateService,
        ConnectionProviderModule,
    ],
})
export class ConnectionsModule implements OnModuleInit {
    constructor(
        private readonly registry: ConnectionProviderRegistry,
        private readonly steamAuth: SteamConnectionAuthProvider,
        private readonly xboxAuth: XboxConnectionAuthProvider,
        private readonly epicAuth: EpicConnectionAuthProvider,
        private readonly nintendoAuth: NintendoConnectionAuthProvider,
        private readonly psnSync: PsnSyncService,
        private readonly retroAchievementsSync: RetroAchievementsSyncService,
        private readonly gogAuth: GogConnectionAuthProvider,
        private readonly amazonAuth: AmazonConnectionAuthProvider,
    ) {}

    onModuleInit(): void {
        this.registry.registerAuthStrategy(EConnectionType.GOG, this.gogAuth);
        this.registry.registerAuthStrategy(
            EConnectionType.AMAZON_GAMES,
            this.amazonAuth,
        );
        this.registry.registerAuthStrategy(EConnectionType.PSN, {
            resolvePublicIdentifier: async (identifier) => {
                const user = await this.psnSync.resolveUserInfo(identifier);
                return {
                    sourceUserId: user.userId,
                    sourceUsername: user.username,
                };
            },
        });
        this.registry.registerAuthStrategy(EConnectionType.RETROACHIEVEMENTS, {
            resolvePublicIdentifier: async (identifier) => {
                const user =
                    await this.retroAchievementsSync.resolveUserInfo(
                        identifier,
                    );
                return {
                    sourceUserId: user.userId,
                    sourceUsername: user.username,
                };
            },
        });
        this.registry.registerAuthStrategy(
            EConnectionType.STEAM,
            this.steamAuth,
        );
        this.registry.registerAuthStrategy(EConnectionType.XBOX, this.xboxAuth);
        this.registry.registerAuthStrategy(
            EConnectionType.EPIC_GAMES,
            this.epicAuth,
        );
        this.registry.registerAuthStrategy(
            EConnectionType.NINTENDO,
            this.nintendoAuth,
        );
    }
}
