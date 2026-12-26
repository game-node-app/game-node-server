import {
    BadRequestException,
    Controller,
    Get,
    Injectable,
    Param,
    ParseIntPipe,
    Query,
    Res,
} from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { buildPaginationResponse } from "../../../utils/pagination/buildPaginationResponse";
import { GameCatalogPagesService } from "./catalog-pages.service";
import {
    CatalogGamesPaginatedResponseDto,
    FindCompanyGamesQueryDto,
    FindFranchiseGamesQueryDto,
} from "./dto/catalog-pages.dto";
import { CompanyDetailsResponseDto } from "./dto/company-details-response.dto";
import { FranchiseDetailsResponseDto } from "./dto/franchise-details-response.dto";
import type { PipeTransform } from "@nestjs/common";
import type { Response } from "express";

/** IGDB IDs are positive integers; ParseIntPipe has already rejected non-numeric input. */
@Injectable()
class PositiveIntPipe implements PipeTransform<number, number> {
    transform(value: number): number {
        if (!Number.isInteger(value) || value <= 0)
            throw new BadRequestException("id must be a positive integer");
        return value;
    }
}

const CATALOG_PAGE_CACHE_CONTROL =
    "public, max-age=300, stale-while-revalidate=3600";

@Controller("game")
@ApiTags("catalog-pages")
export class GameCatalogPagesController {
    constructor(
        private readonly catalogPagesService: GameCatalogPagesService,
    ) {}

    @Get("companies/:id")
    @ApiOkResponse({ type: CompanyDetailsResponseDto })
    async getCompanyDetails(
        @Param("id", ParseIntPipe, PositiveIntPipe) id: number,
        @Res({ passthrough: true }) res: Response,
    ) {
        const result = await this.catalogPagesService.findCompanyDetails(id);
        res.setHeader("Cache-Control", CATALOG_PAGE_CACHE_CONTROL);
        return result;
    }

    @Get("companies/:id/games")
    @ApiOkResponse({ type: CatalogGamesPaginatedResponseDto })
    async getCompanyGames(
        @Param("id", ParseIntPipe, PositiveIntPipe) id: number,
        @Query() query: FindCompanyGamesQueryDto,
        @Res({ passthrough: true }) res: Response,
    ) {
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 20;
        const result = buildPaginationResponse(
            await this.catalogPagesService.findCompanyGames(
                id,
                query.role,
                offset,
                limit,
            ),
            { offset, limit },
        );
        res.setHeader("Cache-Control", CATALOG_PAGE_CACHE_CONTROL);
        return result;
    }

    @Get("franchises/:id")
    @ApiOkResponse({ type: FranchiseDetailsResponseDto })
    async getFranchiseDetails(
        @Param("id", ParseIntPipe, PositiveIntPipe) id: number,
        @Res({ passthrough: true }) res: Response,
    ) {
        const result = await this.catalogPagesService.findFranchiseDetails(id);
        res.setHeader("Cache-Control", CATALOG_PAGE_CACHE_CONTROL);
        return result;
    }

    @Get("franchises/:id/games")
    @ApiOkResponse({ type: CatalogGamesPaginatedResponseDto })
    async getFranchiseGames(
        @Param("id", ParseIntPipe, PositiveIntPipe) id: number,
        @Query() query: FindFranchiseGamesQueryDto,
        @Res({ passthrough: true }) res: Response,
    ) {
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 20;
        const result = buildPaginationResponse(
            await this.catalogPagesService.findFranchiseGames(
                id,
                offset,
                limit,
            ),
            { offset, limit },
        );
        res.setHeader("Cache-Control", CATALOG_PAGE_CACHE_CONTROL);
        return result;
    }
}
