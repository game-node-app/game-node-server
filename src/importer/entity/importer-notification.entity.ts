import {
    Column,
    Entity,
    JoinTable,
    ManyToMany,
    ManyToOne,
    PrimaryGeneratedColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Library } from "../../libraries/entities/library.entity";
import { GameExternalGame } from "../../game/external-game/entity/game-external-game.entity";
import { EImporterSource } from "../importer.constants";

@Entity()
export class ImporterWatchNotification {
    @PrimaryGeneratedColumn()
    id: number;

    @ManyToOne(() => Library, {
        nullable: false,
        onDelete: "CASCADE",
    })
    library: Relation<Library>;
    @Column({
        nullable: false,
    })
    libraryUserId: string;

    @Column({
        type: String,
        nullable: false,
    })
    source: EImporterSource;

    @ManyToMany(() => GameExternalGame, {
        nullable: true,
    })
    @JoinTable()
    games: Relation<GameExternalGame[]> | null;

    @Column({
        nullable: false,
        default: 0,
    })
    autoImportedCount: number;

    @Column({
        nullable: false,
        default: 0,
    })
    autoImportSkippedCount: number;
    @Column({ default: 0 })
    autoImportFailedCount: number;
}
