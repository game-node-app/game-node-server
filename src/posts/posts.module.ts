import { forwardRef, Module } from "@nestjs/common";
import { PostsService } from "./posts.service";
import { PostsController } from "./posts.controller";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Post } from "./entity/post.entity";
import { PostCapture } from "./entity/post-capture.entity";
import { PostsRepository } from "./posts.repository";
import { ActivitiesQueueModule } from "../activities/activities-queue/activities-queue.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { GuildQueueModule } from "../guild/guild-queue/guild-queue.module";
import { ContentTranslationQueueModule } from "../translation/content-translation-queue.module";
import { CapturesModule } from "../captures/captures.module";

@Module({
    imports: [
        TypeOrmModule.forFeature([Post, PostCapture]),
        CapturesModule,
        NotificationsModule,
        forwardRef(() => ActivitiesQueueModule),
        GuildQueueModule,
        ContentTranslationQueueModule,
    ],
    providers: [PostsService, PostsRepository],
    controllers: [PostsController],
    exports: [PostsService],
})
export class PostsModule {}
