import {
    BadRequestException,
    ForbiddenException,
    Inject,
    Injectable,
    NotFoundException,
    Optional,
    ServiceUnavailableException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { CACHE_MANAGER } from "@nestjs/cache-manager";
import type { Cache } from "cache-manager";
import { days, minutes } from "@nestjs/throttler";
import { DataSource, In, LessThan, Not, Repository } from "typeorm";
import { DailyPuzzle } from "./entity/daily-puzzle.entity";
import { DailyResult } from "./entity/daily-result.entity";
import { DailyPracticeRound } from "./entity/daily-practice-round.entity";
import { DailyDuel } from "../daily-duel/entity/daily-duel.entity";
import {
    addDays,
    DAILY_MAX_ATTEMPTS,
    dailyNextResetAt,
    dailyPoints,
    dailyToday,
    DailyMode,
    DailyStatus,
    practiceRoundsCutoff,
    WORD_SEARCH_DIFFICULTIES,
} from "./daily.constants";
import { renderDailyImage } from "./daily-image";
import type { WordSearchDifficulty } from "./daily.constants";
import {
    evaluateWordSearchPaths,
    WORD_SEARCH_LEVELS,
} from "./daily-word-search";
import type { WordSearchBoards } from "./daily-word-search";
import { summarizeRuns, wordSearchRuns } from "./daily-word-search-runs";
import { assertProgressCanGrow, evaluateDaily } from "./daily-evaluator";
import {
    signDailyImageToken,
    verifyDailyImageToken,
} from "./daily-image-token";
import {
    DailyArchiveRequestDto,
    DailyImportResultsRequestDto,
    DailyPlayRequestDto,
    DailyWordSearchPlayRequestDto,
} from "./dto/daily-request.dto";
import {
    DailyArchiveResponseDto,
    DailyImportResultsResponseDto,
    DailyPlayResponseDto,
    DailyPlayStateDto,
    DailyPuzzleDto,
    DailyRankingSummaryDto,
    DailyResultsResponseDto,
    DailyTodayResponseDto,
    DailyWordSearchPlayResponseDto,
} from "./dto/daily-response.dto";
import { Game } from "../game/game-repository/entities/game.entity";
import { GameKeyword } from "../game/game-repository/entities/game-keyword.entity";
import { GameCover } from "../game/game-repository/entities/game-cover.entity";
import { GameArtwork } from "../game/game-repository/entities/game-artwork.entity";
import { buildPaginationResponse } from "../utils/pagination/buildPaginationResponse";
import { DailyRankingService } from "./daily-ranking.service";
import { GuildQueueService } from "../guild/guild-queue/guild-queue.service";
import type { DailyPuzzleKind } from "./daily.constants";
import type {
    DailyEvaluation,
    DailyGameData,
    DailyNamed,
} from "./daily-evaluator";
import type {
    DailyImageKind,
    DailyImageTokenPayload,
} from "./daily-image-token";

const MODE_ORDER = Object.values(DailyMode);

/** What puzzle lists show; `meta` holds whole word search boards, so lists leave it out. */
const PUZZLE_LIST_COLUMNS = {
    id: true,
    mode: true,
    number: true,
    date: true,
} as const;

// IGDB stores protocol-relative URLs with the size in the path (e.g. //images.igdb.com/.../t_thumb/x.jpg).
const igdbImageUrl = (url: string | undefined, size: string) => {
    if (!url) return null;
    const sized = url.replace(/\/t_[a-z0-9_]+\//, `/${size}/`);
    return sized.startsWith("//") ? `https:${sized}` : sized;
};

const named = (
    items: { id: number; name?: string }[] | undefined,
): DailyNamed[] => [
    ...new Map(
        (items ?? []).map((item) => [
            item.id,
            { id: item.id, name: item.name ?? "" },
        ]),
    ).values(),
];

const toGameData = (game: Game): DailyGameData => ({
    id: game.id,
    name: game.name,
    slug: game.slug,
    year: game.firstReleaseDate
        ? new Date(game.firstReleaseDate).getUTCFullYear()
        : null,
    coverUrl: igdbImageUrl(game.cover?.url, "t_cover_big"),
    franchises: named(game.franchises),
    genres: named(game.genres),
    platforms: named(game.platforms),
    themes: named(game.themes),
    gameModes: named(game.gameModes),
    perspectives: named(game.playerPerspectives),
    gameEngines: named(game.gameEngines),
    companies: named(
        game.involvedCompanies
            ?.filter((involved) => involved.developer || involved.publisher)
            .map((involved) => involved.company),
    ),
});

interface DailyContext {
    games: Map<number, DailyGameData>;
    keywords: Map<number, string>;
}

/** What evaluating a play needs: a daily puzzle or a practice round. */
type DailyAnswerSource = Pick<DailyPuzzle, "gameId" | "mode" | "meta">;

type PlayResult = Pick<
    DailyResult,
    "puzzleId" | "status" | "ranked" | "points"
>;
type PlayOutcome = { saved: DailyResult } | { result: PlayResult };

@Injectable()
export class DailyService {
    private readonly imageSecret: string;
    private readonly inflightImages = new Map<string, Promise<Buffer>>();

    constructor(
        @InjectRepository(DailyPuzzle)
        private readonly puzzleRepository: Repository<DailyPuzzle>,
        @InjectRepository(DailyResult)
        private readonly resultRepository: Repository<DailyResult>,
        private readonly dataSource: DataSource,
        @Inject(CACHE_MANAGER) private readonly cache: Cache,
        configService: ConfigService,
        private readonly rankingService: DailyRankingService,
        @Optional()
        private readonly guildQueueService?: GuildQueueService,
    ) {
        this.imageSecret =
            configService.getOrThrow<string>("DAILY_IMAGE_SECRET");
    }

    async findToday(
        userId?: string,
        wordSearch = true,
    ): Promise<DailyTodayResponseDto> {
        const date = dailyToday();
        const puzzles = await this.puzzleRepository.find({
            select: PUZZLE_LIST_COLUMNS,
            where: {
                date,
                kind: "daily",
                ...(!wordSearch && { mode: Not(DailyMode.WORD_SEARCH) }),
            },
        });
        puzzles.sort(
            (a, b) => MODE_ORDER.indexOf(a.mode) - MODE_ORDER.indexOf(b.mode),
        );
        return {
            date,
            nextResetAt: dailyNextResetAt(date),
            weekly: await this.rankingService.weeklyEntry(userId),
            puzzles: await this.toPuzzleDtos(puzzles, userId),
        };
    }

    async findArchive(
        userId: string | undefined,
        dto: DailyArchiveRequestDto,
    ): Promise<DailyArchiveResponseDto> {
        const [puzzles, total] = await this.puzzleRepository.findAndCount({
            select: PUZZLE_LIST_COLUMNS,
            where: {
                ...(dto.mode !== undefined && { mode: dto.mode }),
                kind: "daily",
                date: LessThan(dailyToday()),
            },
            order: { date: "DESC", id: "ASC" },
            skip: dto.offset,
            take: dto.limit,
        });
        return buildPaginationResponse(
            [await this.toPuzzleDtos(puzzles, userId), total],
            dto,
        );
    }

    async play(
        userId: string | undefined,
        puzzleId: number,
        dto: DailyPlayRequestDto,
    ): Promise<DailyPlayResponseDto> {
        const today = dailyToday();
        const puzzle = await this.puzzleRepository.findOneBy({ id: puzzleId });
        if (!puzzle || puzzle.date > today)
            throw new NotFoundException("Puzzle not found");
        if (puzzle.mode === DailyMode.WORD_SEARCH)
            throw new BadRequestException(
                "Word search is played on its own endpoint",
            );
        const saved = userId
            ? await this.resultRepository.findOneBy({ userId, puzzleId })
            : null;
        // Finished, or an empty play (opening the puzzle on another device): return the saved progress.
        if (
            saved &&
            (saved.status !== DailyStatus.IN_PROGRESS || !dto.guesses.length)
        )
            return this.toPlayResponse(
                puzzle,
                await this.evaluate(puzzle, saved.guesses, saved.hintAt),
                saved.hintAt,
                await this.rankingSummary(userId, puzzle, saved),
            );

        const { guesses } = dto;
        const hintAt = dto.hintAt ?? null;
        // A saved hint is fixed; a new one can't be placed before the guesses already saved.
        if (saved) assertProgressCanGrow(saved, guesses, hintAt);

        const evaluation = await this.evaluate(puzzle, guesses, hintAt);
        // Opening a puzzle without playing it doesn't create a result.
        if (!userId || (!saved && !guesses.length))
            return this.toPlayResponse(puzzle, evaluation, hintAt);

        // The finishing upsert and the ranking recompute commit together behind the
        // profile row lock, so the recompute always reads this transaction's result.
        const outcome: PlayOutcome = await this.dataSource.transaction(
            async (manager) => {
                await manager.query(
                    "SELECT userId FROM profile WHERE userId = ? FOR UPDATE",
                    [userId],
                );
                const current = await manager
                    .getRepository(DailyResult)
                    .findOneBy({ userId, puzzleId });
                // Another request finished it while this one waited for the lock.
                if (
                    current &&
                    (current.status !== DailyStatus.IN_PROGRESS ||
                        !guesses.length)
                )
                    return { saved: current };
                if (current) assertProgressCanGrow(current, guesses, hintAt);

                const finished = evaluation.status !== DailyStatus.IN_PROGRESS;
                // Counted once, while the puzzle is still active: same day for daily, its week for weekly.
                const activeEnd = addDays(
                    puzzle.date,
                    puzzle.kind === "weekly" ? 6 : 0,
                );
                const ranked =
                    finished && today >= puzzle.date && today <= activeEnd;
                const points =
                    ranked && puzzle.kind === "daily"
                        ? dailyPoints(
                              puzzle.mode,
                              evaluation.status,
                              evaluation.attempts,
                          )
                        : 0;
                await manager.getRepository(DailyResult).upsert(
                    {
                        userId,
                        puzzleId,
                        guesses,
                        hintAt,
                        status: evaluation.status,
                        attempts: evaluation.attempts,
                        ranked,
                        points,
                        finishedAt: finished ? new Date() : null,
                    },
                    ["userId", "puzzleId"],
                );
                if (ranked && puzzle.kind === "daily")
                    await this.rankingService.recompute(userId, today, manager);
                return {
                    result: {
                        puzzleId: puzzle.id,
                        status: evaluation.status,
                        ranked,
                        points,
                    },
                };
            },
        );
        if ("saved" in outcome)
            return this.toPlayResponse(
                puzzle,
                await this.evaluate(
                    puzzle,
                    outcome.saved.guesses,
                    outcome.saved.hintAt,
                ),
                outcome.saved.hintAt,
                await this.rankingSummary(userId, puzzle, outcome.saved),
            );
        if (outcome.result.status === DailyStatus.WON)
            this.guildQueueService?.enqueueEvaluation(userId, "daily");
        return this.toPlayResponse(
            puzzle,
            evaluation,
            hintAt,
            await this.rankingSummary(userId, puzzle, outcome.result),
        );
    }

    /**
     * Word search: `guesses` holds the found game ids and `attempts` the words
     * found, replaced by the elapsed seconds once all of them are.
     */
    async playWordSearch(
        userId: string | undefined,
        puzzleId: number,
        dto: DailyWordSearchPlayRequestDto,
    ): Promise<DailyWordSearchPlayResponseDto> {
        const today = dailyToday();
        const puzzle = await this.puzzleRepository.findOneBy({ id: puzzleId });
        if (
            !puzzle ||
            puzzle.date > today ||
            puzzle.mode !== DailyMode.WORD_SEARCH ||
            !puzzle.meta.wordSearch ||
            !puzzle.meta.wordSearchGuest
        )
            throw new NotFoundException("Puzzle not found");
        const paths = dto.paths ?? [];

        if (!userId) {
            const now = Date.now();
            const difficulty = dto.difficulty ?? null;
            const startedAt = !difficulty
                ? null
                : dto.startedAt
                  ? new Date(Math.min(dto.startedAt.getTime(), now))
                  : dto.start || paths.length
                    ? new Date(now)
                    : null;
            const { foundIds, status } = difficulty
                ? evaluateWordSearchPaths(
                      puzzle.meta.wordSearchGuest[difficulty],
                      paths,
                  )
                : { foundIds: [], status: DailyStatus.IN_PROGRESS };
            const won = status === DailyStatus.WON;
            const seconds =
                dto.elapsedSeconds ?? this.elapsedSeconds(startedAt, now);
            return this.toWordSearchResponse(
                puzzle,
                puzzle.meta.wordSearchGuest,
                {
                    difficulty: startedAt ? difficulty : null,
                    foundIds,
                    status,
                    attempts: won ? seconds : foundIds.length,
                    startedAt,
                    finishedAt: won ? new Date(now) : null,
                },
            );
        }

        const boards = puzzle.meta.wordSearch;
        // The profile lock serializes the words of one player, as in `play`.
        const { saved, shown, finishedNow } = await this.dataSource.transaction(
            async (manager) => {
                await manager.query(
                    "SELECT userId FROM profile WHERE userId = ? FOR UPDATE",
                    [userId],
                );
                const results = manager.getRepository(DailyResult);
                const current = await results.findOneBy({ userId, puzzleId });
                const runs = wordSearchRuns(current);
                // Each difficulty is its own play; without one, the unfinished one.
                const difficulty =
                    dto.difficulty ??
                    WORD_SEARCH_DIFFICULTIES.find(
                        (key) => runs[key]?.status === DailyStatus.IN_PROGRESS,
                    ) ??
                    current?.difficulty ??
                    null;
                const run = difficulty ? runs[difficulty] : undefined;
                const untouched = {
                    saved: current,
                    shown: difficulty,
                    finishedNow: false,
                };
                if (
                    !difficulty ||
                    (run && run.status !== DailyStatus.IN_PROGRESS) ||
                    (!run && !dto.start)
                )
                    return untouched;

                const now = new Date();
                const startedAt = run ? new Date(run.startedAt) : now;
                const { foundIds, status } = evaluateWordSearchPaths(
                    boards[difficulty],
                    // Nothing can be found before the grid was revealed.
                    run ? paths : [],
                    run?.guesses ?? [],
                );
                // Nothing new found (a reload or a wrong line): the row would not change.
                if (run && foundIds.length === run.guesses.length)
                    return untouched;
                const finished = status === DailyStatus.WON;
                const attempts = finished
                    ? this.elapsedSeconds(startedAt, now.getTime())
                    : foundIds.length;
                const ranked = finished && today === puzzle.date;
                runs[difficulty] = {
                    guesses: foundIds,
                    status,
                    attempts,
                    points: ranked
                        ? dailyPoints(puzzle.mode, status, attempts, difficulty)
                        : 0,
                    startedAt: startedAt.toISOString(),
                    finishedAt: finished ? now.toISOString() : null,
                };
                const row = {
                    ...summarizeRuns(runs, current?.difficulty ?? difficulty),
                    userId,
                    puzzleId,
                    runs,
                    hintAt: null,
                    ranked: !!current?.ranked || ranked,
                    createdAt: current?.createdAt ?? now,
                };
                await results.upsert(row, ["userId", "puzzleId"]);
                if (ranked)
                    await this.rankingService.recompute(userId, today, manager);
                return {
                    saved: row,
                    shown: difficulty,
                    finishedNow: finished,
                };
            },
        );
        if (finishedNow)
            this.guildQueueService?.enqueueEvaluation(userId, "daily");
        const runs = wordSearchRuns(saved as DailyResult | null);
        const run = shown ? runs[shown] : undefined;
        const levels = WORD_SEARCH_DIFFICULTIES.flatMap((difficulty) => {
            const item = runs[difficulty];
            return item
                ? [
                      {
                          difficulty,
                          status: item.status,
                          attempts: item.attempts,
                          points: item.points,
                      },
                  ]
                : [];
        });
        if (!run)
            return this.toWordSearchResponse(puzzle, boards, {
                difficulty: null,
                foundIds: [],
                status: DailyStatus.IN_PROGRESS,
                attempts: 0,
                startedAt: null,
                finishedAt: null,
                levels,
            });
        return this.toWordSearchResponse(
            puzzle,
            // An imported guest finish was played on the guest board.
            run.status === DailyStatus.WON &&
                !this.hasWords(boards, shown, run.guesses)
                ? puzzle.meta.wordSearchGuest
                : boards,
            {
                difficulty: shown,
                foundIds: run.guesses,
                status: run.status,
                attempts: run.attempts,
                startedAt: new Date(run.startedAt),
                finishedAt: run.finishedAt ? new Date(run.finishedAt) : null,
                levels,
            },
            await this.rankingSummary(userId, puzzle, {
                puzzleId,
                status: run.status,
                ranked: run.points > 0,
                points: run.points,
            }),
        );
    }

    private hasWords(
        boards: WordSearchBoards,
        difficulty: WordSearchDifficulty | null,
        gameIds: number[],
    ) {
        const words = difficulty ? boards[difficulty].words : [];
        return gameIds.every((id) => words.some((word) => word.gameId === id));
    }

    private elapsedSeconds(startedAt: Date | null, now: number) {
        return Math.max(
            1,
            Math.ceil((now - (startedAt?.getTime() ?? now)) / 1000),
        );
    }

    /** The grid stays hidden until the clock starts, and each word's place until it is found. */
    private async toWordSearchResponse(
        puzzle: DailyPuzzle,
        boards: WordSearchBoards,
        play: {
            difficulty: WordSearchDifficulty | null;
            foundIds: number[];
            status: DailyStatus;
            attempts: number;
            startedAt: Date | null;
            finishedAt: Date | null;
            /** Signed in: how each difficulty played so far went. */
            levels?: DailyWordSearchPlayResponseDto["levels"];
        },
        ranking?: DailyRankingSummaryDto,
    ): Promise<DailyWordSearchPlayResponseDto> {
        const level = play.difficulty && WORD_SEARCH_LEVELS[play.difficulty];
        const board = play.difficulty && boards[play.difficulty];
        const found = new Set(play.foundIds);
        const finished = play.status !== DailyStatus.IN_PROGRESS;
        const started = play.startedAt !== null;
        const answer =
            finished && boards === puzzle.meta.wordSearch
                ? (await this.loadContext([puzzle], [])).games.get(
                      puzzle.gameId,
                  )
                : undefined;
        // Boards from before words carried `hidden` hid all of hard, none else.
        const isHidden = (word: { hidden?: boolean }) =>
            word.hidden ?? play.difficulty === "hard";
        const covers = await this.coverUrls(
            started && board
                ? board.words
                      .filter(
                          (word) => found.has(word.gameId) || !isHidden(word),
                      )
                      .map((word) => word.gameId)
                : [],
        );
        return {
            puzzleId: puzzle.id,
            number: puzzle.number,
            date: puzzle.date,
            mode: puzzle.mode,
            maxAttempts: level?.words ?? DAILY_MAX_ATTEMPTS[puzzle.mode],
            attempts: play.attempts,
            status: play.status,
            difficulty: play.difficulty,
            levels: play.levels ?? [],
            theme: (started && board?.theme) || null,
            size: level?.size ?? 0,
            rows: started && board ? board.rows : [],
            words:
                started && board
                    ? board.words.map((word, index) => {
                          const done = found.has(word.gameId);
                          const secret = !done && isHidden(word);
                          const coverUrl = covers.get(word.gameId);
                          return {
                              // A real id would give the hidden title away.
                              gameId: secret ? -(index + 1) : word.gameId,
                              name: secret ? "" : word.name,
                              letters: secret ? "" : word.letters,
                              length: word.letters.length,
                              ...(done && { cells: word.cells }),
                              ...(coverUrl && { coverUrl }),
                          };
                      })
                    : [],
            startedAt: play.startedAt?.toISOString() ?? null,
            finishedAt: play.finishedAt?.toISOString() ?? null,
            ...(answer && {
                answer: {
                    id: answer.id,
                    name: answer.name,
                    slug: answer.slug,
                    coverUrl: answer.coverUrl,
                    year: answer.year,
                },
            }),
            ...(finished && { community: await this.community(puzzle.id) }),
            ...(ranking && { ranking }),
        };
    }

    private async coverUrls(gameIds: number[]) {
        const covers = gameIds.length
            ? await this.dataSource.getRepository(GameCover).find({
                  where: { game: { id: In(gameIds) } },
                  relations: { game: true },
                  select: { id: true, url: true, game: { id: true } },
              })
            : [];
        return new Map(
            covers.map((cover) => [
                Number(cover.game.id),
                igdbImageUrl(cover.url, "t_cover_big"),
            ]),
        );
    }

    async findResults(
        userId: string,
        mode?: DailyMode,
        kind: DailyPuzzleKind = "daily",
    ): Promise<DailyResultsResponseDto> {
        const results = await this.resultRepository.find({
            select: {
                id: true,
                puzzleId: true,
                status: true,
                attempts: true,
                finishedAt: true,
                puzzle: PUZZLE_LIST_COLUMNS,
            },
            where: { userId, puzzle: { kind, ...(mode && { mode }) } },
            relations: { puzzle: true },
            order: { puzzle: { date: "DESC" } },
        });
        return {
            data: results.map((result) => ({
                puzzleId: result.puzzleId,
                mode: result.puzzle.mode,
                number: result.puzzle.number,
                date: result.puzzle.date,
                status: result.status,
                attempts: result.attempts,
                finishedAt: result.finishedAt,
            })),
        };
    }

    /** Imports finished guest plays; results the user already has are kept as they are. */
    async importResults(
        userId: string,
        dto: DailyImportResultsRequestDto,
    ): Promise<DailyImportResultsResponseDto> {
        const puzzleIds = dto.results.map((item) => item.puzzleId);
        if (!puzzleIds.length) return { imported: 0 };
        const today = dailyToday();
        const puzzles = new Map(
            (await this.puzzleRepository.findBy({ id: In(puzzleIds) }))
                .filter((puzzle) => puzzle.date <= today)
                .map((puzzle) => [puzzle.id, puzzle]),
        );
        const existing = await this.resultRepository.findBy({
            userId,
            puzzleId: In(puzzleIds),
        });
        const done = new Set(existing.map((result) => result.puzzleId));
        const context = await this.loadContext(
            [...puzzles.values()],
            dto.results.flatMap((item) => item.guesses),
        );

        let imported = 0;
        let importedWin = false;
        for (const item of dto.results) {
            const puzzle = puzzles.get(item.puzzleId);
            if (!puzzle || done.has(puzzle.id)) continue;
            if (puzzle.mode === DailyMode.WORD_SEARCH) {
                if (await this.importWordSearch(userId, puzzle, item)) {
                    done.add(puzzle.id);
                    imported++;
                    importedWin = true;
                }
                continue;
            }
            const hintAt = item.hintAt ?? null;
            let evaluation: DailyEvaluation;
            try {
                evaluation = this.evaluateWith(
                    context,
                    puzzle,
                    item.guesses,
                    hintAt,
                );
            } catch (error) {
                if (error instanceof BadRequestException) continue;
                throw error;
            }
            if (evaluation.status === DailyStatus.IN_PROGRESS) continue;
            await this.resultRepository.insert({
                userId,
                puzzleId: puzzle.id,
                guesses: item.guesses,
                hintAt,
                status: evaluation.status,
                attempts: evaluation.attempts,
                ranked: false,
                finishedAt: new Date(),
            });
            done.add(puzzle.id);
            imported++;
            importedWin ||= evaluation.status === DailyStatus.WON;
        }
        if (importedWin)
            this.guildQueueService?.enqueueEvaluation(userId, "daily");
        return { imported };
    }

    /** A finished guest word search, kept unranked: its time was measured by the device. */
    private async importWordSearch(
        userId: string,
        puzzle: DailyPuzzle,
        item: DailyImportResultsRequestDto["results"][number],
    ) {
        const { difficulty } = item;
        const board = difficulty && puzzle.meta.wordSearchGuest?.[difficulty];
        if (!board || !item.wordSearchPaths || !item.elapsedSeconds)
            return false;
        let play: ReturnType<typeof evaluateWordSearchPaths>;
        try {
            play = evaluateWordSearchPaths(board, item.wordSearchPaths);
        } catch (error) {
            if (error instanceof BadRequestException) return false;
            throw error;
        }
        if (play.status !== DailyStatus.WON) return false;
        await this.resultRepository.insert({
            userId,
            puzzleId: puzzle.id,
            guesses: play.foundIds,
            hintAt: null,
            status: play.status,
            difficulty,
            attempts: item.elapsedSeconds,
            ranked: false,
            finishedAt: new Date(),
        });
        return true;
    }

    async getImage(token: string): Promise<Buffer> {
        const payload = verifyDailyImageToken(token, this.imageSecret);
        if (!payload) throw new ForbiddenException("Invalid image token");
        const key = `daily:image:v2:${payload.s ?? "p"}:${payload.p}:${payload.k}:${payload.l}`;
        const cached = await this.cache.get<string>(key).catch(() => undefined);
        if (cached) return Buffer.from(cached, "base64");

        // Coalesce concurrent cold misses (e.g. midnight reset) so IGDB + sharp run once.
        const inflight = this.inflightImages.get(key);
        if (inflight) return inflight;

        const work = this.loadAndRenderImage(payload, key).finally(() => {
            this.inflightImages.delete(key);
        });
        this.inflightImages.set(key, work);
        return work;
    }

    private async loadAndRenderImage(
        payload: DailyImageTokenPayload,
        key: string,
    ): Promise<Buffer> {
        const answer =
            payload.s === "r"
                ? await this.practiceAnswer(String(payload.p))
                : payload.s === "d"
                  ? await this.duelAnswer(String(payload.p))
                  : await this.puzzleRepository.findOneBy({
                        id: Number(payload.p),
                    });
        if (!answer)
            throw new NotFoundException(
                payload.s === "r"
                    ? "Practice round not found"
                    : "Puzzle not found",
            );

        // Reuse rendered assets across practice rounds (and daily) for the same game/artwork.
        const assetId =
            payload.k === "cover" ? answer.gameId : answer.meta.artworkId;
        const assetKey = assetId
            ? `daily:image:v2:asset:${payload.k}:${assetId}:${payload.l}`
            : null;
        if (assetKey) {
            const assetHit = await this.cache
                .get<string>(assetKey)
                .catch(() => undefined);
            if (assetHit) {
                void this.cache
                    .set(key, assetHit, days(2))
                    .catch(() => undefined);
                return Buffer.from(assetHit, "base64");
            }
        }

        const url = await this.imageUrl(answer, payload.k);
        if (!url) throw new NotFoundException("Image not found");

        const source = await this.fetchSourceImage(url);
        const image = await renderDailyImage(
            source,
            payload.k,
            payload.l,
            answer.gameId,
        );
        const encoded = image.toString("base64");
        await Promise.all([
            this.cache.set(key, encoded, days(2)).catch(() => undefined),
            assetKey
                ? this.cache
                      .set(assetKey, encoded, days(2))
                      .catch(() => undefined)
                : Promise.resolve(),
        ]);
        return image;
    }

    /** Caches the raw IGDB image briefly so L0..L5 + full only fetch over the network once. */
    private async fetchSourceImage(url: string): Promise<Buffer> {
        const srcKey = `daily:image:v2:src:${url}`;
        const cached = await this.cache
            .get<string>(srcKey)
            .catch(() => undefined);
        if (cached) return Buffer.from(cached, "base64");

        let source: Buffer;
        try {
            const response = await fetch(url);
            if (!response.ok)
                throw new Error(`IGDB answered ${response.status}`);
            source = Buffer.from(await response.arrayBuffer());
        } catch {
            throw new ServiceUnavailableException("Image is unavailable");
        }
        void this.cache
            .set(srcKey, source.toString("base64"), minutes(10))
            .catch(() => undefined);
        return source;
    }

    private async imageUrl(
        puzzle: Pick<DailyPuzzle, "gameId" | "meta">,
        kind: DailyImageKind,
    ) {
        if (kind === "cover") {
            const cover = await this.dataSource
                .getRepository(GameCover)
                .findOneBy({ game: { id: puzzle.gameId } });
            return igdbImageUrl(cover?.url, "t_cover_big_2x");
        }
        // An undefined id would match any row.
        if (!puzzle.meta.artworkId) return null;
        const artwork = await this.dataSource
            .getRepository(GameArtwork)
            .findOneBy({ id: puzzle.meta.artworkId });
        return igdbImageUrl(artwork?.url, "t_1080p");
    }

    /** The answer of one game of a duel, from "<duel id>.<game>". */
    private async duelAnswer(key: string): Promise<DailyAnswerSource | null> {
        const [id, index] = key.split(".");
        const duel = await this.dataSource
            .getRepository(DailyDuel)
            .findOneBy({ id });
        const game = duel?.match.games[Number(index)];
        return game
            ? { mode: duel!.match.mode, gameId: game.gameId, meta: game.meta }
            : null;
    }

    /** The round's answer, or `null` once the round is past its lifetime. */
    private async practiceAnswer(
        roundId: string,
    ): Promise<DailyAnswerSource | null> {
        const round = await this.dataSource
            .getRepository(DailyPracticeRound)
            .findOneBy({ id: roundId });
        return round && round.createdAt >= practiceRoundsCutoff()
            ? round
            : null;
    }

    private async toPuzzleDtos(
        puzzles: DailyPuzzle[],
        userId?: string,
    ): Promise<DailyPuzzleDto[]> {
        const results =
            userId && puzzles.length
                ? await this.resultRepository.findBy({
                      userId,
                      puzzleId: In(puzzles.map((puzzle) => puzzle.id)),
                  })
                : [];
        const byPuzzle = new Map(
            results.map((result) => [result.puzzleId, result]),
        );
        return puzzles.map((puzzle) => {
            const result = byPuzzle.get(puzzle.id);
            return {
                id: puzzle.id,
                mode: puzzle.mode,
                number: puzzle.number,
                date: puzzle.date,
                maxAttempts: DAILY_MAX_ATTEMPTS[puzzle.mode],
                result: result
                    ? { status: result.status, attempts: result.attempts }
                    : undefined,
            };
        });
    }

    /** Evaluates a saved or incoming play against its answer. */
    async evaluate(
        puzzle: DailyAnswerSource,
        guesses: (number | null)[],
        hintAt: number | null,
    ) {
        return this.evaluateWith(
            await this.loadContext([puzzle], guesses),
            puzzle,
            guesses,
            hintAt,
        );
    }

    /** Loads every game and keyword the evaluations need in one go. */
    private async loadContext(
        puzzles: Pick<DailyPuzzle, "gameId" | "meta">[],
        guessIds: (number | null)[],
    ): Promise<DailyContext> {
        const ids = [
            ...new Set([
                ...puzzles.map((puzzle) => puzzle.gameId),
                ...guessIds.filter((id): id is number => id !== null),
            ]),
        ];
        const keywordIds = puzzles.flatMap(
            (puzzle) => puzzle.meta.keywordIds ?? [],
        );
        const games = ids.length
            ? await this.dataSource.getRepository(Game).find({
                  where: { id: In(ids) },
                  relations: {
                      cover: true,
                      franchises: true,
                      genres: true,
                      platforms: true,
                      themes: true,
                      gameModes: true,
                      playerPerspectives: true,
                      gameEngines: true,
                      involvedCompanies: { company: true },
                  },
                  relationLoadStrategy: "query",
              })
            : [];
        const keywords = keywordIds.length
            ? await this.dataSource
                  .getRepository(GameKeyword)
                  .findBy({ id: In(keywordIds) })
            : [];
        return {
            games: new Map(games.map((game) => [game.id, toGameData(game)])),
            keywords: new Map(
                keywords.map((keyword) => [keyword.id, keyword.name ?? ""]),
            ),
        };
    }

    private evaluateWith(
        context: DailyContext,
        puzzle: DailyAnswerSource,
        guesses: (number | null)[],
        hintAt: number | null,
    ): DailyEvaluation {
        const answer = context.games.get(puzzle.gameId);
        if (!answer) throw new NotFoundException("Puzzle game not found");
        return evaluateDaily({
            mode: puzzle.mode,
            answer,
            guesses: guesses.map((id) => {
                if (id === null) return null;
                const game = context.games.get(id);
                if (!game) throw new BadRequestException(`Unknown game ${id}`);
                return game;
            }),
            hintAt,
            keywords: (puzzle.meta.keywordIds ?? [])
                .map((id) => context.keywords.get(id))
                .filter((name): name is string => !!name),
        });
    }

    /** The ranking block belongs to signed-in, finished daily puzzles only. */
    private rankingSummary(
        userId: string | undefined,
        puzzle: DailyPuzzle,
        result: Pick<DailyResult, "puzzleId" | "status" | "ranked" | "points">,
    ): Promise<DailyRankingSummaryDto | undefined> {
        if (
            !userId ||
            puzzle.kind !== "daily" ||
            result.status === DailyStatus.IN_PROGRESS
        )
            return Promise.resolve(undefined);
        return this.rankingService.summaryAfterPlay(
            userId,
            result,
            puzzle.date,
        );
    }

    /** The play state a daily puzzle and a practice round share, with image tokens for `source`. */
    buildPlayState(
        answer: DailyAnswerSource,
        evaluation: DailyEvaluation,
        hintAt: number | null,
        source: Pick<DailyImageTokenPayload, "p" | "s">,
    ): DailyPlayStateDto {
        const { imageLevel, ...hints } = evaluation.hints;
        const levels: (number | "full")[] =
            imageLevel === null
                ? []
                : Array.from({ length: imageLevel + 1 }, (_, level) => level);
        if (
            evaluation.status !== DailyStatus.IN_PROGRESS &&
            answer.mode !== DailyMode.SPECS
        )
            levels.push("full");
        const kind = answer.mode === DailyMode.ARTWORK ? "artwork" : "cover";
        return {
            mode: answer.mode,
            maxAttempts: DAILY_MAX_ATTEMPTS[answer.mode],
            attempts: evaluation.attempts,
            status: evaluation.status,
            feedback: evaluation.feedback,
            hints: {
                ...hints,
                imageTokens: levels.map((l) =>
                    signDailyImageToken(
                        { ...source, k: kind, l },
                        this.imageSecret,
                    ),
                ),
            },
            hintAvailable: evaluation.hintAvailable,
            hintAt,
            answer: evaluation.answer,
        };
    }

    private async toPlayResponse(
        puzzle: DailyPuzzle,
        evaluation: DailyEvaluation,
        hintAt: number | null,
        ranking?: DailyRankingSummaryDto,
    ): Promise<DailyPlayResponseDto> {
        const finished = evaluation.status !== DailyStatus.IN_PROGRESS;
        return {
            puzzleId: puzzle.id,
            number: puzzle.number,
            date: puzzle.date,
            ...this.buildPlayState(puzzle, evaluation, hintAt, {
                p: puzzle.id,
            }),
            community: finished ? await this.community(puzzle.id) : undefined,
            ...(ranking && { ranking }),
        };
    }

    private async community(puzzleId: number) {
        const [row] = await this.dataSource.query(
            "SELECT COUNT(*) AS players, AVG(attempts) AS averageAttempts FROM daily_result WHERE puzzleId = ? AND status = ?",
            [puzzleId, DailyStatus.WON],
        );
        return {
            players: Number(row.players),
            averageAttempts: Number(row.averageAttempts ?? 0),
        };
    }
}
