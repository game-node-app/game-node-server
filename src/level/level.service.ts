import { HttpException, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { UserLevel } from "./entities/user-level.entity";
import { EntityManager, Repository } from "typeorm";
import {
    BASE_LEVEL_UP_COST,
    LevelActivitiesToIncreaseAmountMap,
    LevelIncreaseActivities,
} from "./level.constants";

@Injectable()
export class LevelService {
    private readonly currentMaximumLevel = 50;
    /**
     * The base amount to multiply the current user-level requirement when a user levels up
     * @private
     */
    private readonly baseLevelUpCostMultiplier = 1.2;

    constructor(
        @InjectRepository(UserLevel)
        private readonly userLevelRepository: Repository<UserLevel>,
    ) {}

    /**
     * Important: do not expose this.
     * @param userId
     */
    async findOneOrCreateByUserId(
        userId: string,
        repository = this.userLevelRepository,
    ): Promise<UserLevel> {
        const entity = await this.findByUserId(userId, repository);

        if (entity == undefined) {
            return this.create(userId, repository);
        }

        return entity;
    }

    private findByUserId(userId: string, repository: Repository<UserLevel>) {
        return repository.findOne({
            where: {
                userId,
            },
            // Serializes concurrent exp grants when called inside a transaction
            lock: repository.queryRunner?.isTransactionActive
                ? { mode: "pessimistic_write" }
                : undefined,
        });
    }

    async findOneByUserIdOrFail(userId: string) {
        const entity = await this.findOneOrCreateByUserId(userId);
        if (!entity) throw new HttpException("Not available.", 404);
        return entity;
    }

    async create(userId: string, repository = this.userLevelRepository) {
        try {
            return await repository.save({
                userId,
                profile: {
                    userId,
                },
            });
        } catch (error) {
            // Two concurrent first grants can both miss the row; the loser reads the winner's.
            const existing = await this.findByUserId(userId, repository);
            if (existing) return existing;
            throw error;
        }
    }

    /**
     * @param manager - must be in a transaction: the row lock keeps concurrent grants from overwriting each other
     */
    async increaseExp(userId: string, amount: number, manager: EntityManager) {
        const repository = manager.getRepository(UserLevel);
        const userLevelEntity = await this.findOneOrCreateByUserId(
            userId,
            repository,
        );
        const updatedUserLevelEntity = repository.create(userLevelEntity);
        updatedUserLevelEntity.currentLevelExp +=
            amount * userLevelEntity.expMultiplier;

        while (
            updatedUserLevelEntity.currentLevel < this.currentMaximumLevel &&
            updatedUserLevelEntity.currentLevelExp >=
                updatedUserLevelEntity.levelUpExpCost
        ) {
            updatedUserLevelEntity.currentLevelExp -=
                updatedUserLevelEntity.levelUpExpCost;
            updatedUserLevelEntity.currentLevel += 1;
            updatedUserLevelEntity.levelUpExpCost = this.getLevelUpExpCost(
                updatedUserLevelEntity.currentLevel,
            );
        }
        // At the maximum level the bar stays full instead of banking exp.
        if (updatedUserLevelEntity.currentLevel >= this.currentMaximumLevel) {
            updatedUserLevelEntity.currentLevelExp = Math.min(
                updatedUserLevelEntity.currentLevelExp,
                updatedUserLevelEntity.levelUpExpCost,
            );
        }

        await repository.save(updatedUserLevelEntity);
    }

    async registerLevelExpIncreaseActivity(
        userId: string,
        activity: LevelIncreaseActivities,
        manager: EntityManager,
    ) {
        await this.increaseExp(
            userId,
            LevelActivitiesToIncreaseAmountMap[activity],
            manager,
        );
    }

    /**
     * Retrieves the levelUpExpCost to reach a new level based on the provided level.
     * @param level
     * @private
     */
    private getLevelUpExpCost(level: number) {
        const maxLevelCostMultiplier = level / this.currentMaximumLevel - 0.5;
        const baseCurrentLevelCost = level * BASE_LEVEL_UP_COST;
        // Whole by construction; rounding drops float dust.
        return Math.round(
            baseCurrentLevelCost *
                (this.baseLevelUpCostMultiplier + maxLevelCostMultiplier),
        );
    }
}
