import { ApiProperty } from "@nestjs/swagger";

export class CompanyLogoDto {
    @ApiProperty({ type: Number })
    id: number;
    @ApiProperty({ type: String, nullable: true })
    url: string | null;
    @ApiProperty({ type: String, nullable: true })
    imageId: string | null;
    @ApiProperty({ type: Number, nullable: true })
    width: number | null;
    @ApiProperty({ type: Number, nullable: true })
    height: number | null;
}

export class CompanySummaryDto {
    @ApiProperty({ type: Number })
    id: number;
    @ApiProperty({ type: String })
    name: string;
    @ApiProperty({ type: String })
    slug: string;
    @ApiProperty({ type: () => CompanyLogoDto, nullable: true })
    logo: CompanyLogoDto | null;
}

export class CompanyFranchiseDto {
    @ApiProperty({ type: Number })
    id: number;
    @ApiProperty({ type: String })
    name: string;
    @ApiProperty({ type: String })
    slug: string;
    @ApiProperty({ type: Number })
    gameCount: number;
}

export class CompanyDetailsResponseDto {
    @ApiProperty({ type: Number })
    id: number;
    @ApiProperty({ type: String })
    name: string;
    @ApiProperty({ type: String })
    slug: string;
    @ApiProperty({ type: String, nullable: true })
    description: string | null;
    @ApiProperty({
        type: Number,
        nullable: true,
        description: "IGDB ISO 3166-1 numeric country code, as stored.",
    })
    country: number | null;
    @ApiProperty({ type: Date, nullable: true })
    startDate: Date | null;
    @ApiProperty({
        type: String,
        nullable: true,
        description: "Precision of the founding date, as stored.",
    })
    startDateCategory: string | null;
    @ApiProperty({ type: String, nullable: true })
    url: string | null;
    @ApiProperty({ type: () => CompanyLogoDto, nullable: true })
    logo: CompanyLogoDto | null;
    @ApiProperty({ type: () => CompanySummaryDto, nullable: true })
    parent: CompanySummaryDto | null;
    @ApiProperty({ type: () => CompanySummaryDto, isArray: true })
    subsidiaries: CompanySummaryDto[];
    @ApiProperty({ type: Number })
    developedCount: number;
    @ApiProperty({ type: Number })
    publishedCount: number;
    @ApiProperty({ type: () => CompanyFranchiseDto, isArray: true })
    franchises: CompanyFranchiseDto[];
}
