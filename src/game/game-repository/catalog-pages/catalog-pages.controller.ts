import {
    BadRequestException,
    Controller,
    Get,
    Injectable,
    Param,
    ParseIntPipe,
    Query,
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

/** IGDB IDs are positive integers; ParseIntPipe has already rejected non-numeric input. */
@Injectable()
class PositiveIntPipe implements PipeTransform<number, number> {
    transform(value: number): number {
        if (!Number.isInteger(value) || value <= 0)
            throw new BadRequestException("id must be a positive integer");
        return value;
    }
}

@Controller("game")
@ApiTags("catalog-pages")
export class GameCatalogPagesController {
    constructor(
        private readonly catalogPagesService: GameCatalogPagesService,
    ) {}

    @Get("companies/:id")
    @ApiOkResponse({ type: CompanyDetailsResponseDto })
    getCompanyDetails(@Param("id", ParseIntPipe, PositiveIntPipe) id: number) {
        return this.catalogPagesService.findCompanyDetails(id);
    }

    @Get("companies/:id/games")
    @ApiOkResponse({ type: CatalogGamesPaginatedResponseDto })
    async getCompanyGames(
        @Param("id", ParseIntPipe, PositiveIntPipe) id: number,
        @Query() query: FindCompanyGamesQueryDto,
    ) {
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 20;
        return buildPaginationResponse(
            await this.catalogPagesService.findCompanyGames(
                id,
                query.role,
                offset,
                limit,
            ),
            { offset, limit },
        );
    }

    @Get("franchises/:id")
    @ApiOkResponse({ type: FranchiseDetailsResponseDto })
    getFranchiseDetails(
        @Param("id", ParseIntPipe, PositiveIntPipe) id: number,
    ) {
        return this.catalogPagesService.findFranchiseDetails(id);
    }

    @Get("franchises/:id/games")
    @ApiOkResponse({ type: CatalogGamesPaginatedResponseDto })
    async getFranchiseGames(
        @Param("id", ParseIntPipe, PositiveIntPipe) id: number,
        @Query() query: FindFranchiseGamesQueryDto,
    ) {
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 20;
        return buildPaginationResponse(
            await this.catalogPagesService.findFranchiseGames(
                id,
                offset,
                limit,
            ),
            { offset, limit },
        );
    }
}
