import { PlayerProviderBudgetModule } from "../player-provider-budget.module";
import { forwardRef, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AmazonSyncService } from "./amazon-sync.service";
import { AmazonSyncAuthService } from "./auth/amazon-sync-auth.service";
import { AmazonConnectionAuthProvider } from "./amazon-connection-auth.provider";
import { UserConnection } from "../../connection/entity/user-connection.entity";
import { ConnectionsModule } from "../../connection/connections.module";

@Module({
    imports: [
        PlayerProviderBudgetModule,
        TypeOrmModule.forFeature([UserConnection]),
        forwardRef(() => ConnectionsModule),
    ],
    providers: [
        AmazonSyncService,
        AmazonSyncAuthService,
        AmazonConnectionAuthProvider,
    ],
    exports: [
        AmazonSyncService,
        AmazonSyncAuthService,
        AmazonConnectionAuthProvider,
    ],
})
export class AmazonSyncModule {}
