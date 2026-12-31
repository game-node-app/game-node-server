import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DataSource, In } from "typeorm";
import { DailyPoolService } from "../daily/daily-pool.service";
import { wordSearchLetters } from "../daily/daily-word-search";
import { DuelStore } from "../duel/duel-store";
import { GameCover } from "../game/game-repository/entities/game-cover.entity";
import { igdbImageUrl } from "../guild/guild.constants";
import { buildDuelBoard, DUEL_DEFAULT_SIZE } from "./duel-board";
import type { DuelOptions } from "./duel-board";
import {
    createMatch,
    discard,
    newPlayer,
    select,
    tick,
    timeLimitOf,
    usePower,
    viewOf,
} from "./duel-rules";
import type { DuelCard, DuelMatch, DuelPlayer } from "./duel-rules";
import type {
    WordSearchDuelDto,
    WordSearchDuelHistoryItemDto,
} from "./dto/word-search-duel.dto";
import { WordSearchDuel } from "./entity/word-search-duel.entity";

@Injectable()
export class WordSearchDuelService extends DuelStore<
    DuelPlayer,
    DuelMatch,
    WordSearchDuelDto,
    WordSearchDuel
> {
    protected readonly entity = WordSearchDuel;

    constructor(
        dataSource: DataSource,
        private readonly pool: DailyPoolService,
    ) {
        super(dataSource);
    }

    async create(
        userId: string,
        options: DuelOptions = {},
    ): Promise<WordSearchDuelDto> {
        const board = await this.drawBoard(options);
        return this.open(userId, (now) => {
            const { theme, ...grid } = board;
            return createMatch(
                userId,
                grid,
                theme,
                now,
                Math.random,
                options.difficulty,
            );
        });
    }

    async history(userId: string): Promise<WordSearchDuelHistoryItemDto[]> {
        const duels = await this.ended(userId);
        return duels.map((entry) => ({
            id: entry.id,
            opponentId: entry.opponentId,
            winnerId: entry.winnerId,
            reason: entry.reason as WordSearchDuelHistoryItemDto["reason"],
            found: entry.score,
            opponentFound: entry.opponentScore,
            theme: entry.row.theme,
            finishedAt: entry.finishedAt.toISOString(),
        }));
    }

    async select(id: string, userId: string, path: number[]) {
        return this.change(id, userId, (match, now) =>
            select(match, userId, path, now),
        );
    }

    async usePower(id: string, userId: string, card: DuelCard) {
        return this.change(id, userId, (match, now) =>
            usePower(match, userId, card, now, Math.random),
        );
    }

    async discard(id: string, userId: string, card: DuelCard) {
        return this.change(id, userId, (match) => discard(match, userId, card));
    }

    @Cron("20 4 * * *")
    async removeOld(now = Date.now()) {
        return super.removeOld(now);
    }

    protected tick(match: DuelMatch, viewerId: string | null, now: number) {
        tick(match, viewerId, now, Math.random);
    }

    protected timeLimit(match: DuelMatch) {
        return timeLimitOf(match);
    }

    protected scoreOf(player: DuelPlayer) {
        return player.found.length;
    }

    protected extraRowColumns(match: DuelMatch): Partial<WordSearchDuel> {
        return { theme: match.theme };
    }

    protected extraHistorySelect(): (keyof WordSearchDuel)[] {
        return ["theme"];
    }

    protected needsStateTick(
        match: DuelMatch,
        viewerId: string | null,
        now: number,
    ): boolean {
        if (
            match.status === "active" &&
            match.players.some(
                (player) =>
                    player.effect?.card === "shuffle" &&
                    !player.effect.applied &&
                    now >= player.effect.from,
            )
        )
            return true;
        return super.needsStateTick(match, viewerId, now);
    }

    protected newPlayer(match: DuelMatch, userId: string, now: number) {
        return newPlayer(match, userId, now);
    }

    protected view(
        id: string,
        match: DuelMatch,
        userId: string,
        now: number,
    ): WordSearchDuelDto {
        return { id, ...viewOf(match, userId, now) };
    }

    private async drawBoard(options: DuelOptions) {
        const size = options.size ?? DUEL_DEFAULT_SIZE;
        const titles = (await this.pool.wordSearchCandidates()).flatMap(
            (game) => {
                const letters = wordSearchLetters(game.name, size);
                return letters ? [{ ...game, letters }] : [];
            },
        );
        // One entry per title: a genre join repeats games.
        const board = buildDuelBoard(titles, Math.random, options);
        if (!board) throw new ServiceUnavailableException("No board available");
        const ids = board.words.map((word) => word.gameId!);
        const covers = await this.dataSource.getRepository(GameCover).find({
            where: { game: { id: In(ids) } },
            relations: { game: true },
            select: { id: true, url: true, game: { id: true } },
        });
        return {
            ...board,
            words: board.words.map((word, index) => ({
                ...word,
                coverUrl:
                    igdbImageUrl(
                        covers.find(
                            (cover) => Number(cover.game.id) === ids[index],
                        )?.url,
                        "t_cover_big",
                    ) ?? undefined,
            })),
        };
    }
}
