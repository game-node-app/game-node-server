import { EntityManager, In, Repository } from "typeorm";
import { Post } from "./entity/post.entity";
import { BadRequestException, Injectable } from "@nestjs/common";
import { GetPostsRequestDto } from "./dto/get-posts.dto";
import {
    findFollowingPosts,
    type FollowingFeedCursor,
    type PostFollowingRow,
} from "../feed/following-feed-query.util";
import { isValidCursorDateTime } from "../feed/feed-cursor.util";
import type { SelectQueryBuilder } from "typeorm";

interface LightPostOptions {
    /** Limits the scan to these authors (following). */
    authorIds?: string[];
    cursor?: FollowingFeedCursor | null;
    gameId?: number;
    profileUserId?: string;
}

/**
 * IsDateString lets through dates that Date cannot read (ISO weeks) and offsets that move the
 * date out of MySQL's DATETIME range.
 */
function toCursorDateTime(value: string | Date): string {
    const date = new Date(value);
    const text = Number.isNaN(date.getTime())
        ? ""
        : date.toISOString().replace("T", " ").replace("Z", "");
    if (!isValidCursorDateTime(text)) {
        throw new BadRequestException("Invalid cursor.");
    }
    return text;
}

@Injectable()
export class PostsRepository extends Repository<Post> {
    constructor(readonly em: EntityManager) {
        super(Post, em);
    }

    /**
     * Cursor based pagination for posts. A light scan picks the page and one
     * extra row instead of running COUNT(*), then only the page is loaded. The
     * second tuple value is the page length, plus one when there is a next page.
     */
    public async findAllPaginated(
        {
            lastCreatedAt,
            lastId,
            postId,
            gameId,
            profileUserId,
            limit = 20,
        }: GetPostsRequestDto,
        authorIds?: string[],
    ): Promise<[Post[], number]> {
        const pageSize = limit ?? 20;
        const options: LightPostOptions = {
            authorIds,
            gameId,
            profileUserId,
            cursor:
                lastCreatedAt && lastId
                    ? {
                          createdAt: toCursorDateTime(lastCreatedAt),
                          id: lastId,
                      }
                    : null,
        };
        const pinned = postId
            ? await this.findFeedLightById(postId, options)
            : null;
        const rows = await this.findFeedLight({
            ...options,
            excludePostId: pinned?.id,
            limit: pageSize + 1,
        });
        const lightRows = pinned ? [pinned, ...rows] : rows;
        if (lightRows.length === 0) return [[], 0];

        const ids = lightRows.slice(0, pageSize).map((row) => row.id);
        const posts = await this.find({ where: { id: In(ids) } });
        const byId = new Map(posts.map((post) => [post.id, post]));
        const page = ids
            .map((id) => byId.get(id))
            .filter((post): post is Post => Boolean(post));
        // The light scan decides hasNextPage: a post deleted before hydration only shortens the page.
        return [page, page.length + (lightRows.length > pageSize ? 1 : 0)];
    }

    /** Light keyset scan, newest first; never selects the longtext content. */
    public async findFeedLight({
        excludePostId,
        limit,
        ...options
    }: LightPostOptions & {
        excludePostId?: string | null;
        limit: number;
    }): Promise<PostFollowingRow[]> {
        const { authorIds, cursor, gameId, profileUserId } = options;
        if (authorIds) {
            return findFollowingPosts(
                (sql, params) => this.manager.query(sql, params),
                {
                    authorIds: profileUserId
                        ? authorIds.filter((id) => id === profileUserId)
                        : authorIds,
                    cursor,
                    excludePostId,
                    gameId,
                    limit,
                },
            );
        }
        const qb = this.createLightQuery(options)
            .orderBy("p.createdAt", "DESC")
            .addOrderBy("p.id", "DESC")
            .limit(limit);
        if (excludePostId) {
            qb.andWhere("p.id <> :excludePostId", { excludePostId });
        }
        return qb.getRawMany<PostFollowingRow>();
    }

    /** The pinned post, when it is live and part of the requested feed. */
    public async findFeedLightById(
        id: string,
        options: LightPostOptions = {},
    ): Promise<PostFollowingRow | null> {
        if (options.authorIds?.length === 0) return null;
        const qb = this.createLightQuery(options).andWhere("p.id = :id", {
            id,
        });
        if (options.authorIds) {
            qb.andWhere("p.profileUserId IN (:...authorIds)", {
                authorIds: options.authorIds,
            });
        }
        return (await qb.getRawOne<PostFollowingRow>()) ?? null;
    }

    private createLightQuery({
        cursor,
        gameId,
        profileUserId,
    }: LightPostOptions): SelectQueryBuilder<Post> {
        const qb = this.createQueryBuilder("p")
            .select("p.id", "id")
            .addSelect(
                "DATE_FORMAT(p.createdAt, '%Y-%m-%d %H:%i:%s.%f')",
                "createdAtCursor",
            )
            .where("p.deletedAt IS NULL");
        if (gameId) qb.andWhere("p.gameId = :gameId", { gameId });
        if (profileUserId) {
            qb.andWhere("p.profileUserId = :profileUserId", { profileUserId });
        }
        if (cursor) {
            // MySQL cannot seek an index with a row constructor; the explicit `createdAt <=` can.
            qb.andWhere(
                "p.createdAt <= :cursorCreatedAt AND (p.createdAt < :cursorCreatedAt OR p.id < :cursorId)",
                { cursorCreatedAt: cursor.createdAt, cursorId: cursor.id },
            );
        }
        return qb;
    }
}
