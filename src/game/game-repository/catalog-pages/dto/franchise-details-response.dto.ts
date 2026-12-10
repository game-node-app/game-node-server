import { ApiProperty } from "@nestjs/swagger";

export class FranchiseDetailsResponseDto {
    @ApiProperty({ type: Number })
    id: number;
    @ApiProperty({ type: String })
    name: string;
    @ApiProperty({ type: String })
    slug: string;
    @ApiProperty({ type: String, nullable: true })
    url: string | null;
    @ApiProperty({ type: Number })
    gameCount: number;
}
