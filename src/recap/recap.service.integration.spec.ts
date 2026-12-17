import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { NotFoundException } from "@nestjs/common";
import { DataSource, Repository } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { LibraryAccessService } from "../libraries/library-access.service";
import { LibraryVisibility } from "../libraries/library-visibility.constants";
import { Profile } from "../profile/entities/profile.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";
import { YearRecap } from "./entity/year-recap.entity";
import { RecapService } from "./recap.service";
import { PlaytimeHistoryService } from "../playtime/playtime-history.service";
import { UserPlaytimeHistory } from "../playtime/entity/user-playtime-history.entity";
import { ProfileMetricsDistributionService } from "../profile/profile-metrics/profile-metrics-distribution.service";

describe("RecapService library visibility", () => {
    const publicOwner = randomUUID();
    const privateOwner = randomUUID();
    const publicGame = 9_200_000_000_001;
    const privateGame = 9_200_000_000_002;
    const privateLibraryGame = 9_200_000_000_003;
    const platformId = 9_200_000_000_010;
    const genreId = 9_200_000_000_011;
    const year = 2025;
    const dayOfYear = (month: number, day: number) =>
        Math.floor(
            (Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 1)) /
                86_400_000,
        );

    let source: DataSource;
    let service: RecapService;
    let profileRepository: Repository<Profile>;

    const addProfile = async (
        userId: string,
        libraryVisibility: LibraryVisibility,
    ) => {
        await source.query(
            "INSERT INTO profile (userId, username, libraryVisibility, createdAt, updatedAt) VALUES (?, ?, ?, '2020-01-01 00:00:00', '2020-01-01 00:00:00')",
            [userId, `rcv${randomUUID().slice(0, 8)}`, libraryVisibility],
        );
        await source.query("INSERT INTO library (userId) VALUES (?)", [userId]);
    };

    const publicHighlight = {
        gameId: publicGame,
        userRating: 4,
        communityAverage: 4.1,
        reviewCount: 25,
        beyondShare: 0.5,
        sameRangeCount: 10,
    };
    const hiddenHighlight = {
        gameId: privateGame,
        userRating: 1,
        communityAverage: 4,
        reviewCount: 25,
        beyondShare: 0.8,
        sameRangeCount: 1,
    };

    const addEntry = async (
        userId: string,
        gameId: number,
        visibility: LibraryVisibility,
        dates: {
            createdAt?: string;
            finishedAt?: string;
            droppedAt?: string;
        } = {},
    ) => {
        const createdAt = dates.createdAt ?? "2020-01-01 00:00:00";
        await source.query(
            `INSERT INTO collection_entry
                (id, gameId, libraryUserId, visibility, createdAt, updatedAt, finishedAt, droppedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                randomUUID(),
                gameId,
                userId,
                visibility,
                createdAt,
                createdAt,
                dates.finishedAt ?? null,
                dates.droppedAt ?? null,
            ],
        );
    };

    const addHistory = async (
        userId: string,
        gameId: number,
        totalPlaytimeSeconds: number,
        createdAt: string,
    ) =>
        source.query(
            `INSERT INTO user_playtime_history
                (source, profileUserId, gameId, totalPlaytimeSeconds, recentPlaytimeSeconds,
                 totalPlayCount, platformId, createdAt)
             VALUES ('steam', ?, ?, ?, 0, 0, ?, ?)`,
            [userId, gameId, totalPlaytimeSeconds, platformId, createdAt],
        );

    const addRecap = async (
        userId: string,
        gameIds: number[],
        options: {
            totals?: { added: number; finished: number; dropped: number };
            dailyPlaytimeSeconds?: number[];
            communityHighlights?: unknown;
        } = {},
    ) => {
        const inserted = await source.query(
            `INSERT INTO year_recap
                (year, profileUserId, totalPlayedGames, totalPlaytimeSeconds, totalAddedGames,
                 totalFinishedGames, totalDroppedGames, isFinal, totalReviewsCreated,
                 totalCollectionsCreated, totalFollowersGained, totalLikesPerformed,
                 dailyPlaytimeSeconds, communityHighlights)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 0, 0, ?, ?)`,
            [
                year,
                userId,
                gameIds.length,
                gameIds.length * 3600,
                options.totals?.added ?? 0,
                options.totals?.finished ?? 0,
                options.totals?.dropped ?? 0,
                options.dailyPlaytimeSeconds
                    ? JSON.stringify(options.dailyPlaytimeSeconds)
                    : null,
                options.communityHighlights
                    ? JSON.stringify(options.communityHighlights)
                    : null,
            ],
        );
        for (const gameId of gameIds) {
            await source.query(
                `INSERT INTO year_recap_played_game
                    (recapId, gameId, platformId, totalPlaytimeSeconds, percentOfTotalPlaytime,
                     percentOfTotalPlaytimeFormatted)
                 VALUES (?, ?, ?, 3600, ?, '50.00')`,
                [inserted.insertId, gameId, platformId, 1 / gameIds.length],
            );
        }
        return Number(inserted.insertId);
    };

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        profileRepository = source.getRepository(Profile);
        const entriesRepository = source.getRepository(CollectionEntry);
        const collectionsEntries = {
            findAllByUserIdInPeriod: async (
                userId: string,
                period: { startDate: Date; endDate: Date },
            ) => {
                const entries = await entriesRepository.find({
                    where: { libraryUserId: userId },
                });
                const inPeriod = (date: Date | null | undefined) =>
                    date != null &&
                    date >= period.startDate &&
                    date <= period.endDate;
                return entries.filter(
                    (entry) =>
                        inPeriod(entry.createdAt) ||
                        inPeriod(entry.startedAt) ||
                        inPeriod(entry.finishedAt) ||
                        inPeriod(entry.droppedAt) ||
                        inPeriod(entry.plannedAt),
                );
            },
        } as any;
        service = new RecapService(
            source.getRepository(YearRecap),
            {
                findOneByIdOrFail: (userId: string) =>
                    profileRepository.findOneByOrFail({ userId }),
            } as any,
            { getRecapPhase: async () => "live" } as any,
            new LibraryAccessService(
                profileRepository,
                source.getRepository(UserFollow),
                entriesRepository,
            ),
            collectionsEntries,
            new PlaytimeHistoryService(
                source.getRepository(UserPlaytimeHistory),
                {} as any,
            ),
            new ProfileMetricsDistributionService(source),
        );

        await source.query(
            "INSERT INTO game (id, name, slug) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)",
            [
                publicGame,
                "Recap public",
                "recap-public-fixture",
                privateGame,
                "Recap private",
                "recap-private-fixture",
                privateLibraryGame,
                "Recap private library",
                "recap-private-library-fixture",
            ],
        );
        await source.query(
            "INSERT INTO game_platform (id, name, abbreviation, category) VALUES (?, ?, ?, 1)",
            [platformId, "Recap platform", "RCP"],
        );

        const dailyPlaytimeSeconds = Array.from({ length: 365 }, () => 0);
        dailyPlaytimeSeconds[dayOfYear(3, 5)] = 3600;
        dailyPlaytimeSeconds[dayOfYear(4, 6)] = 3600;

        await addProfile(publicOwner, LibraryVisibility.Public);
        await addEntry(publicOwner, publicGame, LibraryVisibility.Public, {
            createdAt: `${year}-01-02 00:00:00`,
            finishedAt: `${year}-06-01 00:00:00`,
        });
        await addEntry(publicOwner, privateGame, LibraryVisibility.Private, {
            createdAt: `${year}-02-02 00:00:00`,
            finishedAt: `${year}-08-01 00:00:00`,
            droppedAt: `${year}-09-01 00:00:00`,
        });
        await addHistory(
            publicOwner,
            publicGame,
            0,
            `${year - 1}-12-31 00:00:00`,
        );
        await addHistory(
            publicOwner,
            publicGame,
            3600,
            `${year}-03-05 12:00:00`,
        );
        await addHistory(
            publicOwner,
            privateGame,
            0,
            `${year - 1}-12-31 00:00:00`,
        );
        await addHistory(
            publicOwner,
            privateGame,
            3600,
            `${year}-04-06 12:00:00`,
        );

        await source.query("INSERT INTO game_genre (id, name) VALUES (?, ?)", [
            genreId,
            "Recap genre",
        ]);
        await source.query(
            "INSERT INTO game_genres_game_genre (gameId, gameGenreId) VALUES (?, ?), (?, ?)",
            [publicGame, genreId, privateGame, genreId],
        );

        const publicRecapId = await addRecap(
            publicOwner,
            [publicGame, privateGame],
            {
                totals: { added: 2, finished: 2, dropped: 1 },
                dailyPlaytimeSeconds,
                communityHighlights: {
                    minority: hiddenHighlight,
                    inTune: publicHighlight,
                },
            },
        );
        await source.query(
            "INSERT INTO year_recap_genre (genreId, recapId, totalGames, totalGamesFinished) VALUES (?, ?, 2, 2)",
            [genreId, publicRecapId],
        );

        await addProfile(privateOwner, LibraryVisibility.Private);
        await addEntry(
            privateOwner,
            privateLibraryGame,
            LibraryVisibility.Public,
        );
        await addRecap(privateOwner, [privateLibraryGame]);
    });

    afterAll(async () => {
        if (!source?.isInitialized) return;
        await source.query(
            "DELETE FROM user_playtime_history WHERE profileUserId IN (?, ?)",
            [publicOwner, privateOwner],
        );
        await source.query("DELETE FROM library WHERE userId IN (?, ?)", [
            publicOwner,
            privateOwner,
        ]);
        await source.query("DELETE FROM profile WHERE userId IN (?, ?)", [
            publicOwner,
            privateOwner,
        ]);
        await source.query("DELETE FROM game WHERE id IN (?, ?, ?)", [
            publicGame,
            privateGame,
            privateLibraryGame,
        ]);
        await source.query("DELETE FROM game_genre WHERE id = ?", [genreId]);
        await source.query("DELETE FROM game_platform WHERE id = ?", [
            platformId,
        ]);
        await source.destroy();
    });

    it("omits a hidden game from the played games and derived lists", async () => {
        const recap = await service.getRecapByUserId(publicOwner, year);

        expect(recap.playedGames.map((game) => game.gameId)).toEqual([
            publicGame,
        ]);
        expect(recap.topGames.map((game) => game.gameId)).toEqual([publicGame]);
        expect(recap.playtimeByPlatform).toEqual([
            { platform: platformId, totalPlaytimeSeconds: 3600, share: 1 },
        ]);
    });

    it("removes hidden games from recap totals, calendar, highlights and distributions", async () => {
        const recap = await service.getRecapByUserId(publicOwner, year);

        expect(recap.totalPlayedGames).toBe(1);
        expect(recap.totalPlaytimeSeconds).toBe(3600);
        expect(recap.totalAddedGames).toBe(1);
        expect(recap.totalFinishedGames).toBe(1);
        expect(recap.totalDroppedGames).toBe(0);
        expect(recap.backlogGrowth).toBe(0);
        expect(recap.playedGames).toEqual([
            expect.objectContaining({
                gameId: publicGame,
                percentOfTotalPlaytime: 1,
                percentOfTotalPlaytimeFormatted: "100.00",
            }),
        ]);
        expect(recap.communityHighlights).toEqual({
            minority: null,
            inTune: publicHighlight,
        });
        expect(recap.dailyPlaytimeSeconds?.[dayOfYear(3, 5)]).toBe(3600);
        expect(recap.dailyPlaytimeSeconds?.[dayOfYear(4, 6)]).toBe(0);
        expect(recap.calendar?.topMonth).toEqual({
            month: 3,
            playtimeSeconds: 3600,
        });
        expect(recap.distributionByGenre).toEqual([
            {
                criteriaId: genreId,
                criteriaName: "Recap genre",
                count: 1,
                finishedCount: 1,
            },
        ]);
    });

    it("returns 404 for the recap and its status when the library is hidden", async () => {
        await expect(
            service.getRecapByUserId(privateOwner, year),
        ).rejects.toBeInstanceOf(NotFoundException);
        await expect(
            service.getRecapStatus(privateOwner, year),
        ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("returns the full recap and status to the owner of a private library", async () => {
        const recap = await service.getRecapByUserId(
            privateOwner,
            year,
            privateOwner,
        );
        expect(recap.playedGames.map((game) => game.gameId)).toEqual([
            privateLibraryGame,
        ]);

        await expect(
            service.getRecapStatus(privateOwner, year, privateOwner),
        ).resolves.toMatchObject({ isRecapCreated: true, phase: "live" });
    });
});
