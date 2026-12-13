import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { UserOnboarding } from "./entities/user-onboarding.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
import { PreferredPlatformService } from "../preferred-platform/preferred-platform.service";
import { AchievementsProgressService } from "../achievements/achievements-progress.service";
import { LevelService } from "../level/level.service";
import {
    FIRST_SHELF_ACHIEVEMENT_ID,
    FIRST_SHELF_REQUIRED_GAMES,
    OnboardingStatus,
    OnboardingStep,
    PC_PLATFORM_ID,
} from "./onboarding.constants";
import type { DeepPartial } from "typeorm";
import type { OnboardingStateDto } from "./dto/onboarding-state.dto";
import type { UpdateOnboardingDto } from "./dto/update-onboarding.dto";
import type {
    OnboardingGamesDto,
    OnboardingGamesResultDto,
} from "./dto/onboarding-games.dto";
import type {
    CompleteOnboardingDto,
    OnboardingCompletionDto,
    OnboardingMilestoneDto,
} from "./dto/onboarding-complete.dto";

const toStateDto = (row: UserOnboarding): OnboardingStateDto => ({
    status: row.status,
    step: row.step,
    focusModes: row.focusModes ?? [],
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
});

/** A user from before the flow exists: nothing to do, never shown the wizard. */
const legacyState = (): OnboardingStateDto => ({
    status: OnboardingStatus.COMPLETED,
    step: OnboardingStep.DONE,
    focusModes: [],
    completedAt: null,
});

/**
 * An entry needs a platform it was bought on. The onboarding guesses one: the user's preferred
 * platform first, then PC, then whatever the game lists first.
 */
export function chooseOnboardingPlatform(
    gamePlatformIds: number[],
    preferredPlatformIds: number[],
): number {
    const preferred = gamePlatformIds.find((id) =>
        preferredPlatformIds.includes(id),
    );
    if (preferred !== undefined) return preferred;
    if (gamePlatformIds.includes(PC_PLATFORM_ID)) return PC_PLATFORM_ID;
    return gamePlatformIds[0] ?? PC_PLATFORM_ID;
}

/**
 * Account-level onboarding state shared by every client, plus the games picked in the flow and its
 * inaugural milestone. A missing row means a legacy user, never a new one.
 */
@Injectable()
export class OnboardingService {
    private readonly logger = new Logger(OnboardingService.name);

    constructor(
        @InjectRepository(UserOnboarding)
        private readonly repository: Repository<UserOnboarding>,
        @InjectRepository(Game)
        private readonly gameRepository: Repository<Game>,
        private readonly collectionsEntriesService: CollectionsEntriesService,
        private readonly preferredPlatformService: PreferredPlatformService,
        private readonly achievementsProgressService: AchievementsProgressService,
        private readonly levelService: LevelService,
    ) {}

    async findState(userId: string): Promise<OnboardingStateDto> {
        const row = await this.repository.findOneBy({ profileUserId: userId });
        return row ? toStateDto(row) : legacyState();
    }

    async update(
        userId: string,
        dto: UpdateOnboardingDto,
    ): Promise<OnboardingStateDto> {
        const row = await this.repository.findOneBy({ profileUserId: userId });
        const isCompleted = row?.status === OnboardingStatus.COMPLETED;
        const changes: DeepPartial<UserOnboarding> = {
            profileUserId: userId,
            status: isCompleted
                ? OnboardingStatus.COMPLETED
                : (dto.status ?? row?.status ?? OnboardingStatus.IN_PROGRESS),
        };
        // A completed row keeps its status and step; only its focus modes may still change.
        if (!isCompleted && dto.step !== undefined) changes.step = dto.step;
        if (dto.focusModes !== undefined) changes.focusModes = dto.focusModes;
        else if (row === null) changes.focusModes = [];

        // MySQL validates the INSERT half of an upsert first, and focusModes has no default: a partial
        // change of an existing row must be a plain update.
        if (row) {
            await this.repository.update({ profileUserId: userId }, changes);
        } else {
            await this.repository.upsert(changes, ["profileUserId"]);
        }
        return this.findState(userId);
    }

    async saveGames(
        userId: string,
        dto: OnboardingGamesDto,
    ): Promise<OnboardingGamesResultDto> {
        const games = await this.gameRepository.find({
            select: { id: true, platforms: { id: true } },
            where: { id: In(dto.picks.map(({ gameId }) => gameId)) },
            relations: { platforms: true },
        });
        const platformsByGameId = new Map(
            games.map((game) => [game.id, game.platforms.map(({ id }) => id)]),
        );
        const preferredPlatformIds = (
            await this.preferredPlatformService.findAllActiveByUserId(userId)
        ).map(({ platform }) => platform.id);

        let savedCount = 0;
        const createdGameIds: number[] = [];
        // Sequential on purpose: every write serializes on the user's library row.
        for (const pick of dto.picks) {
            const gamePlatformIds = platformsByGameId.get(pick.gameId);
            // An unknown game id is skipped; the client may hold a stale id.
            if (gamePlatformIds === undefined) continue;
            const platformIds = [
                chooseOnboardingPlatform(gamePlatformIds, preferredPlatformIds),
            ];
            const existing =
                await this.collectionsEntriesService.findOneByUserIdAndGameId(
                    userId,
                    pick.gameId,
                );
            let changed = false;

            if (!existing) {
                await this.collectionsEntriesService.createOrUpdate(userId, {
                    gameId: pick.gameId,
                    collectionIds: [],
                    platformIds,
                    status: pick.status,
                });
                createdGameIds.push(pick.gameId);
                changed = true;
            } else if (existing.status !== pick.status) {
                // Only the status moves: the stored platforms, collections and dates go back as-is,
                // so an imported entry keeps everything the import gave it.
                await this.collectionsEntriesService.createOrUpdate(userId, {
                    gameId: pick.gameId,
                    collectionIds:
                        existing.collectionsMap?.map(
                            ({ collectionId }) => collectionId,
                        ) ?? [],
                    platformIds:
                        existing.ownedPlatforms.length > 0
                            ? existing.ownedPlatforms.map(({ id }) => id)
                            : platformIds,
                    status: pick.status,
                    visibility: existing.visibility,
                    finishedAt: existing.finishedAt ?? undefined,
                    startedAt: existing.startedAt ?? undefined,
                });
                changed = true;
            }

            if ((existing?.isFavorite ?? false) !== pick.isFavorite) {
                await this.collectionsEntriesService.changeFavoriteStatus(
                    userId,
                    pick.gameId,
                    pick.isFavorite,
                );
                changed = true;
            }
            if (changed) savedCount += 1;
        }

        return {
            savedCount,
            createdGameIds,
            totalGames: await this.countLibraryGames(userId),
        };
    }

    /**
     * Finishes the flow in one call: persisted state, the inaugural milestone when the library is
     * big enough, and the level after the milestone's exp landed. Idempotent.
     */
    async complete(
        userId: string,
        dto: CompleteOnboardingDto,
    ): Promise<OnboardingCompletionDto> {
        const existing = await this.repository.findOneBy({
            profileUserId: userId,
        });
        const completedAt = existing?.completedAt ?? new Date();
        const focusModes = dto.focusModes ?? existing?.focusModes ?? [];

        await this.repository.upsert(
            {
                profileUserId: userId,
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                completedAt,
                focusModes,
            },
            ["profileUserId"],
        );

        const totalGames = await this.countLibraryGames(userId);
        const milestone = await this.unlockMilestone(userId, totalGames);
        const level = await this.levelService.findOneByUserIdOrFail(userId);

        return {
            state: {
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                focusModes,
                completedAt: completedAt.toISOString(),
            },
            totalGames,
            milestone,
            level: {
                currentLevel: level.currentLevel,
                currentLevelExp: level.currentLevelExp,
                levelUpExpCost: level.levelUpExpCost,
            },
        };
    }

    private async unlockMilestone(
        userId: string,
        totalGames: number,
    ): Promise<OnboardingMilestoneDto> {
        const milestone: OnboardingMilestoneDto = {
            achievementId: FIRST_SHELF_ACHIEVEMENT_ID,
            unlocked: false,
            justUnlocked: false,
            expReward: 0,
            requiredGames: FIRST_SHELF_REQUIRED_GAMES,
        };
        const [definition] =
            await this.achievementsProgressService.findEvaluable({
                id: FIRST_SHELF_ACHIEVEMENT_ID,
            });
        if (!definition) {
            // The seed migration has not run; the flow still completes.
            this.logger.warn(
                `Achievement ${FIRST_SHELF_ACHIEVEMENT_ID} is not published: nothing granted.`,
            );
            return milestone;
        }

        const expReward =
            definition.tiers.find(({ level }) => level === 1)?.expReward ?? 0;
        if (totalGames < FIRST_SHELF_REQUIRED_GAMES) {
            return { ...milestone, expReward };
        }

        const granted = await this.achievementsProgressService.grantTiers(
            userId,
            definition,
            [1],
            "live",
        );
        return {
            ...milestone,
            expReward,
            unlocked: true,
            justUnlocked: granted != null,
        };
    }

    private async countLibraryGames(userId: string) {
        return (await this.collectionsEntriesService.findGameIdsForUser(userId))
            .length;
    }
}
