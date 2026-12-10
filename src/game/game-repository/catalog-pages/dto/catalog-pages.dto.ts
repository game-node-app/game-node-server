import { ApiProperty, PickType } from "@nestjs/swagger";
import { IsEnum, IsOptional } from "class-validator";
import { BaseFindDto } from "../../../../utils/base-find.dto";
import {
    PaginationInfo,
    PaginationResponseDto,
} from "../../../../utils/pagination/pagination-response.dto";
import { Game } from "../../entities/game.entity";
import {
    EGameCategory,
    EGameStatus,
    EGameStorageSource,
} from "../../game-repository.constants";
import { CatalogPageCompanyRole } from "../catalog-pages.constants";

export class FindCompanyGamesQueryDto extends PickType(BaseFindDto<Game>, [
    "offset",
    "limit",
]) {
    @IsOptional()
    @IsEnum(CatalogPageCompanyRole)
    @ApiProperty({
        enum: CatalogPageCompanyRole,
        required: false,
        default: CatalogPageCompanyRole.Any,
        description: "Company role a game matches; either role when omitted.",
    })
    role?: CatalogPageCompanyRole = CatalogPageCompanyRole.Any;
}

export class FindFranchiseGamesQueryDto extends PickType(BaseFindDto<Game>, [
    "offset",
    "limit",
]) {}

/** Cover fields the lean game lookup selects (COLLECTION_COVER_FIELDS). */
export class CatalogGameCoverDto {
    @ApiProperty({ type: Number })
    id: number;
    @ApiProperty({ type: String, nullable: true })
    imageId: string | null;
    @ApiProperty({ type: String, nullable: true })
    url: string | null;
    @ApiProperty({ type: Number, nullable: true })
    width: number | null;
    @ApiProperty({ type: Number, nullable: true })
    height: number | null;
}

/** The lean game shape catalog pages return (RELATED_GAME_FIELDS + cover). */
export class CatalogGameDto {
    @ApiProperty({ type: Number })
    id: number;
    @ApiProperty({ type: String })
    name: string;
    @ApiProperty({ type: String })
    slug: string;
    @ApiProperty({ enum: EGameCategory, type: Number })
    category: EGameCategory;
    @ApiProperty({ enum: EGameStatus, type: Number })
    status: EGameStatus;
    @ApiProperty({ type: Date, nullable: true })
    firstReleaseDate: Date | null;
    @ApiProperty({ type: () => CatalogGameCoverDto, nullable: true })
    cover: CatalogGameCoverDto | null;
    @ApiProperty({
        enum: EGameStorageSource,
        default: EGameStorageSource.MYSQL,
    })
    source: EGameStorageSource;
}

export class CatalogGamesPaginatedResponseDto
    implements PaginationResponseDto<CatalogGameDto>
{
    @ApiProperty({ type: () => CatalogGameDto, isArray: true })
    data: CatalogGameDto[];
    @ApiProperty({ type: PaginationInfo })
    pagination: PaginationInfo;
}
