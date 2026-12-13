import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { Transactional } from "typeorm-transactional";
import { UserOnboarding } from "./entities/user-onboarding.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { CollectionsEntriesService } from "../collections/collections-entries/collections-entries.service";
import { CollectionsEntriesBulkService } from "../collections/collections-entries/bulk/collections-entries-bulk.service";
import { PreferredPlatformService } from "../preferred-platform/preferred-platform.service";
import { AchievementsProgressService } from "../achievements/achievements-progress.service";
import { ObtainedAchievement } from "../achievements/entities/obtained-achievement.entity";
import { LevelService } from "../level/level.service";
import {
    FIRST_SHELF_ACHIEVEMENT_ID,
    FIRST_SHELF_REQUIRED_GAMES,
    OnboardingStatus,
    OnboardingStep,
    PC_PLATFORM_ID,
} from "./onboarding.constants";
import type { DeepPartial, EntityManager } from "typeorm";
import type { GrantedTier } from "../achievements/achievements-progress.service";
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
        private readonly collectionsEntriesBulkService: CollectionsEntriesBulkService,
        private readonly preferredPlatformService: PreferredPlatformService,
        private readonly achievementsProgressService: AchievementsProgressService,
        private readonly levelService: LevelService,
    ) {}

    async findState(userId: string): Promise<OnboardingStateDto> {
        const row = await this.repository.findOneBy({ profileUserId: userId });
        return row ? toStateDto(row) : legacyState();
    }

    /**
     * Never overwrites a completion committed meanwhile: the row is created with INSERT IGNORE and
     * then read under a write lock, so the status written here comes after any concurrent complete.
     */
    @Transactional()
    async update(
        userId: string,
        dto: UpdateOnboardingDto,
    ): Promise<OnboardingStateDto> {
        // Same lock order as complete(): create (IGNORE), then read FOR UPDATE, then write.
        // A legacy user gets the sent status, or in progress.
        await this.ensureRow(userId, {
            status: dto.status ?? OnboardingStatus.IN_PROGRESS,
            step: dto.step ?? OnboardingStep.WELCOME,
            focusModes: dto.focusModes ?? [],
        });
        const row = await this.lockRow(userId);

        const isCompleted = row.status === OnboardingStatus.COMPLETED;
        const changes: DeepPartial<UserOnboarding> = {
            status: isCompleted
                ? OnboardingStatus.COMPLETED
                : (dto.status ?? row.status),
        };
        // A completed row keeps its status and step; only its focus modes may still change.
        if (!isCompleted && dto.step !== undefined) changes.step = dto.step;
        if (dto.focusModes !== undefined) changes.focusModes = dto.focusModes;

        await this.repository.update({ profileUserId: userId }, changes);
        return toStateDto(Object.assign(row, changes));
    }

    /**
     * Creates the row when it is missing and locks it either way. INSERT IGNORE alone takes only a
     * shared lock on an existing row, so two callers would deadlock upgrading it; the no-op ON
     * DUPLICATE KEY UPDATE takes the exclusive lock at once.
     */
    private async ensureRow(
        userId: string,
        row: Pick<UserOnboarding, "status" | "step" | "focusModes">,
    ) {
        await this.repository.manager.query(
            `INSERT IGNORE INTO user_onboarding (profileUserId, status, step, focusModes)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE profileUserId = profileUserId`,
            [userId, row.status, row.step, JSON.stringify(row.focusModes)],
        );
    }

    private async lockRow(userId: string): Promise<UserOnboarding> {
        const row = await this.repository.findOne({
            where: { profileUserId: userId },
            lock: { mode: "pessimistic_write" },
        });
        // INSERT IGNORE swallowed a missing profile (foreign key) as a warning.
        if (!row)
            throw new HttpException("Profile not found.", HttpStatus.NOT_FOUND);
        return row;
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

        const picks = dto.picks.flatMap((pick) => {
            const gamePlatformIds = platformsByGameId.get(pick.gameId);
            // An unknown game id is skipped; the client may hold a stale id.
            if (gamePlatformIds === undefined) return [];
            return [
                {
                    gameId: pick.gameId,
                    status: pick.status,
                    isFavorite: pick.isFavorite,
                    platformIds: [
                        chooseOnboardingPlatform(
                            gamePlatformIds,
                            preferredPlatformIds,
                        ),
                    ],
                },
            ];
        });

        const { changed: savedCount, createdGameIds } =
            await this.collectionsEntriesBulkService.saveOnboardingPicks(
                userId,
                picks,
            );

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
        const { state, totalGames, milestone, granted } = await this.finish(
            userId,
            dto,
        );

        // The feed activity and the level only exist once the completion and its grant committed.
        if (granted) {
            this.achievementsProgressService.registerGrantActivity(
                userId,
                granted,
            );
        }
        const level = await this.levelService.findOneByUserIdOrFail(userId);

        return {
            state,
            totalGames,
            milestone,
            level: {
                currentLevel: level.currentLevel,
                currentLevelExp: level.currentLevelExp,
                levelUpExpCost: level.levelUpExpCost,
            },
        };
    }

    /**
     * The completion write and the milestone share one transaction: a failed grant must not leave a
     * completed flow without it.
     */
    @Transactional()
    private async finish(userId: string, dto: CompleteOnboardingDto) {
        await this.ensureRow(userId, {
            status: OnboardingStatus.IN_PROGRESS,
            step: OnboardingStep.WELCOME,
            focusModes: [],
        });
        // The lock serializes two concurrent completions: the second reads the first's row and
        // INSERT IGNORE in the grant path makes it a no-op.
        const row = await this.lockRow(userId);

        const completedAt = row.completedAt ?? new Date();
        const focusModes = dto.focusModes ?? row.focusModes ?? [];
        await this.repository.update(
            { profileUserId: userId },
            {
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                completedAt,
                focusModes,
            },
        );

        const totalGames = await this.countLibraryGames(userId);
        const { milestone, granted } = await this.unlockMilestone(
            this.repository.manager,
            userId,
            totalGames,
        );

        return {
            state: {
                status: OnboardingStatus.COMPLETED,
                step: OnboardingStep.DONE,
                focusModes,
                completedAt: completedAt.toISOString(),
            },
            totalGames,
            milestone,
            granted,
        };
    }

    private async unlockMilestone(
        manager: EntityManager,
        userId: string,
        totalGames: number,
    ): Promise<{
        milestone: OnboardingMilestoneDto;
        granted: GrantedTier | null;
    }> {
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
            return { milestone, granted: null };
        }

        const expReward =
            definition.tiers.find(({ level }) => level === 1)?.expReward ?? 0;
        // A holder whose library shrank below the threshold still holds the milestone.
        const owned = await manager
            .getRepository(ObtainedAchievement)
            .existsBy({
                profileUserId: userId,
                achievementId: FIRST_SHELF_ACHIEVEMENT_ID,
                tier: 1,
            });
        if (owned) {
            return {
                milestone: { ...milestone, expReward, unlocked: true },
                granted: null,
            };
        }
        if (totalGames < FIRST_SHELF_REQUIRED_GAMES) {
            return { milestone: { ...milestone, expReward }, granted: null };
        }

        const granted =
            await this.achievementsProgressService.grantTiersWithManager(
                manager,
                userId,
                definition,
                [1],
                "live",
            );
        return {
            milestone: {
                ...milestone,
                expReward,
                unlocked: true,
                justUnlocked: granted != null,
            },
            granted,
        };
    }

    private async countLibraryGames(userId: string) {
        return this.collectionsEntriesService.countByUserId(userId);
    }
}
