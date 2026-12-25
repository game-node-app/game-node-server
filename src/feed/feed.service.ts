import { BadRequestException, Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import { CapturesService } from "../captures/captures.service";
import type {
    CaptureAuthorSummaryDto,
    CaptureFeedGroupDto,
    CaptureGameSummaryDto,
} from "../captures/dto/capture.dto";
import type { Post } from "../posts/entity/post.entity";
import { hasPostContent } from "../posts/post-captures.util";
import { PostsService } from "../posts/posts.service";
import { findLikeSummaries } from "../statistics/statistics-target.repository";
import {
    EMPTY_FEED_CURSOR,
    decodeFeedCursor,
    encodeFeedCursor,
} from "./feed-cursor.util";
import { mergeFeedSources } from "./feed-merge.util";
import { findLikedByFollowing } from "./liked-by-following.util";
import { FeedCriteria, GetFeedDto } from "./dto/get-feed.dto";
import { GetFeedPostsDto } from "./dto/get-feed-posts.dto";
import {
    FeedHighlightAuthorDto,
    FeedHighlightGameDto,
    FeedHighlightsResponseDto,
    FeedItemDto,
    FeedPostDto,
    FeedResponseDto,
} from "./dto/feed-response.dto";

/** Recent feed items the highlights are taken from. */
const HIGHLIGHTS_SCAN = 50;
const MAX_HIGHLIGHTS = 5;

function resolveLimit(value: number | undefined): number {
    const limit = Number(value ?? 10);
    return Number.isFinite(limit)
        ? Math.min(Math.max(Math.trunc(limit), 1), 50)
        : 10;
}

function toPostItem(post: FeedPostDto): FeedItemDto {
    return {
        type: "post",
        id: `post:${post.id}`,
        createdAt: post.createdAt,
        post,
        captureGroup: null,
    };
}

@Injectable()
export class FeedService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly postsService: PostsService,
        private readonly capturesService: CapturesService,
    ) {}

    /** Never answers an empty page that has a next one, so clients do not have to chase cursors. */
    async getFeed(
        dto: GetFeedDto,
        viewerUserId?: string,
    ): Promise<FeedResponseDto> {
        let page = await this.getFeedPage(dto, viewerUserId);
        while (page.data.length === 0 && page.nextCursor) {
            page = await this.getFeedPage(
                { ...dto, cursor: page.nextCursor },
                viewerUserId,
            );
        }
        return page;
    }

    async getHighlights(
        criteria?: FeedCriteria,
        viewerUserId?: string,
    ): Promise<FeedHighlightsResponseDto> {
        const { data } = await this.getFeed(
            { criteria, limit: HIGHLIGHTS_SCAN },
            viewerUserId,
        );
        const games = new Map<number, FeedHighlightGameDto>();
        const authors = new Map<string, FeedHighlightAuthorDto>();
        for (const item of data) {
            const { game, author } = item.post ?? item.captureGroup ?? {};
            if (game) {
                const entry = games.get(game.id) ?? { game, itemsCount: 0 };
                entry.itemsCount++;
                games.set(game.id, entry);
            }
            if (author && !authors.has(author.userId)) {
                authors.set(author.userId, {
                    author,
                    gameName: game?.name ?? null,
                });
            }
        }
        return {
            games: [...games.values()]
                .sort((a, b) => b.itemsCount - a.itemsCount)
                .slice(0, MAX_HIGHLIGHTS),
            authors: [...authors.values()].slice(0, MAX_HIGHLIGHTS),
        };
    }

    private async getFeedPage(
        dto: GetFeedDto,
        viewerUserId?: string,
    ): Promise<FeedResponseDto> {
        const criteria = dto.criteria ?? FeedCriteria.ALL;
        const limit = resolveLimit(dto.limit);
        const startCursor = dto.cursor?.trim()
            ? decodeFeedCursor(dto.cursor.trim())
            : null;
        const cursor = startCursor ?? EMPTY_FEED_CURSOR;

        let authorIds: string[] | undefined;
        if (criteria === FeedCriteria.FOLLOWING) {
            if (!viewerUserId) {
                throw new BadRequestException(
                    "User must be logged-in to see following feed.",
                );
            }
            const followedIds =
                await this.postsService.findFollowedUserIds(viewerUserId);
            authorIds = [...new Set([viewerUserId, ...followedIds])];
        }

        const postId = dto.postId ?? null;
        const pinnedLight =
            postId && !startCursor
                ? await this.postsService.findFeedLightPostById(
                      postId,
                      authorIds,
                  )
                : null;

        const [postRows, captureScan] = await Promise.all([
            this.postsService.findFeedLightPosts({
                cursor: cursor.posts,
                authorIds,
                excludePostId: postId,
                limit: limit + 1,
            }),
            this.capturesService.scanFeedGroups({
                viewerUserId,
                criteria,
                authorIds,
                cursor: cursor.captures,
                groupLimit: limit + 1,
                excludeCapturesInPosts: true,
                includeViewerPrivate: false,
            }),
        ]);

        const merged = mergeFeedSources({
            limit,
            cursor,
            posts: postRows,
            captureGroups: captureScan.groups,
            captureScanExhausted: captureScan.exhausted,
            captureScannedThrough: captureScan.scannedThrough,
            pinnedPost: pinnedLight,
        });

        const selectedPostItems = merged.items.filter(
            (item) => item.type === "post",
        );
        const selectedGroupItems = merged.items.filter(
            (item) => item.type === "captures",
        );
        const selectedPostIds = [
            ...new Set(selectedPostItems.map((item) => item.post.id)),
        ];
        const selectedGroups = selectedGroupItems.map((item) => item.group);

        const [posts, hydratedGroups] = await Promise.all([
            this.postsService.findByIds(selectedPostIds),
            this.capturesService.hydrateFeedCaptureGroups(
                selectedGroups,
                viewerUserId,
            ),
        ]);

        const [postDtos] = await Promise.all([
            this.hydrateFeedPosts(posts, viewerUserId),
            this.attachCaptureLikers([...hydratedGroups.values()], viewerUserId),
        ]);
        const data: FeedItemDto[] = [];
        for (const item of merged.items) {
            if (item.type === "post") {
                const post = postDtos.get(item.post.id.toLowerCase());
                if (!post) continue;
                data.push(toPostItem(post));
            } else {
                const group = hydratedGroups.get(item.group.head.id);
                if (!group) continue;
                data.push({
                    type: "captures",
                    id: `captures:${group.id}`,
                    createdAt: group.createdAt,
                    post: null,
                    captureGroup: group,
                });
            }
        }

        return {
            data,
            nextCursor: merged.hasNextPage
                ? encodeFeedCursor(merged.cursor)
                : null,
            hasNextPage: merged.hasNextPage,
        };
    }

    async getPosts(
        dto: GetFeedPostsDto,
        viewerUserId?: string,
    ): Promise<FeedResponseDto> {
        const limit = resolveLimit(dto.limit);
        const rows = await this.postsService.findFeedLightPosts({
            cursor: dto.cursor?.trim()
                ? decodeFeedCursor(dto.cursor.trim()).posts
                : null,
            gameId: dto.gameId,
            profileUserId: dto.profileUserId,
            limit: limit + 1,
        });
        const page = rows.slice(0, limit);
        const posts = await this.postsService.findByIds(
            page.map((row) => row.id),
        );
        const postDtos = await this.hydrateFeedPosts(posts, viewerUserId);
        const last = page.at(-1);
        const hasNextPage = rows.length > limit;
        return {
            data: page
                .map((row) => postDtos.get(row.id.toLowerCase()))
                .filter((post): post is FeedPostDto => post !== undefined)
                .map(toPostItem),
            nextCursor:
                hasNextPage && last
                    ? encodeFeedCursor({
                          ...EMPTY_FEED_CURSOR,
                          posts: { createdAt: last.createdAtCursor, id: last.id },
                      })
                    : null,
            hasNextPage,
        };
    }

    private async attachCaptureLikers(
        groups: CaptureFeedGroupDto[],
        viewerUserId?: string,
    ): Promise<void> {
        const captures = groups.flatMap((group) => group.captures);
        const likers = await findLikedByFollowing(
            this.dataSource.manager,
            "capture",
            captures.map((capture) => capture.id),
            viewerUserId,
        );
        if (likers.size === 0) return;
        const people = await this.capturesService.buildAuthorSummaries(
            [...likers.values()].flat(),
        );
        for (const capture of captures) {
            capture.likedByFollowing = (likers.get(capture.id.toLowerCase()) ?? []).flatMap(
                (userId) => people.get(userId) ?? [],
            );
        }
    }

    private async hydrateFeedPosts(
        posts: Post[],
        viewerUserId?: string,
    ): Promise<Map<string, FeedPostDto>> {
        const result = new Map<string, FeedPostDto>();
        if (posts.length === 0) return result;

        const postIds = posts.map((post) => post.id);
        const userIds = [...new Set(posts.map((post) => post.profileUserId))];
        const gameIds = [...new Set(posts.map((post) => Number(post.gameId)))];
        const targetIds = posts
            .map((post) => post.statisticsTargetId)
            .filter((id): id is number => id != null);

        const likers = await findLikedByFollowing(
            this.dataSource.manager,
            "post",
            targetIds,
            viewerUserId,
        );
        const hydrateCaptures = this.postsService.hydratePostCaptures(
            posts,
            viewerUserId,
        );
        const [authors, games, likes, commentRows] = await Promise.all([
            this.capturesService.buildAuthorSummaries([
                ...userIds,
                ...[...likers.values()].flat(),
            ]),
            this.capturesService.buildGameSummaries(gameIds),
            findLikeSummaries(this.dataSource.manager, targetIds, viewerUserId),
            this.dataSource.query<
                Array<{ postId: string; commentsCount: string | number }>
            >(
                "SELECT postId, COUNT(*) AS commentsCount FROM post_comment WHERE postId IN (?) GROUP BY postId",
                [postIds],
            ),
        ]);
        await hydrateCaptures;

        const commentsByPost = new Map<string, number>();
        for (const row of commentRows ?? []) {
            commentsByPost.set(
                String(row.postId).toLowerCase(),
                Number(row.commentsCount) || 0,
            );
        }

        for (const post of posts) {
            const captures = post.captures ?? [];
            if (!hasPostContent(post.content, captures.length)) continue;
            const likeSummary = post.statisticsTargetId != null
                ? likes.get(String(post.statisticsTargetId))
                : undefined;
            const author: CaptureAuthorSummaryDto | null =
                authors.get(post.profileUserId) ?? null;
            const game: CaptureGameSummaryDto | null =
                games.get(Number(post.gameId)) ?? null;
            result.set(post.id.toLowerCase(), {
                id: post.id,
                content: post.content,
                profileUserId: post.profileUserId,
                gameId: Number(post.gameId),
                createdAt: post.createdAt,
                author,
                game,
                playtimeMinutesAtPost: post.playtimeMinutesAtPost ?? null,
                captures,
                likesCount: likeSummary?.likesCount ?? 0,
                commentsCount: commentsByPost.get(post.id.toLowerCase()) ?? 0,
                isLiked: likeSummary?.isLiked ?? false,
                likedByFollowing: (
                    likers.get(String(post.statisticsTargetId)) ?? []
                ).flatMap((userId) => authors.get(userId) ?? []),
            });
        }
        return result;
    }
}
