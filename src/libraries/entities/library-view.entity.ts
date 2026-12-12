import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Library } from "./library.entity";

/**
 * A named library page view (URL query, sidebar flag, default flag) owned by one library.
 * The query is opaque to the server.
 */
@Entity("library_view")
@Index("IDX_library_view_library_position", ["libraryUserId", "position"])
export class LibraryView {
    @PrimaryGeneratedColumn("uuid")
    id: string;
    @ManyToOne(() => Library, {
        nullable: false,
        onDelete: "CASCADE",
    })
    @JoinColumn({
        foreignKeyConstraintName: "FK_library_view_library",
    })
    library: Relation<Library>;
    @Column({
        nullable: false,
        type: "varchar",
        length: 36,
    })
    libraryUserId: string;
    @Column({
        nullable: false,
        type: "varchar",
        length: 80,
    })
    name: string;
    @Column({
        nullable: false,
        type: "varchar",
        length: 2048,
    })
    query: string;
    @Column({
        nullable: false,
        type: "boolean",
        default: false,
    })
    showInSidebar: boolean;
    @Column({
        nullable: false,
        type: "boolean",
        default: false,
    })
    isDefault: boolean;
    @Column({
        nullable: false,
        type: "int",
    })
    position: number;
    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;
}
