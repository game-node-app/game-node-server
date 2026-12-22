import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { PostsService } from "../posts.service";
import { GetPostsFeedDto, PostsFeedCriteria } from "./dto/get-posts-feed.dto";

@Injectable()
export class PostsFeedService {
    constructor(private readonly postsService: PostsService) {}

    private async buildFollowingFeed(
        userId: string | undefined,
        dto: GetPostsFeedDto,
    ) {
        if (!userId) {
            throw new HttpException(
                "User must be logged-in to see following posts.",
                HttpStatus.BAD_REQUEST,
            );
        }
        const followedIds = await this.postsService.findFollowedUserIds(userId);
        const authorIds = [...new Set([userId, ...followedIds])];
        return this.postsService.findAllPaginated(dto, userId, authorIds);
    }

    public buildFeed(userId: string | undefined, dto: GetPostsFeedDto) {
        switch (dto.criteria) {
            case PostsFeedCriteria.ALL:
                return this.postsService.findAllPaginated(dto, userId);
            case PostsFeedCriteria.FOLLOWING:
                return this.buildFollowingFeed(userId, dto);
            default:
                throw new HttpException(
                    "Unsupported criteria.",
                    HttpStatus.BAD_REQUEST,
                );
        }
    }
}
