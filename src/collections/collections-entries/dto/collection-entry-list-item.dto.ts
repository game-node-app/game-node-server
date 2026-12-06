import { ApiProperty, OmitType } from "@nestjs/swagger";
import { CollectionEntry } from "../entities/collection-entry.entity";
import { Game } from "../../../game/game-repository/entities/game.entity";

/** The listing's compact game: the long text columns are not hydrated (design 2). */
export class CollectionEntryListItemGameDto extends OmitType(Game, [
    "summary",
    "storyline",
    "url",
    "checksum",
] as const) {}

export class CollectionEntryListItemDto extends CollectionEntry {
    @ApiProperty({ type: CollectionEntryListItemGameDto })
    declare game: Game;
    @ApiProperty({ type: Number, nullable: true })
    rating: number | null;
    @ApiProperty({ type: Number })
    playtimeSeconds: number;
}
