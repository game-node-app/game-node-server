import {
    BadRequestException,
    Injectable,
    Logger,
    Optional,
} from "@nestjs/common";
import { In } from "typeorm";
import type { EntityManager, FindManyOptions, FindOneOptions } from "typeorm";
import { Post } from "./entity/post.entity";
import { PostCapture } from "./entity/post-capture.entity";
import { CreatePostDto } from "./dto/create-post.dto";
import { PostsRepository } from "./posts.repository";
import { GetPostsRequestDto } from "./dto/get-posts.dto";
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
import { CapturesService } from "../captures/captures.service";
import { isCaptureAwaitingPost } from "../captures/captures-hydration.util";
import { Capture } from "../captures/entities/capture.entity";
import {
    CaptureProcessingStatus,
    CaptureVisibility,
} from "../captures/captures.constants";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import type { CaptureResponseDto } from "../captures/dto/capture.dto";
import {
    assertNoPostImages,
    hasPostContent,
    validatePostCaptureIds,
} from "./post-captures.util";
import { sanitizeUserHtml } from "../utils/sanitize-user-html";
import { countedPlaytimes } from "../playtime/counted-playtime";

@Injectable()
export class PostsService {
    private readonly logger = new Logger(PostsService.name);

    constructor(
        private readonly postRepository: PostsRepository,
        private readonly activitiesQueueService: ActivitiesQueueService,
        private readonly contentTranslationQueue: ContentTranslationQueueService,
        private readonly capturesService: CapturesService,
        @Optional()
        private readonly notificationsLifecycleService?: NotificationsLifecycleService,
        @Optional()
        private readonly guildQueueService?: GuildQueueService,
    ) {}

    public async findAll(options: FindManyOptions<Post>) {
        return this.postRepository.findAndCount(options);
    }

    public async findAllPaginated(
        dto: GetPostsRequestDto,
        viewerUserId?: string,
        authorIds?: string[],
    ) {
        const [posts, meta] = await this.postRepository.findAllPaginated(
            dto,
            authorIds,
        );
        await this.hydratePostCaptures(posts, viewerUserId);
        return [posts, meta] as [Post[], number];
    }

    public async findOne(options: FindOneOptions<Post>) {
        return this.postRepository.findOne(options);
    }

    public async findOneById(id: string) {
        return this.postRepository.findOneBy({
            id,
        });
    }

    public async findOneByIdOrFail(id: string, viewerUserId?: string) {
        const post = await this.postRepository.findOneByOrFail({
            id,
        });
        await this.hydratePostCaptures([post], viewerUserId);
        return post;
    }

    public async findFollowedUserIds(viewerUserId: string): Promise<string[]> {
        const follows = await this.postRepository.manager
            .getRepository(UserFollow)
            .find({
                where: { followerUserId: viewerUserId },
                select: { followedUserId: true },
            });
        return follows.map((follow) => follow.followedUserId);
    }

    public async create(userId: string, dto: CreatePostDto) {
        const rawContent = dto.content ?? "";
        assertNoPostImages(rawContent);
        const content = sanitizeUserHtml(rawContent);
        const { gameId, makeCapturesPublic } = dto;
        const captureIds = validatePostCaptureIds(dto.captureIds);
        if (!hasPostContent(content, captureIds.length)) {
            throw new BadRequestException(
                "Post must include visible text or at least one capture.",
            );
        }
        const post = this.postRepository.create({
            profileUserId: userId,
            content,
            gameId,
        });

        const createdPost = await this.postRepository.manager.transaction(
            async (manager) => {
                const linkedCaptures =
                    captureIds.length > 0
                        ? await this.resolvePostCapturesForSave(
                              manager,
                              userId,
                              captureIds,
                              makeCapturesPublic === true,
                          )
                        : [];
                post.playtimeMinutesAtPost =
                    await this.resolvePostPlaytimeMinutes(
                        manager,
                        userId,
                        gameId,
                    );
                post.statisticsTargetId = await createStatisticsTarget(
                    manager,
                    StatisticsSourceType.POST,
                );
                const created = await manager.getRepository(Post).save(post);
                if (linkedCaptures.length > 0) {
                    await this.applyPostCaptureLinks(
                        manager,
                        created.id,
                        linkedCaptures,
                    );
                }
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

        try {
            await this.hydratePostCaptures([createdPost], userId);
        } catch (error) {
            this.logger.warn(
                `Could not hydrate captures for created post ${createdPost.id}: ${error instanceof Error ? error.message : String(error)}`,
            );
        }

        return createdPost;
    }

    public async findFeedLightPosts(options: {
        cursor?: { createdAt: string; id: string } | null;
        authorIds?: string[];
        gameId?: number;
        profileUserId?: string;
        excludePostId?: string | null;
        limit: number;
    }) {
        return this.postRepository.findFeedLight(options);
    }

    public async findFeedLightPostById(id: string, authorIds?: string[]) {
        return this.postRepository.findFeedLightById(id, { authorIds });
    }

    public async findByIds(ids: string[]) {
        if (ids.length === 0) return [];
        return this.postRepository.find({ where: { id: In(ids) } });
    }

    private async resolvePostCapturesForSave(
        manager: EntityManager,
        userId: string,
        captureIds: string[],
        makeCapturesPublic: boolean,
    ): Promise<Capture[]> {
        const lockIds = [...captureIds].sort((left, right) =>
            left.toLowerCase() < right.toLowerCase() ? -1 : 1,
        );
        const captures = await manager.getRepository(Capture).find({
            where: { id: In(lockIds) },
            order: { id: "ASC" },
            lock: { mode: "pessimistic_write" },
        });
        const byId = new Map<string, Capture>(
            captures.map((capture) => [capture.id.toLowerCase(), capture]),
        );
        const ordered: Capture[] = [];
        for (const captureId of captureIds) {
            const capture = byId.get(captureId.toLowerCase());
            if (
                !capture ||
                capture.profileUserId !== userId ||
                capture.processingStatus !== CaptureProcessingStatus.READY
            ) {
                throw new BadRequestException(
                    "One or more captures are not available.",
                );
            }
            ordered.push(capture);
        }
        if (
            !makeCapturesPublic &&
            ordered.some(
                (capture) =>
                    capture.visibility !== CaptureVisibility.PUBLIC &&
                    !isCaptureAwaitingPost(capture),
            )
        ) {
            throw new BadRequestException(
                "captures_not_public: captures must be public, or set makeCapturesPublic to true.",
            );
        }
        return ordered;
    }

    private async applyPostCaptureLinks(
        manager: EntityManager,
        postId: string,
        captures: Capture[],
    ): Promise<void> {
        const linkRepository = manager.getRepository(PostCapture);
        await linkRepository.save(
            captures.map((capture, position) =>
                linkRepository.create({
                    postId,
                    captureId: capture.id,
                    position,
                }),
            ),
        );
        const captureRepository = manager.getRepository(Capture);
        await captureRepository.update(
            { id: In(captures.map((capture) => capture.id)) },
            { inLivePost: true },
        );
        const toPromote = captures.filter(
            (capture) => capture.visibility !== CaptureVisibility.PUBLIC,
        );
        if (toPromote.length === 0) return;
        await captureRepository.update(
            { id: In(toPromote.map((capture) => capture.id)) },
            {
                // MySQL assigns left to right: this reads the visibility from before the post.
                visibilityOutsidePost: () => "visibility",
                visibility: CaptureVisibility.PUBLIC,
            },
        );
    }

    private async resolvePostPlaytimeMinutes(
        manager: EntityManager,
        userId: string,
        gameId: number,
    ): Promise<number | null> {
        const rows = await manager.getRepository(UserPlaytime).find({
            select: {
                totalPlaytimeSeconds: true,
                source: true,
                platformId: true,
            },
            where: { profileUserId: userId, gameId },
        });
        const totalSeconds = countedPlaytimes(rows).reduce(
            (sum, row) => sum + Number(row.totalPlaytimeSeconds ?? 0),
            0,
        );
        return totalSeconds > 0 ? Math.round(totalSeconds / 60) : null;
    }

    /** Attaches public captures in position order, batched for the whole page. */
    public async hydratePostCaptures(
        posts: Post[],
        viewerUserId?: string,
    ): Promise<void> {
        for (const post of posts) post.captures = [];
        if (posts.length === 0) return;
        const manager = this.postRepository.manager;
        const links = await manager.getRepository(PostCapture).find({
            select: { postId: true, captureId: true, position: true },
            where: { postId: In(posts.map((post) => post.id)) },
            order: { postId: "ASC", position: "ASC" },
        });
        if (links.length === 0) return;

        const idsByPost = new Map<string, string[]>();
        for (const link of links) {
            const ids = idsByPost.get(link.postId) ?? [];
            ids.push(link.captureId);
            idsByPost.set(link.postId, ids);
        }
        const referencedIds = [...new Set(links.map((link) => link.captureId))];
        const captureRepository = manager.getRepository(Capture);
        const captures = await captureRepository.find({
            where: {
                id: In(referencedIds),
                visibility: CaptureVisibility.PUBLIC,
                processingStatus: CaptureProcessingStatus.READY,
            },
        });
        if (captures.length === 0) return;
        const hydrated = await this.capturesService.hydrateCaptures(
            captures,
            viewerUserId,
        );
        const hydratedById = new Map(
            hydrated.map((capture) => [capture.id.toLowerCase(), capture]),
        );
        for (const post of posts) {
            const ids = idsByPost.get(post.id);
            if (!ids) continue;
            post.captures = ids
                .map((id) => hydratedById.get(id.toLowerCase()))
                .filter(
                    (capture): capture is CaptureResponseDto =>
                        capture !== undefined,
                );
        }
    }

    public async delete(
        userId: string,
        postId: string,
        manager?: EntityManager,
    ) {
        const exec = async (manager: EntityManager) => {
            const repository = manager.getRepository(Post);
            const existing = await repository.findOne({
                where: { profileUserId: userId, id: postId },
                select: { id: true },
            });
            if (!existing) return;
            const links = await manager.getRepository(PostCapture).find({
                where: { postId },
                select: { captureId: true },
            });
            const captureIds = [
                ...new Set(links.map((link) => link.captureId)),
            ].sort((left, right) =>
                left.toLowerCase() < right.toLowerCase() ? -1 : 1,
            );
            // Lock captures before the post (same order as create) so concurrent deletes of posts sharing a capture serialize.
            if (captureIds.length > 0) {
                await manager.getRepository(Capture).find({
                    where: { id: In(captureIds) },
                    order: { id: "ASC" },
                    lock: { mode: "pessimistic_write" },
                });
            }
            const post = await repository.findOne({
                where: { profileUserId: userId, id: postId },
                lock: { mode: "pessimistic_write" },
            });
            if (!post) return;
            const result = await manager.softDelete(Post, {
                profileUserId: userId,
                id: postId,
            });
            if (!result.affected) return;
            for (const captureId of captureIds) {
                // A locking read sees other transactions' committed soft deletes, unlike the REPEATABLE READ snapshot.
                const liveLinks = await manager.query(
                    "SELECT p.id FROM post_capture pc INNER JOIN post p ON p.id = pc.postId WHERE pc.captureId = ? AND p.deletedAt IS NULL FOR SHARE",
                    [captureId],
                );
                await manager
                    .getRepository(Capture)
                    .update(
                        { id: captureId },
                        { inLivePost: liveLinks.length > 0 },
                    );
                if (liveLinks.length > 0) continue;
                // A review also makes its captures public, so it keeps them that way.
                await manager.query(
                    `UPDATE capture SET visibility = visibilityOutsidePost, visibilityOutsidePost = NULL
                     WHERE id = ? AND visibilityOutsidePost IS NOT NULL
                       AND NOT EXISTS (SELECT 1 FROM review_capture rc WHERE rc.captureId = capture.id)`,
                    [captureId],
                );
            }
            await this.notificationsLifecycleService?.invalidateContent(
                "post",
                postId,
                manager,
            );
            await deactivateStatisticsContent(manager, "post", postId);
        };
        if (manager) await exec(manager);
        else await this.postRepository.manager.transaction(exec);
    }
}
