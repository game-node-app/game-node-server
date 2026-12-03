import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { GameTimeToBeatDto } from "../dto/find-game-playtime.dto";
import { GameTimeToBeat } from "../../guild/entities/game-time-to-beat.entity";
import {
    GuildTimeToBeatService,
    isNegativeTtbRow,
} from "../../guild/guild-time-to-beat.service";

const rowToDto = (row: GameTimeToBeat): GameTimeToBeatDto => ({
    id: Number(row.igdbId),
    gameId: Number(row.gameId),
    main: row.hastilySeconds ?? (undefined as unknown as number),
    mainPlusSides: row.normallySeconds ?? (undefined as unknown as number),
    completionist: row.completelySeconds ?? (undefined as unknown as number),
    submitCount: row.submitCount,
    createdAt: row.igdbCreatedAt ?? row.fetchedAt,
    updatedAt: row.igdbUpdatedAt ?? row.fetchedAt,
});

@Injectable()
export class TimeToBeatService {
    constructor(private readonly timeToBeatCache: GuildTimeToBeatService) {}

    public async findOneForGameId(gameId: number): Promise<GameTimeToBeatDto> {
        const playtimes = await this.findAllForGameIds([Number(gameId)]);
        if (playtimes.length === 0) {
            throw new HttpException(
                "No TTB found for game.",
                HttpStatus.NOT_FOUND,
            );
        }

        return playtimes[0];
    }

    public async findAllForGameIds(
        gameIds: number[],
    ): Promise<GameTimeToBeatDto[]> {
        const ids = [
            ...new Set(
                gameIds
                    .map((id) => Number(id))
                    .filter((id) => Number.isInteger(id) && id > 0),
            ),
        ];
        if (ids.length === 0) return [];

        const rows = await this.timeToBeatCache.getForGameIds(ids, new Date(), {
            maxBatch: ids.length,
            fallbackOnError: false,
        });

        return ids.flatMap((id) => {
            const row = rows.get(id);
            return row && !isNegativeTtbRow(row) ? [rowToDto(row)] : [];
        });
    }
}
