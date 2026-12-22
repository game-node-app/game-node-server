import { Injectable } from "@nestjs/common";
import { DataSource, In } from "typeorm";
import { BillingService } from "../billing/billing.service";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { igdbImageUrl } from "../guild/guild.constants";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Profile } from "../profile/entities/profile.entity";
import {
    CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD,
    CaptureVisibility,
} from "./captures.constants";
import { loadCaptureReviewUsages } from "./capture-review-usage.util";
import { loadCapturePostUsages } from "./capture-post-usage.util";
import type { CaptureCropDto, CaptureResponseDto } from "./dto/capture.dto";
import { CaptureLike } from "./entities/capture-like.entity";
import { CaptureSave } from "./entities/capture-save.entity";
import { CaptureSpoilerVote } from "./entities/capture-spoiler-vote.entity";
import type { Capture } from "./entities/capture.entity";

/** Who is looking, plus the owners they follow, resolved once per request. */
export interface CaptureViewerContext {
    viewerUserId?: string;
    followedUserIds: ReadonlySet<string>;
}

export interface CaptureHydrationOptions {
    viewerUserId?: string;
    /** Captures pinned to a showcase render with `isPinnedInShowcase`. */
    pinnedCaptureIds?: ReadonlySet<string>;
    /** Pre-resolved supporter ids to skip a duplicate subscription lookup. */
    supporterUserIds?: ReadonlySet<string>;
}

type VisibilityFields = Pick<Capture, "profileUserId" | "visibility">;
type VisibleCaptureFields = VisibilityFields & Pick<Capture, "id">;

/** Owner and followers-only rules shared by the showcase and albums. */
export function isCaptureVisibleToViewer(
    capture: VisibilityFields,
    viewerUserId: string | undefined,
    isFollower: boolean,
): boolean {
    if (viewerUserId && viewerUserId === capture.profileUserId) return true;

    switch (capture.visibility) {
        case CaptureVisibility.PUBLIC:
            return true;
        case CaptureVisibility.FOLLOWERS:
            return Boolean(viewerUserId && isFollower);
        case CaptureVisibility.PRIVATE:
            return false;
        default:
            return false;
    }
}

/** Uploaded for a post, or taken from it, and not published yet. */
export function isCaptureAwaitingPost(
    capture: Pick<Capture, "visibility" | "visibilityOutsidePost">,
): boolean {
    return (
        capture.visibility !== CaptureVisibility.PUBLIC &&
        capture.visibilityOutsidePost != null
    );
}

/** Owner spoilers and community flags both hide the image. */
export function isCaptureSpoiler(
    capture: Pick<Capture, "isSpoiler" | "communitySpoilerFlags">,
): boolean {
    return (
        capture.isSpoiler ||
        capture.communitySpoilerFlags >=
            CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD
    );
}

/**
 * The viewer sees the blur only when the capture is a spoiler and their playtime does not
 * already cover the owner's threshold. Owners never see their own spoiler blurred.
 */
export function computeViewerShouldBlur(
    capture: Pick<
        Capture,
        | "profileUserId"
        | "isSpoiler"
        | "communitySpoilerFlags"
        | "spoilerThresholdMinutes"
    >,
    viewerUserId: string | undefined,
    viewerPlaytimeMinutes: number | null,
): boolean {
    if (viewerUserId && viewerUserId === capture.profileUserId) return false;
    if (!isCaptureSpoiler(capture)) return false;

    if (
        capture.spoilerThresholdMinutes != null &&
        viewerPlaytimeMinutes != null &&
        viewerPlaytimeMinutes >= capture.spoilerThresholdMinutes
    ) {
        return false;
    }

    return true;
}

/**
 * Loads everything a capture render needs (author, game cover, viewer likes/saves/spoiler
 * votes and playtime) in batches, so showcase and album reads stay constant in queries.
 */
@Injectable()
export class CapturesHydrationHelper {
    constructor(
        private readonly dataSource: DataSource,
        private readonly billingService: BillingService,
    ) {}

    /** One follow read for every non-owned author in the batch. */
    async resolveViewerContext(
        viewerUserId: string | undefined,
        ownerUserIds: string[],
    ): Promise<CaptureViewerContext> {
        const followedUserIds = new Set<string>();
        if (viewerUserId) {
            const ownerIds = [...new Set(ownerUserIds)].filter(
                (ownerId) => ownerId !== viewerUserId,
            );
            if (ownerIds.length > 0) {
                const follows = await this.dataSource
                    .getRepository(UserFollow)
                    .find({
                        where: {
                            followerUserId: viewerUserId,
                            followedUserId: In(ownerIds),
                        },
                        select: { followedUserId: true },
                    });
                for (const follow of follows) {
                    followedUserIds.add(follow.followedUserId);
                }
            }
        }

        return { viewerUserId, followedUserIds };
    }

    async isFollowing(
        viewerUserId: string | undefined,
        targetUserId: string,
    ): Promise<boolean> {
        if (!viewerUserId || viewerUserId === targetUserId) return false;

        const follow = await this.dataSource.getRepository(UserFollow).findOne({
            where: {
                followerUserId: viewerUserId,
                followedUserId: targetUserId,
            },
            select: { id: true },
        });
        return Boolean(follow);
    }

    /** Ids of the captures the viewer may see; one follow read unless a context is passed. */
    async visibleCaptureIds(
        captures: VisibleCaptureFields[],
        viewerUserId: string | undefined,
        viewerContext?: CaptureViewerContext,
    ): Promise<Set<string>> {
        if (captures.length === 0) return new Set();

        let context = viewerContext;
        if (!context) {
            const followerCheckOwners = captures
                .filter(
                    (capture) =>
                        capture.visibility === CaptureVisibility.FOLLOWERS &&
                        capture.profileUserId !== viewerUserId,
                )
                .map((capture) => capture.profileUserId);
            context =
                followerCheckOwners.length > 0
                    ? await this.resolveViewerContext(
                          viewerUserId,
                          followerCheckOwners,
                      )
                    : { viewerUserId, followedUserIds: new Set<string>() };
        }

        return new Set(
            captures
                .filter((capture) =>
                    isCaptureVisibleToViewer(
                        capture,
                        context.viewerUserId,
                        context.followedUserIds.has(capture.profileUserId),
                    ),
                )
                .map((capture) => capture.id),
        );
    }

    async hydrateOne(
        capture: Capture,
        options: CaptureHydrationOptions = {},
    ): Promise<CaptureResponseDto> {
        const hydrated = await this.hydrateMany([capture], options);
        return hydrated.get(capture.id)!;
    }

    /** Hydrates a batch of captures, preserving order in the returned map by capture id. */
    async hydrateMany(
        captures: Capture[],
        options: CaptureHydrationOptions = {},
    ): Promise<Map<string, CaptureResponseDto>> {
        const result = new Map<string, CaptureResponseDto>();
        if (captures.length === 0) return result;

        const captureIds = [...new Set(captures.map((capture) => capture.id))];
        const authorIds = [
            ...new Set(captures.map((capture) => capture.profileUserId)),
        ];
        const gameIds = [
            ...new Set(
                captures
                    .map((capture) => capture.gameId)
                    .filter((gameId): gameId is number => gameId != null),
            ),
        ];
        const viewerUserId = options.viewerUserId;

        const [
            profiles,
            supporterIds,
            games,
            likes,
            saves,
            votes,
            playtimes,
            reviewUsagesByCapture,
            postUsagesByCapture,
        ] = await Promise.all([
            authorIds.length > 0
                ? this.dataSource.getRepository(Profile).find({
                      select: {
                          userId: true,
                          username: true,
                          avatar: {
                              id: true,
                              filename: true,
                              extension: true,
                          },
                      },
                      where: { userId: In(authorIds) },
                      relations: { avatar: true },
                  })
                : Promise.resolve([]),
            options.supporterUserIds
                ? Promise.resolve(options.supporterUserIds)
                : this.billingService.findSupporterUserIdsIn(authorIds),
            gameIds.length > 0
                ? this.dataSource.getRepository(Game).find({
                      select: {
                          id: true,
                          name: true,
                          cover: { id: true, url: true },
                      },
                      where: { id: In(gameIds) },
                      relations: { cover: true },
                  })
                : Promise.resolve([]),
            viewerUserId
                ? this.dataSource.getRepository(CaptureLike).find({
                      where: {
                          profileUserId: viewerUserId,
                          captureId: In(captureIds),
                      },
                      select: { captureId: true },
                  })
                : Promise.resolve([]),
            viewerUserId
                ? this.dataSource.getRepository(CaptureSave).find({
                      where: {
                          profileUserId: viewerUserId,
                          captureId: In(captureIds),
                      },
                      select: { captureId: true },
                  })
                : Promise.resolve([]),
            viewerUserId
                ? this.dataSource.getRepository(CaptureSpoilerVote).find({
                      where: {
                          profileUserId: viewerUserId,
                          captureId: In(captureIds),
                      },
                      select: { captureId: true },
                  })
                : Promise.resolve([]),
            viewerUserId && gameIds.length > 0
                ? this.dataSource.getRepository(UserPlaytime).find({
                      where: {
                          profileUserId: viewerUserId,
                          gameId: In(gameIds),
                      },
                      select: {
                          gameId: true,
                          totalPlaytimeSeconds: true,
                      },
                  })
                : Promise.resolve([]),
            loadCaptureReviewUsages(this.dataSource, captures, viewerUserId),
            loadCapturePostUsages(this.dataSource, captures, viewerUserId),
        ]);

        const profileById = new Map(
            profiles.map((profile) => [profile.userId, profile]),
        );
        const gameById = new Map(games.map((game) => [Number(game.id), game]));
        const likedIds = new Set(likes.map((like) => like.captureId));
        const savedIds = new Set(saves.map((save) => save.captureId));
        const votedIds = new Set(votes.map((vote) => vote.captureId));

        // One row per source/platform; the largest total is the best playtime estimate.
        const playtimeSecondsByGame = new Map<number, number>();
        for (const playtime of playtimes) {
            const gameId = Number(playtime.gameId);
            playtimeSecondsByGame.set(
                gameId,
                Math.max(
                    playtimeSecondsByGame.get(gameId) ?? 0,
                    playtime.totalPlaytimeSeconds ?? 0,
                ),
            );
        }

        for (const capture of captures) {
            const profile = profileById.get(capture.profileUserId);
            const game =
                capture.gameId != null
                    ? gameById.get(Number(capture.gameId))
                    : undefined;
            // No recorded playtime is not 0 minutes: keep null so thresholds stay meaningful.
            const playtimeSeconds =
                viewerUserId && capture.gameId != null
                    ? playtimeSecondsByGame.get(Number(capture.gameId))
                    : undefined;
            const viewerPlaytimeMinutes =
                playtimeSeconds === undefined
                    ? null
                    : Math.floor(playtimeSeconds / 60);

            result.set(capture.id, {
                id: capture.id,
                profileUserId: capture.profileUserId,
                gameId: capture.gameId,
                platformId: capture.platformId,
                platformLabel: capture.platformLabel,
                // Callers only hydrate `ready` rows, so the rendition key always exists.
                storageKey: capture.storageKey!,
                imageUrl: capture.storageKey!,
                previewImageUrl: capture.previewStorageKey ?? null,
                originalFilename: capture.originalFilename,
                originalFormat: capture.originalFormat,
                mimeType: capture.mimeType,
                sizeBytes: capture.sizeBytes,
                width: capture.width,
                height: capture.height,
                capturedAt: capture.capturedAt,
                playtimeMinutesAtCapture: capture.playtimeMinutesAtCapture,
                playtimeSource: capture.playtimeSource,
                achievementName: capture.achievementName,
                achievementUnlockedOffsetMinutes:
                    capture.achievementUnlockedOffsetMinutes,
                caption: capture.caption,
                moments: capture.moments ?? [],
                crop: (capture.crop ?? null) as CaptureCropDto | null,
                palette: capture.palette ?? [],
                isSpoiler: capture.isSpoiler,
                spoilerThresholdMinutes: capture.spoilerThresholdMinutes,
                communitySpoilerFlags: capture.communitySpoilerFlags,
                visibility: capture.visibility,
                source: capture.source,
                detectionNote: capture.detectionNote,
                likesCount: capture.likesCount,
                commentsCount: capture.commentsCount,
                savesCount:
                    options.viewerUserId === capture.profileUserId
                        ? capture.savesCount
                        : null,
                createdAt: capture.createdAt,
                updatedAt: capture.updatedAt,
                game: game
                    ? {
                          id: Number(game.id),
                          name: game.name,
                          coverUrl: igdbImageUrl(
                              game.cover?.url,
                              "t_cover_big",
                          ),
                      }
                    : null,
                author: profile
                    ? {
                          userId: profile.userId,
                          username: profile.username,
                          avatarUrl: profile.avatar
                              ? `${profile.avatar.filename}.${profile.avatar.extension}`
                              : null,
                          isSupporter: supporterIds.has(profile.userId),
                      }
                    : null,
                isLikedByViewer: likedIds.has(capture.id),
                isSavedByViewer: savedIds.has(capture.id),
                isPinnedInShowcase:
                    options.pinnedCaptureIds?.has(capture.id) ?? false,
                viewerShouldBlur: computeViewerShouldBlur(
                    capture,
                    viewerUserId,
                    viewerPlaytimeMinutes,
                ),
                viewerPlaytimeMinutes,
                hasViewerFlaggedSpoiler: votedIds.has(capture.id),
                ...(viewerUserId === capture.profileUserId
                    ? {
                          isAwaitingPost: isCaptureAwaitingPost(capture),
                          reviewUsages:
                              reviewUsagesByCapture.get(
                                  capture.id.toLowerCase(),
                              ) ?? [],
                          postUsages:
                              postUsagesByCapture.get(
                                  capture.id.toLowerCase(),
                              ) ?? [],
                      }
                    : {}),
            });
        }

        return result;
    }
}
