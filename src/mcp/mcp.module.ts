import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AchievementsModule } from "../achievements/achievements.module";
import { ActivitiesFeedModule } from "../activities/activities-feed/activities-feed.module";
import { ActivitiesRepositoryModule } from "../activities/activities-repository/activities-repository.module";
import { AwardsModule } from "../awards/awards.module";
import { BillingModule } from "../billing/billing.module";
import { BlogPostModule } from "../blog/blog-post/blog-post.module";
import { CollectionsModule } from "../collections/collections.module";
import { CollectionsEntriesModule } from "../collections/collections-entries/collections-entries.module";
import { CommentModule } from "../comment/comment.module";
import { ConnectionsModule } from "../connection/connections.module";
import { DailyModule } from "../daily/daily.module";
import { FollowModule } from "../follow/follow.module";
import { GameCoverModule } from "../game/game-cover/game-cover.module";
import { GameRepositoryModule } from "../game/game-repository/game-repository.module";
import { ExternalGameModule } from "../game/external-game/external-game.module";
import { EXTERNAL_GAME_MAPPING_QUEUE } from "../game/external-game/external-game-mapping.constants";
import { GuildModule } from "../guild/guild.module";
import { ImporterModule } from "../importer/importer.module";
import { LevelModule } from "../level/level.module";
import { LibrariesModule } from "../libraries/libraries.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { PlaytimeModule } from "../playtime/playtime.module";
import { PostsModule } from "../posts/posts.module";
import { PreferredPlatformModule } from "../preferred-platform/preferred-platform.module";
import { ProfileModule } from "../profile/profile.module";
import { RecapModule } from "../recap/recap.module";
import { RecommendationModule } from "../recommendation/recommendation.module";
import { ReportModule } from "../report/report.module";
import { ReviewsModule } from "../reviews/reviews.module";
import { SearchModule } from "../search/search.module";
import { StatisticsModule } from "../statistics/statistics.module";
import { McpController } from "./mcp.controller";
import { McpAuditLog } from "./entities/mcp-audit-log.entity";
import { MCP_TOOL_PROVIDERS } from "./mcp-registry";
import type { McpToolsProvider } from "./mcp-registry";
import { BlogTools } from "./tools/blog.tools";
import { ContentAdminTools } from "./tools/content-admin.tools";
import { CoreTools } from "./tools/core.tools";
import { EngagementTools } from "./tools/engagement.tools";
import { LibraryTools } from "./tools/library.tools";
import { ModerationTools } from "./tools/moderation.tools";
import { ProfileSocialTools } from "./tools/profile-social.tools";

@Module({
    imports: [
        TypeOrmModule.forFeature([McpAuditLog]),
        BullModule.registerQueue({ name: EXTERNAL_GAME_MAPPING_QUEUE }),
        SearchModule,
        GameRepositoryModule,
        CollectionsModule,
        CollectionsEntriesModule,
        ReviewsModule,
        PostsModule,
        ExternalGameModule,
        ProfileModule,
        LevelModule,
        BillingModule,
        LibrariesModule,
        FollowModule,
        ActivitiesFeedModule,
        ActivitiesRepositoryModule,
        CommentModule,
        StatisticsModule,
        ReportModule,
        NotificationsModule,
        ImporterModule,
        ConnectionsModule,
        PlaytimeModule,
        GameCoverModule,
        PreferredPlatformModule,
        RecommendationModule,
        GuildModule,
        DailyModule,
        AwardsModule,
        RecapModule,
        AchievementsModule,
        BlogPostModule,
    ],
    controllers: [McpController],
    providers: [
        CoreTools,
        ProfileSocialTools,
        LibraryTools,
        EngagementTools,
        ModerationTools,
        ContentAdminTools,
        BlogTools,
        {
            provide: MCP_TOOL_PROVIDERS,
            useFactory: (...providers: McpToolsProvider[]) => providers,
            inject: [
                CoreTools,
                ProfileSocialTools,
                LibraryTools,
                EngagementTools,
                ModerationTools,
                ContentAdminTools,
                BlogTools,
            ],
        },
    ],
})
export class McpModule {}
