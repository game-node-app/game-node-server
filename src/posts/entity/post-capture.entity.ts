import {
    Column,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { Capture } from "../../captures/entities/capture.entity";
import { Post } from "./post.entity";

@Entity("post_capture")
@Index("UQ_post_capture_post_capture", ["postId", "captureId"], {
    unique: true,
})
@Index("UQ_post_capture_post_position", ["postId", "position"], {
    unique: true,
})
@Index("IDX_post_capture_capture", ["captureId"])
export class PostCapture {
    @PrimaryGeneratedColumn("uuid")
    id: string;

    @ManyToOne(() => Post, { nullable: false, onDelete: "CASCADE" })
    @JoinColumn({
        name: "postId",
        foreignKeyConstraintName: "FK_post_capture_post",
    })
    post: Relation<Post>;

    @Column({ type: "varchar", length: 36 })
    postId: string;

    @ManyToOne(() => Capture, { nullable: false, onDelete: "CASCADE" })
    @JoinColumn({
        name: "captureId",
        foreignKeyConstraintName: "FK_post_capture_capture",
    })
    capture: Relation<Capture>;

    @Column({ type: "varchar", length: 36 })
    captureId: string;

    /** Zero-based content order of the linked capture in the post. */
    @Column({ type: "int" })
    position: number;
}
