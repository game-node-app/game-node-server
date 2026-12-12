import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    ManyToOne,
    OneToMany,
    PrimaryColumn,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import {
    EGameExternalGameCategory,
    EGameExternalGameMedia,
} from "../../game-repository/game-repository.constants";
import { Game } from "../../game-repository/entities/game.entity";
import { PsnExtraMappings } from "./psn-extra-mappings.entity";

@Entity()
// This index avoids table scan in 'importer' services.
// E.g.: SELECT * FROM game_external_game geg WHERE geg.category = 1 AND geg.uid = '604140';
@Index(["uid", "category"])
export class GameExternalGame {
    @PrimaryColumn("bigint")
    id: number;

    /**
     * Corresponds to the game id on the target source (see GameExternalGameCategory).
     * It's called uid, not uuid.
     */
    @Column({
        type: "varchar",
        length: 255,
    })
    uid: string;
    @Column({
        type: Number,
        nullable: true,
    })
    category?: EGameExternalGameCategory;
    @Column({
        type: Number,
        nullable: true,
    })
    media?: EGameExternalGameMedia;
    @Column("text", {
        nullable: true,
    })
    checksum?: string;
    @Column("text", {
        nullable: true,
    })
    name?: string;
    @Column("text", {
        nullable: true,
    })
    url?: string;
    @Column("int", {
        nullable: true,
    })
    year?: number;

    /** Who owns this row: the IGDB catalog sync, a bulk fill job, a moderator or an admin's MCP agent. */
    @Column("varchar", { length: 16, default: "igdb" })
    origin: "igdb" | "bulk" | "curated" | "agent";

    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;
    // Relationships
    @ManyToOne(() => Game, (game) => game.externalGames, {
        nullable: false,
    })
    game: Relation<Game>;
    @Column({
        nullable: false,
    })
    gameId: number;

    @OneToMany(() => PsnExtraMappings, (psm) => psm.externalGame)
    psnExtraMappings: Relation<PsnExtraMappings[]> | null;
}
