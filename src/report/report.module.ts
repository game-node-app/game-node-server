import { Module } from "@nestjs/common";
import { ReportService } from "./report.service";
import { ReportController } from "./report.controller";
import { CaptureReportController } from "./capture-report.controller";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Report } from "./entity/report.entity";
import { ReviewsModule } from "../reviews/reviews.module";
import { CommentModule } from "../comment/comment.module";
import { PostsModule } from "../posts/posts.module";
import { CapturesModule } from "../captures/captures.module";
import { ProfileModule } from "../profile/profile.module";

@Module({
    imports: [
        TypeOrmModule.forFeature([Report]),
        ReviewsModule,
        CommentModule,
        PostsModule,
        CapturesModule,
        ProfileModule,
    ],
    providers: [ReportService],
    controllers: [ReportController, CaptureReportController],
    exports: [ReportService],
})
export class ReportModule {}
