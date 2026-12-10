import "reflect-metadata";
import { randomInt } from "node:crypto";
import { NotFoundException } from "@nestjs/common";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../../../test/notifications/notification-test-harness";
import { MATURE_THEME_ID } from "../../game-filter/game-filter.constants";
import { Game } from "../entities/game.entity";
import { EGameCategory } from "../game-repository.constants";
import { CatalogPageCompanyRole } from "./catalog-pages.constants";
import { GameCatalogPagesService } from "./catalog-pages.service";

describe("GameCatalogPagesService game pages (MySQL)", () => {
    let dataSource: DataSource;
    let service: GameCatalogPagesService;

    const base = 2_100_000_000 - randomInt(1_000_000);
    const ids = {
        companyA: base + 50,
        companyB: base + 51,
        franchise: base + 60,
        games: Array.from({ length: 9 }, (_, index) => base + index),
        involvedCompanies: Array.from(
            { length: 9 },
            (_, index) => base + 100 + index,
        ),
    };
    const [g1, g2, g3, g4, g5, g6, g7, g8, g9] = ids.games;
    const g1PublisherRow = base + 109;

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        service = new GameCatalogPagesService(
            dataSource,
            dataSource.getRepository(Game),
            { get: async () => null, set: async () => undefined } as never,
        );

        await dataSource.query(
            "INSERT INTO game_company (id, name, slug) VALUES (?, 'Catalog A', 'catalog-a'), (?, 'Catalog B', 'catalog-b')",
            [ids.companyA, ids.companyB],
        );
        await dataSource.query(
            "INSERT INTO game_franchise (id, name, slug) VALUES (?, 'Catalog Franchise', 'catalog-franchise')",
            [ids.franchise],
        );
        await dataSource.query(
            `INSERT INTO game (id, name, slug, category, totalRatingCount, aggregatedRatingCount, firstReleaseDate) VALUES
                (?, 'Game 1', 'catalog-game-1', ?, 100, 5, '2000-01-01'),
                (?, 'Game 2', 'catalog-game-2', ?, NULL, 50, NULL),
                (?, 'Game 3', 'catalog-game-3', ?, NULL, NULL, '2010-01-01'),
                (?, 'Game 4 DLC', 'catalog-game-4', ?, 1000, 1000, '2020-01-01'),
                (?, 'Game 5 Mature', 'catalog-game-5', ?, 1000, 1000, '2020-01-01'),
                (?, 'Game 6', 'catalog-game-6', ?, NULL, 50, '2020-01-01'),
                (?, 'Game 7', 'catalog-game-7', ?, 0, NULL, '2021-06-01'),
                (?, 'Game 8', 'catalog-game-8', ?, NULL, NULL, NULL),
                (?, 'Game 9', 'catalog-game-9', ?, NULL, 50, '2020-01-01')`,
            [
                g1,
                EGameCategory.Main,
                g2,
                EGameCategory.Main,
                g3,
                EGameCategory.Remaster,
                g4,
                EGameCategory.DlcAddon,
                g5,
                EGameCategory.Main,
                g6,
                EGameCategory.Main,
                g7,
                EGameCategory.Main,
                g8,
                EGameCategory.Main,
                g9,
                EGameCategory.Main,
            ],
        );
        await dataSource.query(
            "INSERT INTO game_cover (id, url, gameId) VALUES (?, '//images/catalog-game-1.jpg', ?)",
            [base + 200, g1],
        );
        await dataSource.query(
            "INSERT IGNORE INTO game_theme (id, name, slug) VALUES (?, 'Mature', 'mature')",
            [MATURE_THEME_ID],
        );
        await dataSource.query(
            "INSERT INTO game_themes_game_theme (gameId, gameThemeId) VALUES (?, ?)",
            [g5, MATURE_THEME_ID],
        );

        // g1 has two rows, one per role: it must still appear and count once.
        const links: Array<[number, number, number, number, number]> = [
            [ids.involvedCompanies[0], ids.companyA, g1, 1, 0],
            [g1PublisherRow, ids.companyA, g1, 0, 1],
            [ids.involvedCompanies[1], ids.companyB, g2, 1, 0],
            [ids.involvedCompanies[2], ids.companyA, g6, 1, 0],
            [ids.involvedCompanies[3], ids.companyA, g3, 1, 0],
            [ids.involvedCompanies[4], ids.companyA, g7, 0, 1],
            [ids.involvedCompanies[5], ids.companyA, g8, 1, 0],
            [ids.involvedCompanies[6], ids.companyA, g9, 0, 1],
            [ids.involvedCompanies[7], ids.companyA, g4, 1, 0],
            [ids.involvedCompanies[8], ids.companyA, g5, 1, 0],
        ];
        for (const [
            involvedId,
            companyId,
            gameId,
            developer,
            publisher,
        ] of links) {
            await dataSource.query(
                "INSERT INTO game_involved_company (id, companyId, developer, porting, publisher, supporting) VALUES (?, ?, ?, 0, ?, 0)",
                [involvedId, companyId, developer, publisher],
            );
            await dataSource.query(
                "INSERT INTO game_involved_companies_game_involved_company (gameId, gameInvolvedCompanyId) VALUES (?, ?)",
                [gameId, involvedId],
            );
        }
        for (const gameId of [g1, g2, g3, g4, g5]) {
            await dataSource.query(
                "INSERT INTO game_franchises_game_franchise (gameId, gameFranchiseId) VALUES (?, ?)",
                [gameId, ids.franchise],
            );
        }
    });

    afterAll(async () => {
        const games = ids.games.map(() => "?").join(", ");
        if (dataSource?.isInitialized) {
            await dataSource.query(
                `DELETE FROM game_involved_companies_game_involved_company WHERE gameId IN (${games})`,
                ids.games,
            );
            await dataSource.query(
                `DELETE FROM game_involved_company WHERE id IN (${ids.involvedCompanies.map(() => "?").join(", ")}, ?)`,
                [...ids.involvedCompanies, g1PublisherRow],
            );
            await dataSource.query(
                `DELETE FROM game_franchises_game_franchise WHERE gameId IN (${games})`,
                ids.games,
            );
            await dataSource.query(
                `DELETE FROM game_themes_game_theme WHERE gameId IN (${games})`,
                ids.games,
            );
            await dataSource.query(
                `DELETE FROM game_cover WHERE gameId IN (${games})`,
                ids.games,
            );
            await dataSource.query(
                `DELETE FROM game WHERE id IN (${games})`,
                ids.games,
            );
            await dataSource.query("DELETE FROM game_franchise WHERE id = ?", [
                ids.franchise,
            ]);
            await dataSource.query(
                "DELETE FROM game_company WHERE id IN (?, ?)",
                [ids.companyA, ids.companyB],
            );
            await dataSource.destroy();
        }
    });

    it("lists only eligible games, both-roles game once, in D3 order", async () => {
        const [games, total] = await service.findCompanyGames(ids.companyA);

        expect(games.map((game) => Number(game.id))).toEqual([
            g1,
            g9,
            g6,
            g7,
            g3,
            g8,
        ]);
        expect(total).toBe(6);
        expect(games[0].cover?.url).toBe("//images/catalog-game-1.jpg");
    });

    it("filters the developer role", async () => {
        const [games, total] = await service.findCompanyGames(
            ids.companyA,
            CatalogPageCompanyRole.Developer,
        );

        expect(games.map((game) => Number(game.id))).toEqual([g1, g6, g3, g8]);
        expect(total).toBe(4);
    });

    it("filters the publisher role", async () => {
        const [games, total] = await service.findCompanyGames(
            ids.companyA,
            CatalogPageCompanyRole.Publisher,
        );

        expect(games.map((game) => Number(game.id))).toEqual([g1, g9, g7]);
        expect(total).toBe(3);
    });

    it("counts no eligible games for a role a company does not have", async () => {
        const [games, total] = await service.findCompanyGames(
            ids.companyB,
            CatalogPageCompanyRole.Publisher,
        );

        expect(games).toEqual([]);
        expect(total).toBe(0);
    });

    it("reports the total on the last page", async () => {
        const [games, total] = await service.findCompanyGames(
            ids.companyA,
            CatalogPageCompanyRole.Any,
            5,
            3,
        );

        expect(games.map((game) => Number(game.id))).toEqual([g8]);
        expect(total).toBe(6);
    });

    it("lists only eligible franchise games", async () => {
        const [games, total] = await service.findFranchiseGames(ids.franchise);

        expect(games.map((game) => Number(game.id))).toEqual([g1, g2, g3]);
        expect(total).toBe(3);
    });
});

describe("GameCatalogPagesService details (MySQL)", () => {
    let dataSource: DataSource;
    let service: GameCatalogPagesService;

    const base = 2_050_000_000 - randomInt(1_000_000);
    const companies = {
        parent: base + 1,
        childA: base + 2,
        childB: base + 3,
        empty: base + 4,
        counted: base + 5,
        zero: base + 6,
        prolific: base + 7,
    };
    const logos = { parent: base + 50, childA: base + 51 };
    const franchises = {
        longRunner: base + 60,
        oneOff: base + 61,
        dlcHeavy: base + 62,
        prolific: Array.from({ length: 13 }, (_, index) => base + 70 + index),
    };

    const gameIds: number[] = [];
    const involvedIds: number[] = [];

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        service = new GameCatalogPagesService(
            dataSource,
            dataSource.getRepository(Game),
            { get: async () => null, set: async () => undefined } as never,
        );

        await dataSource.query(
            "INSERT INTO game_company_logo (id, url, width, height, imageId) VALUES (?, '//images/parent.png', 64, 32, 'parent-logo'), (?, '//images/child-a.png', 128, 64, 'child-a-logo')",
            [logos.parent, logos.childA],
        );
        await dataSource.query(
            `INSERT INTO game_company (id, name, slug, description, country, startDate, startDateCategory, url, logoId, parentId) VALUES
                (?, 'Detail Parent', 'detail-parent', NULL, NULL, NULL, NULL, NULL, ?, NULL),
                (?, 'Alpha Child', 'alpha-child', 'Alpha description', 392, '1990-01-01 00:00:00', 'Year', 'https://www.igdb.com/companies/alpha-child', ?, ?),
                (?, 'Beta Child', 'beta-child', NULL, NULL, NULL, NULL, NULL, NULL, ?),
                (?, 'Empty Co', 'empty-co', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
                (?, 'Counted Co', 'counted-co', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
                (?, 'Zero Co', 'zero-co', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
                (?, 'Prolific Co', 'prolific-co', NULL, NULL, NULL, NULL, NULL, NULL, NULL)`,
            [
                companies.parent,
                logos.parent,
                companies.childA,
                logos.childA,
                companies.parent,
                companies.childB,
                companies.parent,
                companies.empty,
                companies.counted,
                companies.zero,
                companies.prolific,
            ],
        );
        await dataSource.query(
            `INSERT INTO game_franchise (id, name, slug) VALUES
                (?, 'Long Runner', 'long-runner'),
                (?, 'One Off', 'one-off'),
                (?, 'DLC Heavy', 'dlc-heavy')`,
            [franchises.longRunner, franchises.oneOff, franchises.dlcHeavy],
        );
        await dataSource.query(
            `INSERT INTO game_franchise (id, name, slug) VALUES ${franchises.prolific.map(() => "(?, ?, ?)").join(", ")}`,
            franchises.prolific.flatMap((id, index) => [
                id,
                `Prolific ${String(index + 1).padStart(2, "0")}`,
                `prolific-${index + 1}`,
            ]),
        );
        await dataSource.query(
            "INSERT IGNORE INTO game_theme (id, name, slug) VALUES (?, 'Mature', 'mature')",
            [MATURE_THEME_ID],
        );

        const gameRows: unknown[][] = [];
        const involvedRows: unknown[][] = [];
        const franchiseRows: unknown[][] = [];
        const matureGameIds: number[] = [];
        let nextGameId = base + 20_000;
        let nextInvolvedId = base + 30_000;
        const addGame = (options: {
            companyId?: number;
            developer?: number;
            publisher?: number;
            category?: EGameCategory;
            mature?: boolean;
            franchiseIds?: number[];
        }): number => {
            const id = nextGameId++;
            gameIds.push(id);
            gameRows.push([
                id,
                `Detail Game ${id}`,
                `detail-game-${id}`,
                options.category ?? EGameCategory.Main,
            ]);
            if (options.mature) matureGameIds.push(id);
            if (options.companyId) {
                const involvedId = nextInvolvedId++;
                involvedIds.push(involvedId);
                involvedRows.push([
                    involvedId,
                    options.companyId,
                    id,
                    options.developer ?? 0,
                    options.publisher ?? 0,
                ]);
            }
            for (const franchiseId of options.franchiseIds ?? []) {
                franchiseRows.push([id, franchiseId]);
            }
            return id;
        };

        // Counted Co: one game in both roles, one publisher-only, plus ineligible games.
        addGame({
            companyId: companies.counted,
            developer: 1,
            publisher: 1,
            franchiseIds: [franchises.longRunner],
        });
        addGame({
            companyId: companies.counted,
            publisher: 1,
            franchiseIds: [franchises.longRunner, franchises.oneOff],
        });
        addGame({
            companyId: companies.counted,
            developer: 1,
            category: EGameCategory.DlcAddon,
            franchiseIds: [franchises.longRunner],
        });
        addGame({
            companyId: companies.counted,
            developer: 1,
            mature: true,
        });

        // Zero Co: every game is ineligible.
        addGame({
            companyId: companies.zero,
            developer: 1,
            category: EGameCategory.DlcAddon,
        });
        addGame({
            companyId: companies.zero,
            publisher: 1,
            mature: true,
        });

        // DLC Heavy: three eligible games and two DLCs.
        for (let index = 0; index < 3; index++) {
            addGame({ franchiseIds: [franchises.dlcHeavy] });
        }
        for (let index = 0; index < 2; index++) {
            addGame({
                category: EGameCategory.DlcAddon,
                franchiseIds: [franchises.dlcHeavy],
            });
        }

        // Prolific Co: thirteen qualifying franchises, one with three games.
        franchises.prolific.forEach((franchiseId, index) => {
            const gamesInFranchise = index === 12 ? 3 : 2;
            for (let game = 0; game < gamesInFranchise; game++) {
                addGame({
                    companyId: companies.prolific,
                    developer: 1,
                    franchiseIds: [franchiseId],
                });
            }
        });

        await dataSource.query(
            `INSERT INTO game (id, name, slug, category) VALUES ${gameRows.map(() => "(?, ?, ?, ?)").join(", ")}`,
            gameRows.flat(),
        );
        await dataSource.query(
            `INSERT INTO game_involved_company (id, companyId, developer, porting, publisher, supporting) VALUES ${involvedRows
                .map(() => "(?, ?, ?, 0, ?, 0)")
                .join(", ")}`,
            involvedRows.flatMap((row) => [row[0], row[1], row[3], row[4]]),
        );
        await dataSource.query(
            `INSERT INTO game_involved_companies_game_involved_company (gameId, gameInvolvedCompanyId) VALUES ${involvedRows
                .map(() => "(?, ?)")
                .join(", ")}`,
            involvedRows.flatMap((row) => [row[2], row[0]]),
        );
        await dataSource.query(
            `INSERT INTO game_franchises_game_franchise (gameId, gameFranchiseId) VALUES ${franchiseRows
                .map(() => "(?, ?)")
                .join(", ")}`,
            franchiseRows.flat(),
        );
        if (matureGameIds.length > 0) {
            await dataSource.query(
                `INSERT INTO game_themes_game_theme (gameId, gameThemeId) VALUES ${matureGameIds
                    .map(() => "(?, ?)")
                    .join(", ")}`,
                matureGameIds.flatMap((gameId) => [gameId, MATURE_THEME_ID]),
            );
        }
    });

    afterAll(async () => {
        const placeholders = (values: unknown[]) =>
            values.map(() => "?").join(", ");
        if (dataSource?.isInitialized) {
            await dataSource.query(
                `DELETE FROM game_involved_companies_game_involved_company WHERE gameId IN (${placeholders(gameIds)})`,
                gameIds,
            );
            await dataSource.query(
                `DELETE FROM game_involved_company WHERE id IN (${placeholders(involvedIds)})`,
                involvedIds,
            );
            await dataSource.query(
                `DELETE FROM game_franchises_game_franchise WHERE gameId IN (${placeholders(gameIds)})`,
                gameIds,
            );
            await dataSource.query(
                `DELETE FROM game_themes_game_theme WHERE gameId IN (${placeholders(gameIds)})`,
                gameIds,
            );
            await dataSource.query(
                `DELETE FROM game WHERE id IN (${placeholders(gameIds)})`,
                gameIds,
            );
            await dataSource.query(
                `DELETE FROM game_franchise WHERE id IN (${placeholders([
                    franchises.longRunner,
                    franchises.oneOff,
                    franchises.dlcHeavy,
                    ...franchises.prolific,
                ])})`,
                [
                    franchises.longRunner,
                    franchises.oneOff,
                    franchises.dlcHeavy,
                    ...franchises.prolific,
                ],
            );
            await dataSource.query(
                "DELETE FROM game_company WHERE id IN (?, ?, ?, ?, ?, ?)",
                [
                    companies.childA,
                    companies.childB,
                    companies.empty,
                    companies.counted,
                    companies.zero,
                    companies.prolific,
                ],
            );
            await dataSource.query("DELETE FROM game_company WHERE id = ?", [
                companies.parent,
            ]);
            await dataSource.query(
                "DELETE FROM game_company_logo WHERE id IN (?, ?)",
                [logos.parent, logos.childA],
            );
            await dataSource.destroy();
        }
    });

    it("returns logo, parent and subsidiaries in name order", async () => {
        const parent = await service.findCompanyDetails(companies.parent);
        expect(parent.id).toBe(companies.parent);
        expect(parent.name).toBe("Detail Parent");
        expect(parent.logo?.url).toBe("//images/parent.png");
        expect(parent.subsidiaries.map((company) => company.name)).toEqual([
            "Alpha Child",
            "Beta Child",
        ]);

        const child = await service.findCompanyDetails(companies.childA);
        expect(child.description).toBe("Alpha description");
        expect(child.country).toBe(392);
        expect(child.startDateCategory).toBe("Year");
        expect(child.url).toBe("https://www.igdb.com/companies/alpha-child");
        expect(child.logo?.url).toBe("//images/child-a.png");
        expect(child.parent?.id).toBe(companies.parent);
        expect(child.parent?.logo?.url).toBe("//images/parent.png");
    });

    it("returns null optionals and empty relations", async () => {
        const company = await service.findCompanyDetails(companies.empty);

        expect(company).toMatchObject({
            name: "Empty Co",
            description: null,
            country: null,
            startDate: null,
            startDateCategory: null,
            url: null,
            logo: null,
            parent: null,
            subsidiaries: [],
            developedCount: 0,
            publishedCount: 0,
            franchises: [],
        });
    });

    it("reports role counts that match the role-filtered page totals", async () => {
        const details = await service.findCompanyDetails(companies.counted);
        const [, anyTotal] = await service.findCompanyGames(
            companies.counted,
            CatalogPageCompanyRole.Any,
        );
        const [, developerTotal] = await service.findCompanyGames(
            companies.counted,
            CatalogPageCompanyRole.Developer,
        );
        const [, publisherTotal] = await service.findCompanyGames(
            companies.counted,
            CatalogPageCompanyRole.Publisher,
        );

        expect(details.developedCount).toBe(1);
        expect(details.publishedCount).toBe(2);
        expect(details.developedCount).toBe(developerTotal);
        expect(details.publishedCount).toBe(publisherTotal);
        expect(anyTotal).toBe(2);
    });

    it("returns zero counts for a company with only ineligible games", async () => {
        const company = await service.findCompanyDetails(companies.zero);

        expect(company.developedCount).toBe(0);
        expect(company.publishedCount).toBe(0);
    });

    it("leaves out one-game franchises and orders the twelve largest by count then name", async () => {
        const counted = await service.findCompanyDetails(companies.counted);
        expect(counted.franchises).toEqual([
            {
                id: franchises.longRunner,
                name: "Long Runner",
                slug: "long-runner",
                gameCount: 2,
            },
        ]);

        const prolific = await service.findCompanyDetails(companies.prolific);
        expect(prolific.franchises).toHaveLength(12);
        expect(prolific.franchises[0]).toMatchObject({
            id: franchises.prolific[12],
            gameCount: 3,
        });
        expect(
            prolific.franchises.slice(1).map((franchise) => franchise.name),
        ).toEqual(
            franchises.prolific
                .slice(0, 11)
                .map(
                    (_, index) =>
                        `Prolific ${String(index + 1).padStart(2, "0")}`,
                ),
        );
        expect(
            prolific.franchises.every(
                (franchise, index) => index === 0 || franchise.gameCount === 2,
            ),
        ).toBe(true);
    });

    it("returns 404 for a missing company and caches nothing", async () => {
        const cache = { get: jest.fn(async () => null), set: jest.fn() };
        const coldService = new GameCatalogPagesService(
            dataSource,
            dataSource.getRepository(Game),
            cache as never,
        );

        await expect(
            coldService.findCompanyDetails(base + 999),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(cache.set).not.toHaveBeenCalled();
    });

    it("counts only eligible franchise games", async () => {
        const [games, total] = await service.findFranchiseGames(
            franchises.dlcHeavy,
        );
        const details = await service.findFranchiseDetails(franchises.dlcHeavy);

        expect(games).toHaveLength(3);
        expect(details).toEqual({
            id: franchises.dlcHeavy,
            name: "DLC Heavy",
            slug: "dlc-heavy",
            url: null,
            gameCount: 3,
        });
        expect(details.gameCount).toBe(total);
    });

    it("returns 404 for a missing franchise", async () => {
        await expect(
            service.findFranchiseDetails(base + 998),
        ).rejects.toBeInstanceOf(NotFoundException);
    });
});
