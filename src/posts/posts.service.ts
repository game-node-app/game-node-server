import { Injectable, Logger, Optional } from "@nestjs/common";
import { UploadPostImageResponseDto } from "./dto/upload-post-image.dto";
import type { EntityManager, FindManyOptions, FindOneOptions } from "typeorm";
import { Post } from "./entity/post.entity";
import { CreatePostDto } from "./dto/create-post.dto";
import { PostsRepository } from "./posts.repository";
import { GetPostsRequestDto } from "./dto/get-posts.dto";
import { UploadService } from "../upload/upload.service";
import { ActivitiesQueueService } from "../activities/activities-queue/activities-queue.service";
import { ActivityType } from "../activities/activities-queue/activities-queue.constants";
import { NotificationsLifecycleService } from "../notifications/notifications-lifecycle.service";
import { GuildQueueService } from "../guild/guild-queue/guild-queue.service";
import { StatisticsSourceType } from "../statistics/statistics.constants";
import {
    deactivateStatisticsContent,
    createStatisticsTarget,
} from "../statistics/statistics-target.repository";
import { ContentTranslationQueueService } from "../translation/content-translation-queue.service";
import { ContentTranslationSourceType } from "../translation/translation.registry";

@Injectable()
export class PostsService {
    private readonly logger = new Logger(PostsService.name);

    constructor(
        private readonly postRepository: PostsRepository,
        private readonly uploadService: UploadService,
        private readonly activitiesQueueService: ActivitiesQueueService,
        private readonly contentTranslationQueue: ContentTranslationQueueService,
        @Optional()
        private readonly notificationsLifecycleService?: NotificationsLifecycleService,
        @Optional()
        private readonly guildQueueService?: GuildQueueService,
    ) {}

    public async findAll(options: FindManyOptions<Post>) {
        return this.postRepository.findAndCount(options);
    }

    public async findAllPaginated(dto: GetPostsRequestDto) {
        return this.postRepository.findAllPaginated(dto);
    }

    public async findOne(options: FindOneOptions<Post>) {
        return this.postRepository.findOne(options);
    }

    public async findOneById(id: string) {
        return this.postRepository.findOneBy({
            id,
        });
    }

    public async findOneByIdOrFail(id: string) {
        return this.postRepository.findOneByOrFail({
            id,
        });
    }

    public async create(userId: string, { content, gameId }: CreatePostDto) {
        const post = this.postRepository.create({
            profileUserId: userId,
            content,
            gameId,
        });

        const createdPost = await this.postRepository.manager.transaction(
            async (manager) => {
                post.statisticsTargetId = await createStatisticsTarget(
                    manager,
                    StatisticsSourceType.POST,
                );
                const created = await manager.getRepository(Post).save(post);
                return created;
            },
        );

        void this.contentTranslationQueue.enqueue(
            ContentTranslationSourceType.POST,
            createdPost.id,
        );

        this.activitiesQueueService.register({
            type: ActivityType.POST,
            profileUserId: userId,
            sourceId: createdPost.id,
        });

        this.guildQueueService?.enqueueEvaluation(userId, "post");

        return createdPost;
    }

    public async uploadPostImage(
        userId: string,
        file: Express.Multer.File,
    ): Promise<UploadPostImageResponseDto> {
        const { fileNameWithExtension } = await this.uploadService.save(
            userId,
            file,
        );

        return {
            filename: fileNameWithExtension,
        };
    }

    public async delete(
        userId: string,
        postId: string,
        manager?: EntityManager,
    ) {
        const exec = async (manager: EntityManager) => {
            const repository = manager.getRepository(Post);
            const post = await repository.findOne({
                where: { profileUserId: userId, id: postId },
                lock: { mode: "pessimistic_write" },
            });
            if (!post) return;
            const result = await manager.softDelete(Post, {
                profileUserId: userId,
                id: postId,
            });
            if (result.affected) {
                await this.notificationsLifecycleService?.invalidateContent(
                    "post",
                    postId,
                    manager,
                );
                await deactivateStatisticsContent(manager, "post", postId);
            }
        };
        if (manager) await exec(manager);
        else await this.postRepository.manager.transaction(exec);
    }
}
