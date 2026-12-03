import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { IgdbPlaytimeSyncService } from "../../sync/igdb/playtime/igdb-playtime-sync.service";
import { GameTimeToBeatDto } from "../dto/find-game-playtime.dto";
import { IGDBTimeToBeatPlaytime } from "../../sync/igdb/igdb.types";
import { GameTimeToBeat } from "../../guild/entities/game-time-to-beat.entity";
import { GUILD_TTB_TTL_DAYS } from "../../guild/guild-time-to-beat.service";
import { DAY_MS } from "../../guild/guild.constants";
import { Game } from "../../game/game-repository/entities/game.entity";
import dayjs from "dayjs";

const toDto = (source: IGDBTimeToBeatPlaytime): GameTimeToBeatDto => ({
    createdAt: dayjs(source.created_at * 1000).toDate(),
    updatedAt: dayjs(source.updated_at * 1000).toDate(),
    completionist: source.completely,
    mainPlusSides: source.normally,
    main: source.hastily,
    gameId: source.game_id,
    submitCount: source.count,
    id: source.id,
});

const isNegativeCacheRow = (row: GameTimeToBeat): boolean =>
    row.hastilySeconds == null &&
    row.normallySeconds == null &&
    row.completelySeconds == null;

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
    private readonly logger = new Logger(TimeToBeatService.name);

    constructor(
        private readonly igdbPlaytimeSyncService: IgdbPlaytimeSyncService,
        @InjectRepository(GameTimeToBeat)
        private readonly ttbRepository: Repository<GameTimeToBeat>,
        @InjectRepository(Game)
        private readonly gameRepository: Repository<Game>,
    ) {}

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

        const now = new Date();
        const staleBefore = now.getTime() - GUILD_TTB_TTL_DAYS * DAY_MS;
        const cachedRows = await this.ttbRepository.find({
            where: { gameId: In(ids) },
        });
        const cachedByGameId = new Map<number, GameTimeToBeat>(
            cachedRows.map((row) => [Number(row.gameId), row]),
        );

        const dtosByGameId = new Map<number, GameTimeToBeatDto>();
        const idsToFetch: number[] = [];

        for (const id of ids) {
            const row = cachedByGameId.get(id);
            if (row && row.fetchedAt.getTime() >= staleBefore) {
                if (isNegativeCacheRow(row)) {
                    continue;
                }
                if (row.igdbId != null) {
                    dtosByGameId.set(id, rowToDto(row));
                    continue;
                }
            }
            idsToFetch.push(id);
        }

        if (idsToFetch.length > 0) {
            const fetched =
                await this.igdbPlaytimeSyncService.getTimesToBeat(idsToFetch);
            const fetchedByGameId = new Map<number, IGDBTimeToBeatPlaytime>();
            for (const item of fetched) {
                fetchedByGameId.set(item.game_id, item);
                dtosByGameId.set(item.game_id, toDto(item));
            }
            await this.persistCacheEntries(idsToFetch, fetchedByGameId, now);
        }

        return ids.flatMap((id) => {
            const dto = dtosByGameId.get(id);
            return dto ? [dto] : [];
        });
    }

    private async persistCacheEntries(
        idsToFetch: number[],
        fetchedByGameId: Map<number, IGDBTimeToBeatPlaytime>,
        now: Date,
    ) {
        try {
            const existingGames = await this.gameRepository.find({
                where: { id: In(idsToFetch) },
                select: { id: true },
            });
            if (existingGames.length === 0) return;

            const upserts = existingGames.map(({ id }) => {
                const gameId = Number(id);
                const source = fetchedByGameId.get(gameId);
                return this.ttbRepository.create({
                    gameId,
                    igdbId: source?.id ?? null,
                    hastilySeconds: source?.hastily ?? null,
                    normallySeconds: source?.normally ?? null,
                    completelySeconds: source?.completely ?? null,
                    submitCount: source?.count ?? 0,
                    igdbCreatedAt:
                        source?.created_at != null
                            ? new Date(source.created_at * 1000)
                            : null,
                    igdbUpdatedAt:
                        source?.updated_at != null
                            ? new Date(source.updated_at * 1000)
                            : null,
                    fetchedAt: now,
                });
            });
            await this.ttbRepository.upsert(upserts, ["gameId"]);
        } catch (error) {
            this.logger.warn(
                `Failed to persist TTB cache entries: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }
}
