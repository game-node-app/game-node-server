import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    JoinTable,
    ManyToMany,
    ManyToOne,
    OneToMany,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Collection } from "../../entities/collection.entity";
import { Game } from "../../../game/game-repository/entities/game.entity";
import { GamePlatform } from "../../../game/game-repository/entities/game-platform.entity";
import { CollectionEntryToCollection } from "./collection-entry-to-collection.entity";
import { Expose } from "class-transformer";
import { CollectionEntryStatus } from "../collections-entries.constants";
import { ApiProperty } from "@nestjs/swagger";
import { Library } from "../../../libraries/entities/library.entity";
import { LibraryVisibility } from "../../../libraries/library-visibility.constants";

/**
 * Represents an entry (game) in one or multiple collections. <br>
 * Each CollectionEntry corresponds to a single game, but may be available in multiple collections.
 * @class CollectionEntry
 */
@Entity()
@Index("IDX_collection_entry_library_visibility", [
    "libraryUserId",
    "visibility",
])
@Index("IDX_collection_entry_visibility", ["visibility"])
@Index("IDX_collection_entry_library_game", ["libraryUserId", "gameId"], {
    unique: true,
})
@Index("IDX_collection_entry_library_created", ["libraryUserId", "createdAt"])
export class CollectionEntry {
    @PrimaryGeneratedColumn("uuid")
    id: string;
    @ManyToOne(() => Game, {
        nullable: false,
    })
    game: Relation<Game>;
    @Column({ nullable: false })
    gameId: number;
    /**
     * The platforms on which the user owns the game.
     */
    @ManyToMany(() => GamePlatform, (platform) => platform.collectionEntries, {
        nullable: false,
    })
    @JoinTable()
    ownedPlatforms: Relation<GamePlatform[]>;

    @OneToMany(() => CollectionEntryToCollection, (map) => map.collectionEntry)
    collectionsMap: Relation<CollectionEntryToCollection[]>;

    @Expose()
    @ApiProperty({
        type: () => Collection,
        description: "Collections this entry belongs to",
        required: true,
        isArray: true,
    })
    public get collections(): Collection[] {
        return this.collectionsMap?.map((map) => map.collection) ?? [];
    }

    @Column({
        default: false,
    })
    isFavorite: boolean;
    @Column({
        nullable: false,
        default: CollectionEntryStatus.PLANNED,
        type: "varchar",
    })
    status: CollectionEntryStatus;

    @ApiProperty({ enum: LibraryVisibility })
    @Column({
        nullable: false,
        type: "varchar",
        length: 16,
        default: LibraryVisibility.Public,
    })
    visibility: LibraryVisibility;

    @ManyToOne(() => Library, {
        nullable: false,
        onDelete: "CASCADE",
    })
    @JoinColumn({
        foreignKeyConstraintName: "FK_collection_entry_library_user",
    })
    library: Relation<Library>;

    @Column({
        nullable: false,
        type: "varchar",
        length: 36,
    })
    libraryUserId: string;

    @Column({
        nullable: true,
        type: "timestamp",
    })
    finishedAt: Date | null;

    @Column({
        nullable: true,
        type: "timestamp",
    })
    startedAt: Date | null;

    @Column({
        nullable: true,
        type: "timestamp",
    })
    droppedAt: Date | null;

    @Column({
        nullable: true,
        type: "timestamp",
    })
    plannedAt: Date | null;

    @CreateDateColumn()
    @Expose()
    createdAt: Date;

    @UpdateDateColumn()
    @Expose()
    updatedAt: Date;
}
