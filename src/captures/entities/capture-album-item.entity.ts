import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    Unique,
} from "typeorm";
import type { Relation } from "typeorm";
import { Capture } from "./capture.entity";
import { CaptureAlbum } from "./capture-album.entity";

@Entity("capture_album_item")
@Unique("UQ_capture_album_item_album_capture", ["albumId", "captureId"])
@Index("IDX_capture_album_item_album_position", ["albumId", "position"])
export class CaptureAlbumItem {
    @PrimaryGeneratedColumn("uuid")
    id: string;

    @ManyToOne(() => CaptureAlbum, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "albumId",
        foreignKeyConstraintName: "FK_capture_album_item_album",
    })
    album: Relation<CaptureAlbum>;

    @Column({ type: "varchar", length: 36 })
    albumId: string;

    @ManyToOne(() => Capture, { onDelete: "CASCADE" })
    @JoinColumn({
        name: "captureId",
        foreignKeyConstraintName: "FK_capture_album_item_capture",
    })
    capture: Relation<Capture>;

    @Column({ type: "varchar", length: 36 })
    captureId: string;

    /** Zero-based order inside the album. */
    @Column({ type: "int" })
    position: number;

    @Column({ type: "varchar", length: 120, nullable: true })
    chapterTitle: string | null;

    @Column({ type: "varchar", length: 1000, nullable: true })
    narrativeText: string | null;

    @CreateDateColumn({ type: "datetime", precision: 6 })
    createdAt: Date;
}
