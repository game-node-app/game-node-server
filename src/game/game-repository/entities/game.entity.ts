import {
    Column,
    CreateDateColumn,
    Entity,
    JoinTable,
    ManyToMany,
    ManyToOne,
    OneToMany,
    OneToOne,
    JoinColumn,
    Index,
    PrimaryColumn,
    UpdateDateColumn,
} from "typeorm";
import { GameAlternativeName } from "./game-alternative-name.entity";
import { GameArtwork } from "./game-artwork.entity";
import {
    EGameCategory,
    EGameStatus,
    EGameStorageSource,
} from "../game-repository.constants";
import { GameCover } from "./game-cover.entity";
import { GameScreenshot } from "./game-screenshot.entity";
import { GameVideo } from "./game-video.entity";
import { GameExternalGame } from "../../external-game/entity/game-external-game.entity";
import { GameFranchise } from "./game-franchise.entity";
import { GameLocalization } from "./game-localization.entity";
import { GameMode } from "./game-mode.entity";
import { GameGenre } from "./game-genre.entity";
import { GameKeyword } from "./game-keyword.entity";
import { GamePlatform } from "./game-platform.entity";
import { GameInvolvedCompany } from "./game-involved-company.entity";
import { GameTheme } from "./game-theme.entity";
import { GamePlayerPerspective } from "./game-player-perspective.entity";
import { GameEngine } from "./game-engine.entity";
import { StatisticsTarget } from "../../../statistics/entity/statistics-target.entity";
import { ApiHideProperty, ApiProperty } from "@nestjs/swagger";

/**
 * For future maintainers:
 * I've tried to work my way with this using cascades, but it didn't work:
 * There's a bug in the .save() method for models that have OneToMany relationships:
 * https://github.com/typeorm/typeorm/issues/3095
 * The issue is open since 2018, so it will probably never be fixed.
 * I just saved you from 4 hours of debugging, you're welcome ;)
 *
 * TL;DR: Do not use .save() for this or related models.
 * */
@Entity()
@Index("UQ_game_statistics_target", ["statisticsTargetId"], { unique: true })
@Index("IDX_game_statistics_ranking", [
    "id",
    "statisticsTargetId",
    "status",
    "category",
])
@Index("IDX_game_release_category", ["firstReleaseDate", "category"])
@Index("IDX_game_id_category_release", ["id", "category", "firstReleaseDate"])
export class Game {
    /**
     * Should be mapped to the IGDB ID of the game.
     * */
    @PrimaryColumn({
        type: "bigint",
    })
    id: number;
    // Fields
    @Column()
    name: string;
    // MySQL-maintained normalized copy of `name` for library search; never written or selected.
    @ApiHideProperty()
    @Column({
        type: "varchar",
        length: 255,
        generatedType: "STORED",
        asExpression:
            "TRIM(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(`name`, '[\\'‘’＇]', ''), '[\\\\p{P}\\\\p{S}]+', ' '), '\\\\s+', ' '))",
        insert: false,
        update: false,
        select: false,
    })
    searchName: string;
    // URL-safe, unique name.
    @Column()
    slug: string;
    @Column("double", {
        nullable: true,
    })
    aggregatedRating?: number;
    @Column("int", {
        nullable: true,
    })
    aggregatedRatingCount?: number;
    @Column("double", {
        nullable: true,
    })
    totalRating?: number | null;
    @Column("int", {
        nullable: true,
    })
    totalRatingCount?: number | null;
    @Column({
        type: Number,
        default: EGameCategory.Main,
    })
    category: EGameCategory;
    @Column({
        type: Number,
        default: EGameStatus.Released,
    })
    status: EGameStatus;
    @Column("text", {
        nullable: true,
    })
    summary: string;
    @Column("text", {
        nullable: true,
    })
    storyline: string;
    @Column("varchar", {
        nullable: true,
    })
    checksum: string;
    @Column("text", {
        nullable: true,
    })
    url: string;
    @Column({
        nullable: true,
        type: "datetime",
    })
    firstReleaseDate: Date;
    @CreateDateColumn({
        type: "datetime",
    })
    createdAt: Date;
    @UpdateDateColumn({
        type: "datetime",
    })
    updatedAt: Date;

    @Column({ type: "datetime", precision: 3, nullable: true })
    igdbUpdatedAt: Date | null;

    @OneToOne(() => StatisticsTarget, { nullable: true, onDelete: "RESTRICT" })
    @JoinColumn({ name: "statisticsTargetId" })
    statisticsTarget: StatisticsTarget | null;
    @Column({ type: "bigint", unsigned: true, nullable: true })
    statisticsTargetId: number | null;

    //
    // **Self-referencing relationships**
    //

    // IGDB `version_parent`/`version_title`: links an edition to its base game.
    @Index("IDX_game_version_parent")
    @Column({ type: "bigint", nullable: true })
    versionParentId: number | null;
    @ManyToOne(() => Game, { nullable: true, onDelete: "SET NULL" })
    @JoinColumn({
        name: "versionParentId",
        foreignKeyConstraintName: "FK_game_version_parent",
    })
    versionParent: Game | null;
    @Column({ type: "varchar", nullable: true })
    versionTitle: string | null;

    @ManyToMany(() => Game, (game) => game.dlcOf, {
        nullable: true,
    })
    @JoinTable()
    dlcs: Game[];
    @ManyToMany(() => Game, (game) => game.dlcs, {
        nullable: true,
    })
    dlcOf: Game[];

    @ManyToMany(() => Game, (game) => game.expansionOf, {
        nullable: true,
    })
    @JoinTable()
    expansions: Game[];
    @ManyToMany(() => Game, (game) => game.expansions, {
        nullable: true,
    })
    expansionOf: Game[];

    @ManyToMany(() => Game, (game) => game.expandedGameOf, {
        nullable: true,
    })
    @JoinTable()
    expandedGames: Game[];
    @ManyToMany(() => Game, (game) => game.expandedGames, {
        nullable: true,
    })
    expandedGameOf: Game[];
    @ManyToMany(() => Game, (game) => game.similarGameOf, {
        nullable: true,
    })
    @JoinTable()
    similarGames: Game[];
    @ManyToMany(() => Game, (game) => game.similarGames, {
        nullable: true,
    })
    similarGameOf: Game[];
    @ManyToMany(() => Game, (game) => game.remakeOf, {
        nullable: true,
    })
    @JoinTable()
    remakes: Game[];
    @ManyToMany(() => Game, (game) => game.remakes)
    remakeOf: Game[];
    @ManyToMany(() => Game, (game) => game.remasterOf)
    @JoinTable()
    remasters: Game[];
    @ManyToMany(() => Game, (game) => game.remasters)
    remasterOf: Game[];
    //
    // **Relationships**
    //
    @OneToOne(() => GameCover, (cover) => cover.game, {
        nullable: true,
    })
    @ApiProperty({ type: () => GameCover, nullable: true })
    cover: GameCover;
    @OneToMany(
        () => GameAlternativeName,
        (gameAlternativeName) => gameAlternativeName.game,
        {
            nullable: true,
        },
    )
    alternativeNames: GameAlternativeName[];
    @OneToMany(() => GameArtwork, (gameArtwork) => gameArtwork.game, {
        nullable: true,
    })
    artworks: GameArtwork[];
    @OneToMany(() => GameScreenshot, (gameScreenshot) => gameScreenshot.game, {
        nullable: true,
    })
    screenshots: GameScreenshot[];
    @OneToMany(() => GameVideo, (video) => video.game, { nullable: true })
    videos: GameVideo[];

    @OneToMany(
        () => GameLocalization,
        (gameLocalization) => gameLocalization.game,
        {
            nullable: true,
        },
    )
    gameLocalizations: GameLocalization[];
    @ManyToMany(() => GameMode, (gameMode) => gameMode.game, {
        nullable: true,
    })
    @JoinTable()
    gameModes: GameMode[];
    @ManyToMany(() => GameGenre, (gameGenre) => gameGenre.games, {
        nullable: true,
    })
    @JoinTable()
    genres: GameGenre[];
    @ManyToMany(() => GameTheme, (gameTheme) => gameTheme.games)
    @JoinTable()
    themes: GameTheme[];

    @ManyToMany(() => GamePlayerPerspective, (perspective) => perspective.games)
    @JoinTable()
    playerPerspectives: GamePlayerPerspective[];
    @ManyToMany(() => GameEngine, (engine) => engine.games)
    @JoinTable()
    gameEngines: GameEngine[];

    @ManyToMany(() => GameKeyword, (gameKeyword) => gameKeyword.game, {
        nullable: true,
    })
    @JoinTable()
    keywords: GameKeyword[];
    @ManyToMany(() => GameFranchise, (gameFranchise) => gameFranchise.games, {
        nullable: true,
    })
    @JoinTable()
    franchises: GameFranchise[];
    @ManyToMany(() => GamePlatform, (gamePlatform) => gamePlatform.games, {
        nullable: true,
    })
    platforms: GamePlatform[];
    @OneToMany(
        () => GameExternalGame,
        (gameExternalGame) => gameExternalGame.game,
        {
            nullable: true,
        },
    )
    externalGames: GameExternalGame[];
    @ManyToMany(
        () => GameInvolvedCompany,
        (involvedCompany) => involvedCompany.games,
    )
    @JoinTable()
    involvedCompanies: GameInvolvedCompany[];
    /**
     * Oh dear maintainer, please forgive me for using transient fields.
     */
    source = EGameStorageSource.MYSQL;
}
