import { Module } from "@nestjs/common";
import { CapturesModule } from "../captures/captures.module";
import { PostsModule } from "../posts/posts.module";
import { FeedController } from "./feed.controller";
import { FeedService } from "./feed.service";

@Module({
    imports: [PostsModule, CapturesModule],
    providers: [FeedService],
    controllers: [FeedController],
})
export class FeedModule {}
