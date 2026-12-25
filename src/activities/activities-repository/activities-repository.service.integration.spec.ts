jest.setTimeout(60000);
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus } from "@nestjs/common";
import { DataSource, In } from "typeorm";
import { UnrecoverableError } from "bullmq";
import { createNotificationTestDataSource } from "../../../test/notifications/notification-test-harness";
import { Activity } from "./entities/activity.entity";
import { ActivitiesRepositoryService } from "./activities-repository.service";
import { ActivityType } from "../activities-queue/activities-queue.constants";
import { ActivitiesFeedService } from "../activities-feed/activities-feed.service";
import { ActivityFeedCriteria } from "../activities-feed/dto/activities-feed-request.dto";
import { StatisticsTarget } from "../../statistics/entity/statistics-target.entity";
import { MetricTotal } from "../../statistics/entity/metric-total.entity";
import { EngagementState } from "../../statistics/entity/engagement-state.entity";
import { StatisticsSourceType } from "../../statistics/statistics.constants";
import { lockoutAuthService } from "../../../test/mocks/lockout-auth-service.mock";
import { Game } from "../../game/game-repository/entities/game.entity";
import { GameCover } from "../../game/game-repository/entities/game-cover.entity";
import { GameRepositoryFindAllDto } from "../../game/game-repository/dto/game-repository-find-all.dto";
import { LibraryAccessService } from "../../libraries/library-access.service";
import { Profile } from "../../profile/entities/profile.entity";
import { UserFollow } from "../../follow/entity/user-follow.entity";
import { CollectionEntry } from "../../collections/collections-entries/entities/collection-entry.entity";
import { LibraryVisibility } from "../../libraries/library-visibility.constants";

describe("ActivitiesRepositoryService (behavioral integration)", () => {
    let dataSource: DataSource;
    let service: ActivitiesRepositoryService;
    let postsService: any;
    let getLockoutStates: jest.Mock;
    let findAllByIds: jest.Mock;

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        postsService = {
            findOneByIdOrFail: jest.fn(async (id: string) => ({
                id,
                gameId: 1,
            })),
            hydratePostCaptures: jest.fn(async (posts: any[]) => {
                for (const post of posts) post.captures = [{ id: "capture" }];
            }),
        };
        getLockoutStates = jest.fn().mockResolvedValue(new Map());
        findAllByIds = jest.fn(async (dto: GameRepositoryFindAllDto) => {
            if (!dto?.gameIds?.length) {
                throw new HttpException(
                    "Invalid query.",
                    HttpStatus.BAD_REQUEST,
                );
            }
            const games = await dataSource.getRepository(Game).find({
                where: { id: In(dto.gameIds) },
                relations: dto.relations,
                relationLoadStrategy: "query",
            });
            if (games.length === 0) {
                throw new HttpException(
                    "No games match provided ids",
                    HttpStatus.NOT_FOUND,
                );
            }
            return games;
        });
        service = new ActivitiesRepositoryService(
            dataSource.getRepository(Activity),
            {} as any,
            {} as any,
            { isMature: jest.fn().mockResolvedValue(false) } as any,
            { getLockoutStates } as any,
            postsService,
            {
                findOneByIdOrFail: jest
                    .fn()
                    .mockResolvedValue({ externalGame: { gameId: 1 } }),
            } as any,
            { findAllByIds } as any,
            new LibraryAccessService(
                dataSource.getRepository(Profile),
                dataSource.getRepository(UserFollow),
                dataSource.getRepository(CollectionEntry),
            ),
        );
    });

    afterAll(async () => {
        if (dataSource?.isInitialized) {
            await dataSource.destroy();
        }
    });

    async function ensureProfile(userId: string, withAvatar = false) {
        let avatarId: number | null = null;
        if (withAvatar) {
            const result = await dataSource.query(
                "INSERT INTO profile_avatar (mimetype, extension, size, filename, encoding) VALUES ('image/png', 'png', 100, ?, '7bit')",
                [`avatar_${userId.slice(0, 8)}.png`],
            );
            avatarId = Number(result.insertId);
        }
        await dataSource.query(
            "INSERT IGNORE INTO profile (userId, username, avatarId) VALUES (?, ?, ?)",
            [userId, `u_${userId.slice(0, 10)}`, avatarId],
        );
        await dataSource.query(
            "INSERT IGNORE INTO library (userId) VALUES (?)",
            [userId],
        );
    }

    async function ensureGameWithCover(gameId: number, name: string) {
        await dataSource.query(
            "INSERT IGNORE INTO game (id, name, slug) VALUES (?, ?, ?)",
            [gameId, name, `slug-${gameId}`],
        );
        await dataSource.getRepository(GameCover).save({
            id: gameId * 10 + 1,
            imageId: `cov_${gameId}`,
            url: `//images.igdb.com/igdb/image/upload/t_thumb/cov_${gameId}.jpg`,
            game: { id: gameId } as Game,
        });
    }

    async function ensurePost(postId: string, userId: string, gameId = 1) {
        await ensureProfile(userId);
        await dataSource.query(
            "INSERT INTO post (id, profileUserId, gameId, content) VALUES (?, ?, ?, 'Post content')",
            [postId, userId, gameId],
        );
    }

    async function createStatsTarget(
        likesCount: number,
        likedByUserIds: string[] = [],
    ): Promise<number> {
        const res = await dataSource.query(
            "INSERT INTO statistics_target (sourceType, isActive) VALUES (?, 1)",
            [StatisticsSourceType.ACTIVITY],
        );
        const targetId = Number(res.insertId);
        await dataSource.query(
            "INSERT INTO metric_total (targetId, metricCode, metricValue) VALUES (?, 'likes_current', ?)",
            [targetId, likesCount],
        );
        for (const userId of likedByUserIds) {
            await dataSource.query(
                "INSERT INTO engagement_state (targetId, profileUserId, likedAt, firstLikedAt) VALUES (?, ?, NOW(6), NOW(6))",
                [targetId, userId],
            );
        }
        return targetId;
    }

    it("creates an activity for a post and initializes its statistics target and gauge atomically", async () => {
        const userId = randomUUID();
        const postId = randomUUID();
        await ensurePost(postId, userId);

        const activity = await service.create({
            type: ActivityType.POST,
            sourceId: postId,
            profileUserId: userId,
        });

        expect(activity!.id).toBeDefined();
        expect(activity!.statisticsTargetId).toBeDefined();

        const storedActivity = await dataSource
            .getRepository(Activity)
            .findOneByOrFail({ id: activity!.id });
        expect(storedActivity.statisticsTargetId).toBe(
            activity!.statisticsTargetId,
        );

        const target = await dataSource
            .getRepository(StatisticsTarget)
            .findOneByOrFail({ id: activity!.statisticsTargetId! });
        expect(target.sourceType).toBe(StatisticsSourceType.ACTIVITY);
        expect(target.isActive).toBe(true);

        const metric = await dataSource
            .getRepository(MetricTotal)
            .findOneByOrFail({
                targetId: activity!.statisticsTargetId!,
                metricCode: "likes_current",
            });
        expect(metric.metricValue).toBe(0);
    });

    it("rejects duplicate activity creation without leaking orphan targets", async () => {
        const userId = randomUUID();
        const postId = randomUUID();
        await ensurePost(postId, userId);

        const payload = {
            type: ActivityType.POST,
            sourceId: postId,
            profileUserId: userId,
        };

        const first = await service.create(payload);
        expect(first!.id).toBeDefined();

        const targetCountBefore = await dataSource
            .getRepository(StatisticsTarget)
            .countBy({
                sourceType: StatisticsSourceType.ACTIVITY,
            });

        await expect(service.create(payload)).rejects.toThrow(
            UnrecoverableError,
        );

        const targetCountAfter = await dataSource
            .getRepository(StatisticsTarget)
            .countBy({
                sourceType: StatisticsSourceType.ACTIVITY,
            });
        expect(targetCountAfter).toBe(targetCountBefore);
    });

    it.each([
        {
            lockout: "an active suspension",
            banExpires: new Date(Date.now() + 60_000),
            rejected: true,
        },
        { lockout: "a permanent ban", banExpires: null, rejected: true },
        {
            lockout: "an expired suspension",
            banExpires: new Date(Date.now() - 60_000),
            rejected: false,
        },
    ])(
        "with $lockout, rejects creation: $rejected",
        async ({ banExpires, rejected }) => {
            const userId = randomUUID();
            const postId = randomUUID();
            await ensurePost(postId, userId);
            const auth = lockoutAuthService([
                { id: userId, banned: true, banExpires },
            ]);
            getLockoutStates.mockImplementationOnce((ids: string[]) =>
                auth.getLockoutStates(ids),
            );

            const creation = service.create({
                type: ActivityType.POST,
                sourceId: postId,
                profileUserId: userId,
            });

            if (rejected) {
                await expect(creation).rejects.toThrow(
                    new UnrecoverableError("User is suspended or banned."),
                );
            } else {
                expect((await creation)!.id).toBeDefined();
            }
        },
    );

    it("hydrates a mixed page with profile.avatar, source relations, batched games, statistics, and strips pendingDelivery", async () => {
        const authorId = randomUUID();
        const viewerId = randomUUID();
        const followedUserId = randomUUID();
        await ensureProfile(authorId, true);
        await ensureProfile(viewerId);
        await ensureProfile(followedUserId);

        const baseId = Math.floor(Math.random() * 100_000_000) + 100_000;
        const gameA = baseId + 1;
        const gameB = baseId + 2;
        await ensureGameWithCover(gameA, "Game Alpha");
        await ensureGameWithCover(gameB, "Game Beta");

        const collectionId = randomUUID();
        const entryId = randomUUID();
        await dataSource.query(
            "INSERT INTO collection (id, name, isPublic, libraryUserId) VALUES (?, 'Favorites', 1, ?)",
            [collectionId, authorId],
        );
        await dataSource.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, ?, ?, 'playing')",
            [entryId, gameA, authorId],
        );

        const reviewId = randomUUID();
        await dataSource.query(
            "INSERT INTO review (id, content, rating, gameId, profileUserId, collectionEntryId) VALUES (?, 'Great', 9.5, ?, ?, ?)",
            [reviewId, gameA, authorId, entryId],
        );

        const postId = randomUUID();
        await ensurePost(postId, authorId, gameB);

        const followRes = await dataSource.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
            [authorId, followedUserId],
        );
        const followId = Number(followRes.insertId);

        const extGameId = baseId + 3;
        await dataSource.query(
            "INSERT INTO game_external_game (id, uid, category, gameId, origin) VALUES (?, ?, 1, ?, 'igdb')",
            [extGameId, `uid-${extGameId}`, gameB],
        );
        const ogActivityRes = await dataSource.query(
            "INSERT INTO obtained_game_achievement_activity (profileUserId, totalObtained, hasCompletedAllAchievements, hasObtainedPlatinumTrophy, pendingDelivery, externalGameId) VALUES (?, 3, 1, 0, 1, ?)",
            [authorId, extGameId],
        );
        const ogActivityId = Number(ogActivityRes.insertId);

        const achievementDefId = `ach_${randomUUID().slice(0, 12)}`;
        await dataSource.query(
            "INSERT INTO achievement_definition (id, name, description, category, metric, criteria, icon, isHidden, status) VALUES (?, 'Collector', 'Desc', 0, 'reviews_count', '{}', '{}', 0, 'published')",
            [achievementDefId],
        );
        const obtainedAchRes = await dataSource.query(
            "INSERT INTO obtained_achievement (achievementId, tier, profileUserId, isFeatured) VALUES (?, 2, ?, 0)",
            [achievementDefId, authorId],
        );
        const obtainedAchId = Number(obtainedAchRes.insertId);

        const postTargetId = await createStatsTarget(3, [viewerId]);
        const reviewTargetId = await createStatsTarget(1, []);

        const activityRepo = dataSource.getRepository(Activity);
        const t0 = Date.now() - 10_000;
        await activityRepo.save([
            activityRepo.create({
                type: ActivityType.COLLECTION_ENTRY,
                profileUserId: authorId,
                collectionEntryId: entryId,
                collectionId,
                statisticsTargetId: null,
                createdAt: new Date(t0 + 1000),
            }),
            activityRepo.create({
                type: ActivityType.REVIEW,
                profileUserId: authorId,
                reviewId,
                statisticsTargetId: reviewTargetId,
                createdAt: new Date(t0 + 2000),
            }),
            activityRepo.create({
                type: ActivityType.POST,
                profileUserId: authorId,
                postId,
                statisticsTargetId: postTargetId,
                createdAt: new Date(t0 + 3000),
            }),
            activityRepo.create({
                type: ActivityType.FOLLOW,
                profileUserId: authorId,
                userFollowId: followId,
                statisticsTargetId: null,
                createdAt: new Date(t0 + 4000),
            }),
            activityRepo.create({
                type: ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                profileUserId: authorId,
                obtainedGameAchievementActivityId: ogActivityId,
                statisticsTargetId: null,
                createdAt: new Date(t0 + 5000),
            }),
            activityRepo.create({
                type: ActivityType.ACHIEVEMENT_UNLOCKED,
                profileUserId: authorId,
                obtainedAchievementId: obtainedAchId,
                statisticsTargetId: null,
                createdAt: new Date(t0 + 6000),
            }),
        ]);

        const targetCountBefore = await dataSource
            .getRepository(StatisticsTarget)
            .count();
        const stateCountBefore = await dataSource
            .getRepository(EngagementState)
            .count();

        findAllByIds.mockClear();

        const [items, total] = await service.findLatestBy(
            { where: { profileUserId: authorId }, take: 10 },
            viewerId,
        );

        expect(total).toBe(6);
        expect(items).toHaveLength(6);
        expect(findAllByIds).toHaveBeenCalledTimes(1);
        expect(findAllByIds).toHaveBeenCalledWith({
            gameIds: expect.arrayContaining([gameA, gameB]),
            relations: { cover: true },
        });
        expect(findAllByIds.mock.calls[0][0].gameIds).toHaveLength(2);

        // Requesting a type must not widen to every non-excluded type.
        const [onlyReviews, onlyReviewsTotal] =
            await service.findLatestExcludingTypes(
                { userId: authorId, type: ActivityType.REVIEW, limit: 20 },
                [ActivityType.OBTAINED_GAME_ACHIEVEMENT],
                viewerId,
            );
        expect(onlyReviewsTotal).toBe(1);
        expect(onlyReviews.map((item) => item.type)).toEqual([
            ActivityType.REVIEW,
        ]);
        const [excludedType, excludedTypeTotal] =
            await service.findLatestExcludingTypes(
                {
                    userId: authorId,
                    type: ActivityType.OBTAINED_GAME_ACHIEVEMENT,
                    limit: 20,
                },
                [ActivityType.OBTAINED_GAME_ACHIEVEMENT],
                viewerId,
            );
        expect(excludedTypeTotal).toBe(0);
        expect(excludedType).toEqual([]);

        const byType = new Map(items.map((item) => [item.type, item]));

        const collectionItem = byType.get(ActivityType.COLLECTION_ENTRY)!;
        expect(collectionItem.profile.avatar).toBeDefined();
        expect(collectionItem.profile.avatar?.filename).toContain("avatar_");
        expect(collectionItem.collectionEntry?.gameId).toBe(gameA);
        expect(collectionItem.collection?.id).toBe(collectionId);
        expect(collectionItem.game?.id).toBe(gameA);
        expect(collectionItem.game?.cover?.imageId).toBe(`cov_${gameA}`);
        expect(collectionItem.statistics).toEqual({
            likesCount: 0,
            isLiked: false,
        });

        const reviewItem = byType.get(ActivityType.REVIEW)!;
        expect(reviewItem.review?.rating).toBe(9.5);
        expect(reviewItem.post).toBeNull();
        expect(reviewItem.collectionEntry).toBeNull();
        expect(reviewItem.obtainedGameAchievementActivity).toBeNull();
        expect(reviewItem.game?.id).toBe(gameA);
        expect(reviewItem.statistics).toEqual({
            likesCount: 1,
            isLiked: false,
        });

        const postItem = byType.get(ActivityType.POST)!;
        expect(postItem.post?.id).toBe(postId);
        expect(postItem.game?.id).toBe(gameB);
        expect(postItem.game?.cover?.imageId).toBe(`cov_${gameB}`);
        expect(postItem.statistics).toEqual({
            likesCount: 3,
            isLiked: true,
        });

        const followItem = byType.get(ActivityType.FOLLOW)!;
        expect(followItem.userFollow?.followedUserId).toBe(followedUserId);
        expect(followItem.game).toBeNull();

        const gameAchItem = byType.get(ActivityType.OBTAINED_GAME_ACHIEVEMENT)!;
        expect(gameAchItem.obtainedGameAchievementActivity?.totalObtained).toBe(
            3,
        );
        expect(
            gameAchItem.obtainedGameAchievementActivity?.externalGame?.gameId,
        ).toBe(gameB);
        expect(
            "pendingDelivery" in gameAchItem.obtainedGameAchievementActivity!,
        ).toBe(false);
        expect(gameAchItem.game?.id).toBe(gameB);

        const platformAchItem = byType.get(ActivityType.ACHIEVEMENT_UNLOCKED)!;
        expect(platformAchItem.obtainedAchievement?.tier).toBe(2);
        expect(platformAchItem.obtainedAchievement?.definition?.name).toBe(
            "Collector",
        );
        expect(platformAchItem.game).toBeNull();

        // Anonymous call returns isLiked: false while keeping likesCount
        const [anonItems] = await service.findLatestBy({
            where: { profileUserId: authorId },
            take: 10,
        });
        const anonPost = anonItems.find((i) => i.type === ActivityType.POST)!;
        expect(anonPost.statistics).toEqual({ likesCount: 3, isLiked: false });

        // findOneByOrFail hydrates with viewer vs anonymous
        const detailAuthed = await service.findOneByOrFail(
            { where: { id: postItem.id } },
            viewerId,
        );
        expect(detailAuthed.statistics).toEqual({
            likesCount: 3,
            isLiked: true,
        });
        expect(detailAuthed.game?.id).toBe(gameB);

        const detailAnon = await service.findOneByOrFail({
            where: { id: gameAchItem.id },
        });
        expect(
            "pendingDelivery" in detailAnon.obtainedGameAchievementActivity!,
        ).toBe(false);
        expect(detailAnon.statistics).toEqual({
            likesCount: 0,
            isLiked: false,
        });

        const [onlyGameAch] = await service.findLatest(
            { userId: authorId, type: ActivityType.OBTAINED_GAME_ACHIEVEMENT },
            viewerId,
        );
        expect(onlyGameAch).toHaveLength(1);
        expect(
            onlyGameAch[0].obtainedGameAchievementActivity?.externalGame
                ?.gameId,
        ).toBe(gameB);
        expect(onlyGameAch[0].game?.id).toBe(gameB);
        expect(
            "pendingDelivery" in
                onlyGameAch[0].obtainedGameAchievementActivity!,
        ).toBe(false);

        // Read-only guarantee: no statistics rows written
        expect(await dataSource.getRepository(StatisticsTarget).count()).toBe(
            targetCountBefore,
        );
        expect(await dataSource.getRepository(EngagementState).count()).toBe(
            stateCountBefore,
        );
    });

    it("embeds private collections only for their owner on lists and details", async () => {
        const ownerId = randomUUID();
        const otherId = randomUUID();
        await ensureProfile(ownerId);
        await ensureProfile(otherId);
        const entryId = randomUUID();
        await dataSource.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, 1, ?, 'playing')",
            [entryId, ownerId],
        );
        const activities: Activity[] = [];
        for (const isPublic of [false, true]) {
            const collectionId = randomUUID();
            await dataSource.query(
                "INSERT INTO collection (id, name, isPublic, libraryUserId) VALUES (?, 'Collection metadata', ?, ?)",
                [collectionId, isPublic, ownerId],
            );
            activities.push(
                await dataSource.getRepository(Activity).save({
                    type: ActivityType.COLLECTION_ENTRY,
                    profileUserId: ownerId,
                    collectionEntryId: entryId,
                    collectionId,
                }),
            );
        }

        for (const viewerId of [ownerId, otherId, undefined]) {
            const [items, count] = await service.findLatestBy(
                { where: { profileUserId: ownerId } },
                viewerId,
            );
            expect(count).toBe(2);
            for (const [index, activity] of activities.entries()) {
                const detail = await service.findOneByOrFail(
                    { where: { id: activity.id } },
                    viewerId,
                );
                for (const item of [
                    items.find((item) => item.id === activity.id)!,
                    detail,
                ]) {
                    expect(item.collectionId).toBe(activity.collectionId);
                    expect(item.collectionEntry?.id).toBe(entryId);
                    if (index === 1 || viewerId === ownerId) {
                        expect(item.collection?.id).toBe(activity.collectionId);
                    } else {
                        expect(item.collection).toBeNull();
                    }
                }
            }
        }
    });

    it("filters collection entry activities by the viewer's access in listings and by id", async () => {
        const ownerId = randomUUID();
        const followerId = randomUUID();
        const strangerId = randomUUID();
        for (const id of [ownerId, followerId, strangerId]) {
            await ensureProfile(id);
        }
        await dataSource.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
            [followerId, ownerId],
        );

        await dataSource.query(
            "INSERT IGNORE INTO game (id, name, slug) VALUES (2, 'Visibility fixture 2', 'visibility-fixture-2'), (3, 'Visibility fixture 3', 'visibility-fixture-3')",
        );
        const entryIds: Record<LibraryVisibility, string> = {
            [LibraryVisibility.Public]: randomUUID(),
            [LibraryVisibility.Followers]: randomUUID(),
            [LibraryVisibility.Private]: randomUUID(),
        };
        for (const [index, [visibility, entryId]] of Object.entries(
            entryIds,
        ).entries()) {
            await dataSource.query(
                "INSERT INTO collection_entry (id, gameId, libraryUserId, status, visibility) VALUES (?, ?, ?, 'playing', ?)",
                [entryId, index + 1, ownerId, visibility],
            );
        }

        const activityRepo = dataSource.getRepository(Activity);
        const privateActivity = await activityRepo.save(
            activityRepo.create({
                type: ActivityType.COLLECTION_ENTRY,
                profileUserId: ownerId,
                collectionEntryId: entryIds[LibraryVisibility.Private],
            }),
        );
        const followersActivity = await activityRepo.save(
            activityRepo.create({
                type: ActivityType.COLLECTION_ENTRY,
                profileUserId: ownerId,
                collectionEntryId: entryIds[LibraryVisibility.Followers],
            }),
        );
        const publicActivity = await activityRepo.save(
            activityRepo.create({
                type: ActivityType.COLLECTION_ENTRY,
                profileUserId: ownerId,
                collectionEntryId: entryIds[LibraryVisibility.Public],
            }),
        );

        const visibleIdsAndTotal = async (viewerUserId?: string) => {
            const [items, total] = await service.findLatestBy(
                { where: { profileUserId: ownerId }, take: 20 },
                viewerUserId,
            );
            return { ids: items.map((item) => item.id), total };
        };

        const ownerResult = await visibleIdsAndTotal(ownerId);
        expect(ownerResult.total).toBe(3);
        expect(ownerResult.ids).toEqual(
            expect.arrayContaining([
                privateActivity.id,
                followersActivity.id,
                publicActivity.id,
            ]),
        );
        const followerResult = await visibleIdsAndTotal(followerId);
        expect(followerResult.total).toBe(2);
        expect(followerResult.ids).toEqual(
            expect.arrayContaining([followersActivity.id, publicActivity.id]),
        );
        expect(followerResult.ids).not.toContain(privateActivity.id);
        for (const viewerUserId of [strangerId, undefined]) {
            const res = await visibleIdsAndTotal(viewerUserId);
            expect(res.total).toBe(1);
            expect(res.ids).toEqual([publicActivity.id]);
            const [general, generalTotal] = await service.findLatestBy(
                { take: 50 },
                viewerUserId,
            );
            const generalIds = general.map((item) => item.id);
            expect(generalIds).not.toContain(privateActivity.id);
            expect(generalIds).toContain(publicActivity.id);
            expect(generalTotal).toBeGreaterThanOrEqual(general.length);
            const [latest, latestTotal] = await service.findLatest(
                { userId: ownerId, limit: 20 },
                viewerUserId,
            );
            expect(latestTotal).toBe(1);
            expect(latest.map((item) => item.id)).toEqual([publicActivity.id]);
            const [excluding, excludingTotal] =
                await service.findLatestExcludingTypes(
                    { userId: ownerId, limit: 20 },
                    [ActivityType.POST],
                    viewerUserId,
                );
            expect(excludingTotal).toBe(1);
            expect(excluding.map((item) => item.id)).toEqual([
                publicActivity.id,
            ]);
        }

        // Verify library-level visibility ceilings (followers and private) also keep total exact
        // without double-counting entries that are also non-public.
        await dataSource.query(
            "UPDATE profile SET libraryVisibility = ? WHERE userId = ?",
            [LibraryVisibility.Followers, ownerId],
        );
        expect((await visibleIdsAndTotal(ownerId)).total).toBe(3);
        expect((await visibleIdsAndTotal(followerId)).total).toBe(2);
        expect((await visibleIdsAndTotal(strangerId)).total).toBe(0);
        expect((await visibleIdsAndTotal(undefined)).total).toBe(0);

        await dataSource.query(
            "UPDATE profile SET libraryVisibility = ? WHERE userId = ?",
            [LibraryVisibility.Private, ownerId],
        );
        expect((await visibleIdsAndTotal(ownerId)).total).toBe(3);
        expect((await visibleIdsAndTotal(followerId)).total).toBe(0);
        expect((await visibleIdsAndTotal(strangerId)).total).toBe(0);
        expect((await visibleIdsAndTotal(undefined)).total).toBe(0);

        await dataSource.query(
            "UPDATE profile SET libraryVisibility = ? WHERE userId = ?",
            [LibraryVisibility.Public, ownerId],
        );

        await expect(
            service.findOneByOrFail(
                { where: { id: privateActivity.id } },
                strangerId,
            ),
        ).rejects.toThrow("No activity found.");
        await expect(
            service.findOneByOrFail({ where: { id: privateActivity.id } }),
        ).rejects.toThrow("No activity found.");
        await expect(
            service.findOneByOrFail(
                { where: { id: followersActivity.id } },
                strangerId,
            ),
        ).rejects.toThrow("No activity found.");
        await expect(
            service.findOneByOrFail(
                { where: { id: followersActivity.id } },
                followerId,
            ),
        ).resolves.toMatchObject({ id: followersActivity.id });
        await expect(
            service.findOneByOrFail(
                { where: { id: privateActivity.id } },
                ownerId,
            ),
        ).resolves.toMatchObject({ id: privateActivity.id });
    });

    it("executes the same number of queries for take: 2 and take: 10", async () => {
        const authorId = randomUUID();
        const viewerId = randomUUID();
        await ensureProfile(authorId, true);
        await ensureProfile(viewerId);

        const baseId = Math.floor(Math.random() * 100_000_000) + 200_000;
        const gameId = baseId + 1;
        await ensureGameWithCover(gameId, "Bounded Game");

        const activityRepo = dataSource.getRepository(Activity);
        const t0 = Date.now() - 20_000;
        for (let i = 0; i < 10; i++) {
            const targetId = await createStatsTarget(
                i,
                i % 2 === 0 ? [viewerId] : [],
            );
            if (i % 2 === 0) {
                const postId = randomUUID();
                await ensurePost(postId, authorId, gameId);
                await activityRepo.save(
                    activityRepo.create({
                        type: ActivityType.POST,
                        profileUserId: authorId,
                        postId,
                        statisticsTargetId: targetId,
                        createdAt: new Date(t0 + i * 1000),
                    }),
                );
            } else {
                const entryId = randomUUID();
                const reviewId = randomUUID();
                const entryGameId = gameId + i;
                await dataSource.query(
                    "INSERT IGNORE INTO game (id, name, slug) VALUES (?, 'Review entry fixture', ?)",
                    [entryGameId, `review-entry-${entryGameId}`],
                );
                await dataSource.query(
                    "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, ?, ?, 'playing')",
                    [entryId, entryGameId, authorId],
                );
                await dataSource.query(
                    "INSERT INTO review (id, content, rating, gameId, profileUserId, collectionEntryId) VALUES (?, 'Review', 8, ?, ?, ?)",
                    [reviewId, entryGameId, authorId, entryId],
                );
                await activityRepo.save(
                    activityRepo.create({
                        type: ActivityType.REVIEW,
                        profileUserId: authorId,
                        reviewId,
                        statisticsTargetId: targetId,
                        createdAt: new Date(t0 + i * 1000),
                    }),
                );
            }
        }

        const runner = dataSource.createQueryRunner();
        const runnerProto = Object.getPrototypeOf(runner);
        await runner.release();
        const querySpy = jest.spyOn(runnerProto, "query");

        try {
            querySpy.mockClear();
            const [page2] = await service.findLatestBy(
                { where: { profileUserId: authorId }, take: 2 },
                viewerId,
            );
            const queriesFor2 = querySpy.mock.calls.length;
            expect(page2).toHaveLength(2);

            querySpy.mockClear();
            const [page10] = await service.findLatestBy(
                { where: { profileUserId: authorId }, take: 10 },
                viewerId,
            );
            const queriesFor10 = querySpy.mock.calls.length;
            expect(page10).toHaveLength(10);

            expect(queriesFor10).toBe(queriesFor2);
        } finally {
            querySpy.mockRestore();
        }
    });

    it("skips findAllByIds when no game ids exist and treats 404 from findAllByIds as null games", async () => {
        const authorId = randomUUID();
        const followedId = randomUUID();
        await ensureProfile(authorId);
        await ensureProfile(followedId);

        const followRes = await dataSource.query(
            "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
            [authorId, followedId],
        );
        await dataSource.getRepository(Activity).save(
            dataSource.getRepository(Activity).create({
                type: ActivityType.FOLLOW,
                profileUserId: authorId,
                userFollowId: Number(followRes.insertId),
                statisticsTargetId: null,
            }),
        );

        findAllByIds.mockClear();
        const [followOnly] = await service.findLatestBy({
            where: { profileUserId: authorId },
            take: 5,
        });
        expect(followOnly).toHaveLength(1);
        expect(followOnly[0].game).toBeNull();
        expect(findAllByIds).not.toHaveBeenCalled();

        const postAuthorId = randomUUID();
        const postId = randomUUID();
        await ensurePost(postId, postAuthorId, 1);
        await dataSource.getRepository(Activity).save(
            dataSource.getRepository(Activity).create({
                type: ActivityType.POST,
                profileUserId: postAuthorId,
                postId,
                statisticsTargetId: null,
            }),
        );

        findAllByIds.mockRejectedValueOnce(
            new HttpException(
                "No games match provided ids",
                HttpStatus.NOT_FOUND,
            ),
        );
        const [missingGameItems] = await service.findLatestBy({
            where: { profileUserId: postAuthorId },
            take: 5,
        });
        expect(missingGameItems).toHaveLength(1);
        expect(missingGameItems[0].game).toBeNull();
    });

    describe("grouped feed", () => {
        /** `following` keeps each test to its own people. */
        const createFeed = (people: string[]) =>
            new ActivitiesFeedService(service, {
                getFollowerInfo: async () => [people, people.length],
            } as any);

        async function addFollows(
            userId: string,
            day: string,
            count: number,
            firstHour = 1,
        ): Promise<string[]> {
            const ids: string[] = [];
            for (let i = 0; i < count; i++) {
                const followed = randomUUID();
                await ensureProfile(followed);
                const follow = await dataSource.query(
                    "INSERT INTO user_follow (followerUserId, followedUserId) VALUES (?, ?)",
                    [userId, followed],
                );
                const { id } = await dataSource.getRepository(Activity).save(
                    dataSource.getRepository(Activity).create({
                        type: ActivityType.FOLLOW,
                        profileUserId: userId,
                        userFollowId: Number(follow.insertId),
                        statisticsTargetId: null,
                    }),
                );
                // Pairs share a timestamp, so the id decides the order.
                await dataSource.query(
                    "UPDATE activity SET createdAt = ? WHERE id = ?",
                    [
                        `${day} ${String(firstHour + Math.floor(i / 2)).padStart(2, "0")}:00:00.000000`,
                        id,
                    ],
                );
                ids.push(id);
            }
            return ids;
        }

        async function addPost(userId: string, createdAt: string) {
            const postId = randomUUID();
            await ensurePost(postId, userId);
            const { id } = await dataSource.getRepository(Activity).save(
                dataSource.getRepository(Activity).create({
                    type: ActivityType.POST,
                    profileUserId: userId,
                    postId,
                    statisticsTargetId: null,
                }),
            );
            await dataSource.query(
                "UPDATE activity SET createdAt = ? WHERE id = ?",
                [createdAt, id],
            );
            return { id, postId };
        }

        const following = (extra: object = {}) => ({
            criteria: ActivityFeedCriteria.FOLLOWING,
            ...extra,
        });

        it("walks every activity once and keeps the pages stable when new ones arrive", async () => {
            const [a, b] = [randomUUID(), randomUUID()];
            await ensureProfile(a);
            await ensureProfile(b);
            const first = await addFollows(a, "2026-01-01", 5);
            const second = await addFollows(b, "2026-01-02", 3);
            const third = await addFollows(a, "2026-01-03", 4);
            const feed = createFeed([a, b]);

            const page1 = await feed.findGroups(
                "viewer",
                following({ limit: 1 }),
            );
            expect(page1.data).toHaveLength(1);
            expect(page1.data[0]).toMatchObject({
                day: "2026-01-03",
                totalCount: 4,
            });
            expect(page1.hasNextPage).toBe(true);

            const [added] = await addFollows(a, "2026-01-03", 1, 20);
            const refreshed = await feed.findGroups(
                "viewer",
                following({ limit: 1 }),
            );
            // Likes and comments are stored on `id`: it must survive the new activity.
            expect(refreshed.data[0].id).toBe(page1.data[0].id);
            expect(refreshed.data[0].activities[0].id).toBe(added);
            expect(refreshed.data[0].totalCount).toBe(5);

            const seen = page1.data.flatMap((g) =>
                g.activities.map((x) => x.id),
            );
            let cursor = page1.nextCursor;
            while (cursor) {
                const page = await feed.findGroups(
                    "viewer",
                    following({ limit: 1, cursor }),
                );
                seen.push(
                    ...page.data.flatMap((g) => g.activities.map((x) => x.id)),
                );
                cursor = page.nextCursor;
            }
            expect(seen).toHaveLength(12);
            expect(new Set(seen)).toEqual(
                new Set([...first, ...second, ...third]),
            );
        });

        it("brings post captures and leaves deleted posts out", async () => {
            const author = randomUUID();
            await ensureProfile(author);
            const kept = await addPost(author, "2026-01-01 10:00:00.000000");
            const deleted = await addPost(author, "2026-01-01 11:00:00.000000");
            await dataSource.query(
                "UPDATE post SET deletedAt = NOW(6) WHERE id = ?",
                [deleted.postId],
            );

            const { data } = await createFeed([author]).findGroups(
                "viewer",
                following(),
            );
            expect(data.map((group) => group.id)).toEqual([kept.id]);
            expect(data[0].activities[0].post?.captures).toHaveLength(1);
        });

        it("hides private library entries from other people", async () => {
            const owner = randomUUID();
            await ensureProfile(owner);
            await ensureGameWithCover(99510001, "Hidden game");
            const entryId = randomUUID();
            await dataSource.query(
                "INSERT INTO collection_entry (id, libraryUserId, gameId, visibility) VALUES (?, ?, ?, ?)",
                [entryId, owner, 99510001, LibraryVisibility.Private],
            );
            const { id } = await dataSource.getRepository(Activity).save(
                dataSource.getRepository(Activity).create({
                    type: ActivityType.COLLECTION_ENTRY,
                    profileUserId: owner,
                    collectionEntryId: entryId,
                    statisticsTargetId: null,
                }),
            );
            const feed = createFeed([owner]);
            const other = randomUUID();
            // Hidden after the scan: the load checks again.
            expect((await service.findScanned([id], other)).size).toBe(0);
            expect((await service.findScanned([id], owner)).size).toBe(1);
            expect((await feed.findGroups(other, following())).data).toEqual(
                [],
            );
            expect(
                await feed.findHighlights(
                    other,
                    ActivityFeedCriteria.FOLLOWING,
                ),
            ).toEqual({ games: [], people: [] });
            expect(
                (await feed.findGroups(owner, following())).data,
            ).toHaveLength(1);
        });

        it("ranks highlighted games by people and leaves the viewer out of the people", async () => {
            const [a, b] = [randomUUID(), randomUUID()];
            await ensureProfile(a);
            await ensureProfile(b);
            for (const id of [99510002, 99510003])
                await ensureGameWithCover(id, `Game ${id}`);
            const review = async (userId: string, gameId: number) => {
                const entryId = randomUUID();
                const reviewId = randomUUID();
                await dataSource.query(
                    "INSERT INTO collection_entry (id, libraryUserId, gameId) VALUES (?, ?, ?)",
                    [entryId, userId, gameId],
                );
                await dataSource.query(
                    "INSERT INTO review (id, profileUserId, gameId, content, rating, collectionEntryId) VALUES (?, ?, ?, 'Review', 4, ?)",
                    [reviewId, userId, gameId, entryId],
                );
                await dataSource.getRepository(Activity).save(
                    dataSource.getRepository(Activity).create({
                        type: ActivityType.REVIEW,
                        profileUserId: userId,
                        reviewId,
                        statisticsTargetId: null,
                    }),
                );
            };
            await review(a, 99510002);
            await review(b, 99510002);
            await review(b, 99510003);

            const highlights = await createFeed([a, b]).findHighlights(
                a,
                ActivityFeedCriteria.FOLLOWING,
            );
            expect(
                highlights.games.map(({ game, playersCount }) => [
                    Number(game.id),
                    playersCount,
                ]),
            ).toEqual([
                [99510002, 2],
                [99510003, 1],
            ]);
            expect(highlights.people.map((p) => p.profile.userId)).toEqual([b]);
        });

        it("rejects the following feed without a session", async () => {
            await expect(
                createFeed([]).findGroups(undefined, following()),
            ).rejects.toThrow(HttpException);
        });
    });
});
