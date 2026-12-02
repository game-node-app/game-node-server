import { ApiProperty } from "@nestjs/swagger";
import { Game } from "../entities/game.entity";

export class GameRelatedGamesResponseDto {
    @ApiProperty({ type: () => Game, isArray: true })
    similarGames: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    dlcs: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    dlcOf: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    expansions: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    expansionOf: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    expandedGames: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    expandedGameOf: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    remakes: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    remakeOf: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    remasters: Game[];
    @ApiProperty({ type: () => Game, isArray: true })
    remasterOf: Game[];
}
