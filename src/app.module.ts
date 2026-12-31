import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module";
import * as process from "process";
import { TypeOrmModule } from "@nestjs/typeorm";
import { CacheModule } from "@nestjs/cache-manager";
import { ScheduleModule } from "@nestjs/schedule";
import { BullModule } from "@nestjs/bullmq";
import { StatisticsModule } from "./statistics/statistics.module";
import { ActivitiesFeedModule } from "./activities/activities-feed/activities-feed.module";
import { seconds, ThrottlerModule } from "@nestjs/throttler";
import { AppThrottlerGuard } from "./utils/app-throttler.guard";
import { clientIp } from "./utils/client-ip";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerStorageRedisService } from "nestjs-throttler-storage-redis";
import { LevelModule } from "./level/level.module";
import { HealthModule } from "./health/health.module";
import { AchievementsModule } from "./achievements/achievements.module";
import { FollowModule } from "./follow/follow.module";
import { IgdbSyncModule } from "./sync/igdb/igdb-sync.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { SteamSyncModule } from "./sync/steam/steam-sync.module";
import { CommentModule } from "./comment/comment.module";
import { ImporterWatchModule } from "./importer/importer-watch/importer-watch.module";
import { ReportModule } from "./report/report.module";
import { ProfileMetricsModule } from "./profile/profile-metrics/profile-metrics.module";
import { RecommendationModule } from "./recommendation/recommendation.module";
import { GameFilterModule } from "./game/game-filter/game-filter.module";
import { PsnSyncModule } from "./sync/psn/psn-sync.module";
import { PlaytimeWatchModule } from "./playtime/watch/playtime-watch.module";
import { PostsFeedModule } from "./posts/posts-feed/posts-feed.module";
import { UploadModule } from "./upload/upload.module";
import { BlogPostModule } from "./blog/blog-post/blog-post.module";
import { ExternalGameModule } from "./game/external-game/external-game.module";
import { XboxSyncModule } from "./sync/xbox/xbox-sync.module";
import { RetroAchievementsModule } from "./sync/retroachievements/desktop/retroachievements.module";
import { createKeyv } from "@keyv/redis";
import { GameAchievementModule } from "./game/game-achievement/game-achievement.module";
import { GameCoverModule } from "./game/game-cover/game-cover.module";
import { JournalModule } from "./journal/journal.module";
import { addTransactionalDataSource } from "typeorm-transactional";
import { DataSource } from "typeorm";
import { AwardsModule } from "./awards/awards.module";
import { UserAccountModule } from "./user/user-account/user-account.module";
import { PreferredPlatformModule } from "./preferred-platform/preferred-platform.module";
import { OnboardingModule } from "./onboarding/onboarding.module";
import { LoggerModule } from "nestjs-pino";
import { RecapModule } from "./recap/recap.module";
import { SearchModule } from "./search/search.module";
import { McpModule } from "./mcp/mcp.module";
import { getRedisConfig } from "./utils/getRedisConfig";
import { PlayerDataWorkerModule } from "./sync/player-data/player-data-worker.module";
import { bullmqTelemetry } from "./tracing";
import { DailyModule } from "./daily/daily.module";
import { DailyCardsModule } from "./daily-cards/daily-cards.module";
import { WordSearchDuelModule } from "./word-search-duel/word-search-duel.module";
import { DailyDuelModule } from "./daily-duel/daily-duel.module";
import { BillingModule } from "./billing/billing.module";
import { SupportersModule } from "./supporters/supporters.module";
import { ProfilePresenceModule } from "./profile/profile-presence/profile-presence.module";
import { GuildModule } from "./guild/guild.module";
import { RUNS_BACKGROUND_WORK } from "./utils/app-role";
import {
    API_MAX_SELECT_MS,
    limitSelectTime,
    parseDbPoolSize,
} from "./utils/limit-select-time";
import { TranslationModule } from "./translation/translation.module";
import { CapturesModule } from "./captures/captures.module";
import { FeedModule } from "./feed/feed.module";
import type { MiddlewareConsumer, NestModule } from "@nestjs/common";

/**
 * IMPORTANT: For any package that uses the "ioredis" module internally, make sure to use "forRootAsync".
 * and specify the hostname manually, otherwise it will not pick up in the docker network.
 * See "BullModule.forRootAsync" here for an example.
 */
@Module({
    imports: [
        ConfigModule.forRoot({
            isGlobal: true,
        }),
        // Without ScheduleModule the @Cron/@Interval decorators stay inert.
        ...(RUNS_BACKGROUND_WORK ? [ScheduleModule.forRoot()] : []),
        LoggerModule.forRoot({
            pinoHttp: {
                // Session credentials must not reach stdout or the log store.
                redact: [
                    "req.headers.authorization",
                    "req.headers.cookie",
                    'res.headers["set-cookie"]',
                    'res.headers["set-auth-token"]',
                ],
            },
        }),
        AuthModule,
        HealthModule,
        TypeOrmModule.forRootAsync({
            inject: [ConfigService],
            useFactory: (configService: ConfigService) => {
                const redisConfig = getRedisConfig();
                const isProduction =
                    configService.get<string>("NODE_ENV") === "production";
                const isTypeOrmLoggingEnabled =
                    configService
                        .get<string>("TYPEORM_LOGGING")
                        ?.toLowerCase() === "true";
                const poolSize = parseDbPoolSize(
                    configService.get<string>("DB_POOL_SIZE"),
                );
                return {
                    // Fixes Bigint values being returned as string
                    // https://github.com/typeorm/typeorm/issues/2400#issuecomment-582643862
                    // This will cause issues if you actually use huge numbers (not our case)
                    bigNumberStrings: false,
                    type: "mysql",
                    retryAttempts: 999999,
                    host: process.env.DB_HOST,
                    port: parseInt(process.env.DB_PORT as string) as any,
                    ...(poolSize ? { poolSize } : {}),
                    timezone: "Z",
                    // DATE columns (daily_puzzle.date) stay "YYYY-MM-DD"; as Dates they shift a day west of UTC.
                    dateStrings: ["DATE"],
                    username: process.env.DB_USER,
                    password: process.env.DB_PASS,
                    database: process.env.DB_DATABASE,
                    autoLoadEntities: true,
                    // Never turn this on. Use migrations instead.
                    synchronize: false,
                    // logging:
                    //     !isProduction || isTypeOrmLoggingEnabled
                    //         ? ["error", "query"]
                    //         : false,

                    /**
                     * Allows us to cache select queries using ioredis. Default duration of 1000ms.
                     * https://orkhan.gitbook.io/typeorm/docs/caching
                     */
                    cache: {
                        type: "ioredis",
                        options: {
                            host: redisConfig.host,
                            port: redisConfig.port,
                        },
                        ignoreErrors: true,
                    },
                };
            },
            async dataSourceFactory(options) {
                if (!options) {
                    throw new Error("Invalid datasource config");
                }
                const dataSource = new DataSource(options);
                if (!RUNS_BACKGROUND_WORK) {
                    // The pool only exists after initialize; registering afterwards keeps retries safe.
                    await dataSource.initialize();
                    limitSelectTime(dataSource, API_MAX_SELECT_MS);
                }
                return addTransactionalDataSource(dataSource);
            },
        }),
        CacheModule.registerAsync({
            isGlobal: true,
            inject: [ConfigService],
            useFactory: async () => {
                const url = getRedisConfig("cache").url;

                return {
                    stores: [createKeyv(url)],
                };
            },
        }),
        BullModule.forRootAsync({
            // API instances only enqueue; no queue workers start there.
            extraOptions: { manualRegistration: !RUNS_BACKGROUND_WORK },
            inject: [ConfigService],
            useFactory: async () => {
                const { port, host } = getRedisConfig("bullmq");

                return {
                    telemetry: bullmqTelemetry,
                    connection: {
                        host: host,
                        port: port,
                    },
                    defaultJobOptions: {
                        removeOnComplete: true,
                        removeOnFail: true,
                        attempts: 3,
                    },
                };
            },
        }),
        ThrottlerModule.forRootAsync({
            useFactory: () => {
                const { port, host } = getRedisConfig();
                return {
                    // Applies to every route via APP_GUARD; sensitive routes set a stricter @Throttle.
                    throttlers: [{ limit: 300, ttl: seconds(60) }],
                    getTracker: (req) => clientIp(req as never),
                    storage: new ThrottlerStorageRedisService({
                        host: host,
                        autoResubscribe: true,
                        port: port,
                        reconnectOnError: () => {
                            return true;
                        },
                    }),
                };
            },
        }),
        ActivitiesFeedModule,
        IgdbSyncModule,
        StatisticsModule,
        ProfileMetricsModule,
        LevelModule,
        HealthModule,
        AchievementsModule,
        FollowModule,
        NotificationsModule,
        SteamSyncModule,
        ImporterWatchModule,
        CommentModule,
        ReportModule,
        RecommendationModule,
        PlaytimeWatchModule,
        GameFilterModule,
        PsnSyncModule,
        PostsFeedModule,
        UploadModule,
        BlogPostModule,
        ExternalGameModule,
        XboxSyncModule,
        RetroAchievementsModule,
        GameAchievementModule,
        GameCoverModule,
        JournalModule,
        AwardsModule,
        UserAccountModule,
        PreferredPlatformModule,
        OnboardingModule,
        RecapModule,
        SearchModule,
        PlayerDataWorkerModule,
        McpModule,
        DailyModule,
        DailyCardsModule,
        WordSearchDuelModule,
        DailyDuelModule,
        BillingModule,
        SupportersModule,
        ProfilePresenceModule,
        GuildModule,
        TranslationModule,
        CapturesModule,
        FeedModule,
    ],
    providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
})
export class AppModule implements NestModule {
    configure(consumer: MiddlewareConsumer): void {
        // consumer.apply(LoggerMiddleware).forRoutes("*");
    }
}
