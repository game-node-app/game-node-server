import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Cache } from "@nestjs/cache-manager";
import { hours } from "@nestjs/throttler";
import { DataSource, Repository } from "typeorm";
import type { TPaginationData } from "../../../utils/pagination/pagination-response.dto";
import { Game } from "../entities/game.entity";
import { GameCompany } from "../entities/game-company.entity";
import { GameCompanyLogo } from "../entities/game-company-logo.entity";
import { GameFranchise } from "../entities/game-franchise.entity";
import {
    COLLECTION_COVER_FIELDS,
    RELATED_GAME_FIELDS,
} from "../game-repository.service";
import {
    CatalogPageCompanyRole,
    COMPANY_ROLE_SQL,
    ELIGIBLE_GAME_PARAMS,
    ELIGIBLE_GAME_SQL,
    GAME_PAGE_ORDER_SQL,
} from "./catalog-pages.constants";
import {
    CompanyDetailsResponseDto,
    CompanyFranchiseDto,
    CompanyLogoDto,
    CompanySummaryDto,
} from "./dto/company-details-response.dto";
import { FranchiseDetailsResponseDto } from "./dto/franchise-details-response.dto";

/** Company games start from the company's involved-company rows, filtered by role and eligibility. */
const companyGamesFromSql = (role: CatalogPageCompanyRole): string => `
    FROM game_involved_company ic
    INNER JOIN game_involved_companies_game_involved_company map ON map.gameInvolvedCompanyId = ic.id
    INNER JOIN game ON game.id = map.gameId
    WHERE ic.companyId = ? AND ${COMPANY_ROLE_SQL[role]}
        AND ${ELIGIBLE_GAME_SQL}`;

const FRANCHISE_GAMES_FROM_SQL = `
    FROM game_franchises_game_franchise map
    INNER JOIN game ON game.id = map.gameId
    WHERE map.gameFranchiseId = ? AND ${ELIGIBLE_GAME_SQL}`;

/** Franchises derived from the company's eligible developer/publisher games (design D5). */
const COMPANY_FRANCHISES_FROM_SQL = `
    FROM game_involved_company ic
    INNER JOIN game_involved_companies_game_involved_company map ON map.gameInvolvedCompanyId = ic.id
    INNER JOIN game ON game.id = map.gameId
    INNER JOIN game_franchises_game_franchise franchiseMap ON franchiseMap.gameId = game.id
    INNER JOIN game_franchise franchise ON franchise.id = franchiseMap.gameFranchiseId
    WHERE ic.companyId = ? AND ${COMPANY_ROLE_SQL[CatalogPageCompanyRole.Any]}
        AND ${ELIGIBLE_GAME_SQL}`;

/** Role counts and distinct eligible game count in one pass, on the same rows the role-filtered pages use. */
const COMPANY_COUNTS_SELECT = `
    SELECT COUNT(DISTINCT CASE WHEN ic.developer = 1 THEN game.id END) AS developedCount,
        COUNT(DISTINCT CASE WHEN ic.publisher = 1 THEN game.id END) AS publishedCount,
        COUNT(DISTINCT game.id) AS eligibleCount
    ${companyGamesFromSql(CatalogPageCompanyRole.Any)}`;

const toLogoDto = (logo?: GameCompanyLogo | null): CompanyLogoDto | null =>
    logo
        ? {
              id: Number(logo.id),
              url: logo.url ?? null,
              imageId: logo.imageId ?? null,
              width: logo.width ?? null,
              height: logo.height ?? null,
          }
        : null;

const toCompanySummaryDto = (company: GameCompany): CompanySummaryDto => ({
    id: Number(company.id),
    name: company.name,
    slug: company.slug,
    logo: toLogoDto(company.logo),
});

/** Catalog rows change only through the IGDB sync, so an hour of staleness is acceptable. */
const CACHE_TTL_MS = hours(1);

@Injectable()
export class GameCatalogPagesService {
    private readonly logger = new Logger(GameCatalogPagesService.name);

    constructor(
        private readonly dataSource: DataSource,
        @InjectRepository(Game)
        private readonly gameRepository: Repository<Game>,
        private readonly cacheManager: Cache,
    ) {}

    /** A page of the company's distinct eligible games for the selected role. */
    findCompanyGames(
        companyId: number,
        role: CatalogPageCompanyRole = CatalogPageCompanyRole.Any,
        offset = 0,
        limit = 20,
    ): Promise<TPaginationData<Game>> {
        return this.withCache(
            `catalog-pages:v1:company-games:${companyId}:${role}:${offset}:${limit}`,
            () =>
                this.queryGamePage(
                    companyGamesFromSql(role),
                    [companyId, ...ELIGIBLE_GAME_PARAMS],
                    offset,
                    limit,
                ),
        );
    }

    /** A page of the franchise's eligible games. */
    findFranchiseGames(
        franchiseId: number,
        offset = 0,
        limit = 20,
    ): Promise<TPaginationData<Game>> {
        return this.withCache(
            `catalog-pages:v1:franchise-games:${franchiseId}:${offset}:${limit}`,
            () =>
                this.queryGamePage(
                    FRANCHISE_GAMES_FROM_SQL,
                    [franchiseId, ...ELIGIBLE_GAME_PARAMS],
                    offset,
                    limit,
                ),
        );
    }

    /** Company details with logo, parent, subsidiaries, role counts and derived franchises. */
    findCompanyDetails(companyId: number): Promise<CompanyDetailsResponseDto> {
        return this.withCache(`catalog-pages:v1:company:${companyId}`, () =>
            this.queryCompanyDetails(companyId),
        );
    }

    /** Franchise details with its eligible game count. */
    findFranchiseDetails(
        franchiseId: number,
    ): Promise<FranchiseDetailsResponseDto> {
        return this.withCache(`catalog-pages:v1:franchise:${franchiseId}`, () =>
            this.queryFranchiseDetails(franchiseId),
        );
    }

    private async queryCompanyDetails(
        companyId: number,
    ): Promise<CompanyDetailsResponseDto> {
        const companyRepository = this.dataSource.getRepository(GameCompany);
        // ManyToOne joins keep 1:1 cardinality, avoiding TypeORM's SELECT DISTINCT pre-query.
        const company = await companyRepository
            .createQueryBuilder("company")
            .leftJoinAndSelect("company.logo", "logo")
            .leftJoinAndSelect("company.parent", "parent")
            .leftJoinAndSelect("parent.logo", "parentLogo")
            .where("company.id = :companyId", { companyId })
            .getOne();
        // Not cached: the surrounding withCache only stores a resolved result.
        if (!company) throw new NotFoundException("Company not found.");

        const [subsidiaries, countRows] = await Promise.all([
            companyRepository
                .createQueryBuilder("company")
                .leftJoinAndSelect("company.logo", "logo")
                .where("company.parentId = :companyId", { companyId })
                .orderBy("company.name", "ASC")
                .limit(50)
                .getMany(),
            this.dataSource.query<
                Array<{
                    developedCount: string | number;
                    publishedCount: string | number;
                    eligibleCount: string | number;
                }>
            >(COMPANY_COUNTS_SELECT, [companyId, ...ELIGIBLE_GAME_PARAMS]),
        ]);

        // Franchises require HAVING gameCount >= 2, so companies with < 2 eligible games have none.
        const eligibleCount = Number(countRows[0]?.eligibleCount ?? 0);
        const franchiseRows =
            eligibleCount >= 2
                ? await this.dataSource.query<
                      Array<{
                          id: string | number;
                          name: string | null;
                          slug: string | null;
                          gameCount: string | number;
                      }>
                  >(
                      `SELECT franchise.id, franchise.name, franchise.slug,
                          COUNT(DISTINCT game.id) AS gameCount
                       ${COMPANY_FRANCHISES_FROM_SQL}
                       GROUP BY franchise.id, franchise.name, franchise.slug
                       HAVING gameCount >= 2
                       ORDER BY gameCount DESC, franchise.name ASC
                       LIMIT 12`,
                      [companyId, ...ELIGIBLE_GAME_PARAMS],
                  )
                : [];

        const franchises: CompanyFranchiseDto[] = franchiseRows.map((row) => ({
            id: Number(row.id),
            name: row.name ?? "",
            slug: row.slug ?? "",
            gameCount: Number(row.gameCount),
        }));

        return {
            id: Number(company.id),
            name: company.name,
            slug: company.slug,
            description: company.description ?? null,
            country: company.country ?? null,
            startDate: company.startDate ?? null,
            startDateCategory: company.startDateCategory ?? null,
            url: company.url ?? null,
            logo: toLogoDto(company.logo),
            parent: company.parent ? toCompanySummaryDto(company.parent) : null,
            subsidiaries: subsidiaries.map(toCompanySummaryDto),
            developedCount: Number(countRows[0]?.developedCount ?? 0),
            publishedCount: Number(countRows[0]?.publishedCount ?? 0),
            franchises,
        };
    }

    private async queryFranchiseDetails(
        franchiseId: number,
    ): Promise<FranchiseDetailsResponseDto> {
        const franchise = await this.dataSource
            .getRepository(GameFranchise)
            .findOne({ where: { id: franchiseId } });
        if (!franchise) throw new NotFoundException("Franchise not found.");

        const countRows = await this.dataSource.query<
            Array<{ total: string | number }>
        >(
            `SELECT COUNT(DISTINCT game.id) AS total ${FRANCHISE_GAMES_FROM_SQL}`,
            [franchiseId, ...ELIGIBLE_GAME_PARAMS],
        );

        return {
            id: Number(franchise.id),
            name: franchise.name ?? "",
            slug: franchise.slug ?? "",
            url: franchise.url ?? null,
            gameCount: Number(countRows[0]?.total ?? 0),
        };
    }

    /** Page of IDs first (cheap, indexed), then one lean game+cover lookup that restores the page order. */
    private async queryGamePage(
        fromSql: string,
        params: unknown[],
        offset: number,
        limit: number,
    ): Promise<TPaginationData<Game>> {
        const pageRows = await this.dataSource.query<
            Array<{ id: string | number }>
        >(
            `SELECT game.id AS id ${fromSql}
             GROUP BY game.id
             ORDER BY ${GAME_PAGE_ORDER_SQL}
             LIMIT ? OFFSET ?`,
            [...params, limit, offset],
        );

        const ids = pageRows.map((row) => Number(row.id));
        // A partial page (except an empty non-zero offset) already determines the exact total.
        const totalKnown =
            pageRows.length < limit && (offset === 0 || pageRows.length > 0);

        if (totalKnown) {
            const games = await this.loadGamesInOrder(ids);
            return [games, offset + pageRows.length];
        }

        const [games, countRows] = await Promise.all([
            this.loadGamesInOrder(ids),
            this.dataSource.query<Array<{ total: string | number }>>(
                `SELECT COUNT(DISTINCT game.id) AS total ${fromSql}`,
                params,
            ),
        ]);

        return [games, Number(countRows[0]?.total ?? 0)];
    }

    private async loadGamesInOrder(ids: number[]): Promise<Game[]> {
        if (ids.length === 0) return [];

        const games = await this.gameRepository
            .createQueryBuilder("game")
            .select(RELATED_GAME_FIELDS)
            .leftJoin("game.cover", "cover")
            .addSelect(COLLECTION_COVER_FIELDS)
            .where("game.id IN (:...ids)", { ids })
            .getMany();

        const byId = new Map(games.map((game) => [Number(game.id), game]));
        // Keeps the page order; a game deleted between the two reads is dropped.
        return ids.flatMap((id) => byId.get(id) ?? []);
    }

    /** Fail-open: a cache error reads as a miss and a failed write never fails the request. */
    private async withCache<T>(
        cacheKey: string,
        load: () => Promise<T>,
    ): Promise<T> {
        try {
            const cached = await this.cacheManager.get<T>(cacheKey);
            if (cached) return cached;
        } catch (error) {
            this.logger.warn(`Catalog pages cache read failed: ${error}`);
        }

        const result = await load();
        this.cacheManager.set(cacheKey, result, CACHE_TTL_MS).catch((error) => {
            this.logger.warn(`Catalog pages cache write failed: ${error}`);
        });
        return result;
    }
}
