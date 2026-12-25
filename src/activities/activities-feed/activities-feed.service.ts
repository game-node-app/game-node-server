import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import {
    ActivitiesFeedRequestDto,
    ActivityFeedCriteria,
} from "./dto/activities-feed-request.dto";
import { ActivitiesRepositoryService } from "../activities-repository/activities-repository.service";
import { ActivityResponseDto } from "../activities-repository/dto/activity-response.dto";
import type { TPaginationData } from "../../utils/pagination/pagination-response.dto";
import { FollowService } from "../../follow/follow.service";
import { In } from "typeorm";
import { minutes } from "@nestjs/throttler";
import { buildBaseFindOptions } from "../../utils/buildBaseFindOptions";
import {
    decodeFeedCursor,
    EMPTY_FEED_CURSOR,
    encodeFeedCursor,
} from "../../feed/feed-cursor.util";
import type { ActivityScanRow } from "../activities-repository/activities-repository.service";
import {
    ActivityGroupsRequestDto,
    ActivityGroupsResponseDto,
    ActivityHighlightsResponseDto,
} from "./dto/activity-groups.dto";
import {
    type ActivityLightGroup,
    appendToGroups,
    createDayFormatter,
    summarizeGroup,
} from "./activity-groups.util";

const GROUP_SCAN_BATCH = 200;
/** Recent activities the highlights are taken from. */
const HIGHLIGHTS_SCAN = 200;
const MAX_HIGHLIGHTS = 5;

@Injectable()
export class ActivitiesFeedService {
    constructor(
        private activitiesRepositoryService: ActivitiesRepositoryService,
        private followService: FollowService,
    ) {}

    private getCacheKey(
        userId: string | undefined,
        dto: ActivitiesFeedRequestDto,
    ) {
        const userCacheKey = userId ?? "all";
        return `${userCacheKey}-${JSON.stringify(dto)}`;
    }

    private async buildGeneralActivitiesFeed(
        dto: ActivitiesFeedRequestDto,
        userId?: string,
    ): Promise<TPaginationData<ActivityResponseDto>> {
        const findOptions = buildBaseFindOptions(dto);
        const results = await this.activitiesRepositoryService.findLatestBy(
            findOptions,
            userId,
        );
        return results;
    }

    private async buildFollowingActivitiesFeed(
        userId: string,
        dto: ActivitiesFeedRequestDto,
    ): Promise<TPaginationData<ActivityResponseDto>> {
        const [followedUsersIds] = await this.followService.getFollowerInfo({
            targetUserId: userId,
            criteria: "following",
            offset: 0,
            limit: 9999999,
        });

        const baseFindOptions = buildBaseFindOptions(dto);

        return await this.activitiesRepositoryService.findLatestBy(
            {
                ...baseFindOptions,
                where: {
                    profileUserId: In(followedUsersIds),
                },
                cache: {
                    id: this.getCacheKey(userId, dto),
                    milliseconds: minutes(5),
                },
            },
            userId,
        );
    }

    private async resolveProfileUserIds(
        criteria: ActivityFeedCriteria | undefined,
        userId: string | undefined,
    ): Promise<string[] | undefined> {
        if (criteria !== ActivityFeedCriteria.FOLLOWING) return undefined;
        if (userId == undefined) {
            throw new HttpException(
                "User must be logged-in to see following user activities.",
                HttpStatus.BAD_REQUEST,
            );
        }
        const [followedUserIds] = await this.followService.getFollowerInfo({
            targetUserId: userId,
            criteria: "following",
            offset: 0,
            limit: 9999999,
        });
        return followedUserIds;
    }

    /**
     * The feed as whole groups. Pages end between groups, so a group is never split or repeated,
     * and the keyset cursor keeps the next pages stable when new activities arrive.
     */
    async findGroups(
        userId: string | undefined,
        dto: ActivityGroupsRequestDto,
    ): Promise<ActivityGroupsResponseDto> {
        const limit = dto.limit ?? 10;
        const getDay = createDayFormatter(dto.timeZone ?? "UTC");
        const profileUserIds = await this.resolveProfileUserIds(
            dto.criteria,
            userId,
        );
        const groups: ActivityLightGroup[] = [];
        let cursor = dto.cursor?.trim()
            ? decodeFeedCursor(dto.cursor.trim()).posts
            : null;
        let hasNextPage = false;
        let exhausted = false;
        while (!hasNextPage && !exhausted) {
            const rows = await this.activitiesRepositoryService.scanVisible({
                cursor,
                limit: GROUP_SCAN_BATCH,
                profileUserIds,
                viewerUserId: userId,
            });
            exhausted = rows.length < GROUP_SCAN_BATCH;
            for (const row of rows) {
                if (!appendToGroups(groups, row, getDay(row), limit)) {
                    hasNextPage = true;
                    break;
                }
                cursor = { createdAt: row.createdAtCursor, id: row.id };
            }
        }

        const summaries = groups.map((group) => ({
            group,
            ...summarizeGroup(group),
        }));
        const activities = await this.activitiesRepositoryService.findScanned(
            summaries.flatMap(({ previewIds }) => previewIds),
            userId,
        );
        return {
            data: summaries.flatMap(({ group, previewIds, totalCount }) => {
                const members = previewIds.flatMap(
                    (id) => activities.get(id) ?? [],
                );
                // Deleted between the scan and the load.
                if (members.length === 0) return [];
                return {
                    id: group.rows.at(-1)!.id,
                    day: group.day,
                    activities: members,
                    totalCount,
                };
            }),
            nextCursor: hasNextPage
                ? encodeFeedCursor({ ...EMPTY_FEED_CURSOR, posts: cursor })
                : null,
            hasNextPage,
        };
    }

    /** Games with the most people and the latest people, from the recent activity. */
    async findHighlights(
        userId: string | undefined,
        criteria: ActivityFeedCriteria | undefined,
    ): Promise<ActivityHighlightsResponseDto> {
        const rows = await this.activitiesRepositoryService.scanVisible({
            cursor: null,
            limit: HIGHLIGHTS_SCAN,
            profileUserIds: await this.resolveProfileUserIds(criteria, userId),
            viewerUserId: userId,
        });
        const games = new Map<
            number,
            { row: ActivityScanRow; players: Set<string> }
        >();
        const people = new Map<string, ActivityScanRow>();
        for (const row of rows) {
            if (row.gameId != null) {
                const entry = games.get(row.gameId) ?? {
                    row,
                    players: new Set<string>(),
                };
                entry.players.add(row.profileUserId);
                games.set(row.gameId, entry);
            }
            if (row.profileUserId !== userId && !people.has(row.profileUserId))
                people.set(row.profileUserId, row);
        }
        const topGames = [...games.values()]
            .sort((a, b) => b.players.size - a.players.size)
            .slice(0, MAX_HIGHLIGHTS);
        const topPeople = [...people.values()].slice(0, MAX_HIGHLIGHTS);
        const activities = await this.activitiesRepositoryService.findScanned(
            [
                ...new Set(
                    [...topGames.map(({ row }) => row), ...topPeople].map(
                        (row) => row.id,
                    ),
                ),
            ],
            userId,
        );
        return {
            games: topGames.flatMap(({ row, players }) => {
                const game = activities.get(row.id)?.game;
                return game ? { game, playersCount: players.size } : [];
            }),
            people: topPeople.flatMap((row) => {
                const activity = activities.get(row.id);
                return activity
                    ? { profile: activity.profile, game: activity.game }
                    : [];
            }),
        };
    }

    async buildActivitiesFeed(
        userId: string | undefined,
        dto: ActivitiesFeedRequestDto,
    ): Promise<TPaginationData<ActivityResponseDto>> {
        switch (dto.criteria) {
            case ActivityFeedCriteria.FOLLOWING:
                if (userId == undefined) {
                    throw new HttpException(
                        "User must be logged-in to see following user activities.",
                        HttpStatus.BAD_REQUEST,
                    );
                }
                return this.buildFollowingActivitiesFeed(userId, dto);
            case ActivityFeedCriteria.ALL:
                return this.buildGeneralActivitiesFeed(dto, userId);
            default:
                throw new HttpException(
                    "Activity Feed criteria not supported.",
                    HttpStatus.BAD_REQUEST,
                );
        }
    }
}
