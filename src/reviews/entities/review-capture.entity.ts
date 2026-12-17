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
import { Review } from "./review.entity";

@Entity("review_capture")
@Index("UQ_review_capture_review_capture", ["reviewId", "captureId"], {
    unique: true,
})
@Index("IDX_review_capture_review_position", ["reviewId", "position"])
@Index("IDX_review_capture_capture", ["captureId"])
export class ReviewCapture {
    @PrimaryGeneratedColumn("uuid")
    id: string;

    @ManyToOne(() => Review, { nullable: false, onDelete: "CASCADE" })
    @JoinColumn({
        name: "reviewId",
        foreignKeyConstraintName: "FK_review_capture_review",
    })
    review: Relation<Review>;

    @Column({ type: "varchar", length: 36 })
    reviewId: string;

    @ManyToOne(() => Capture, { nullable: false, onDelete: "CASCADE" })
    @JoinColumn({
        name: "captureId",
        foreignKeyConstraintName: "FK_review_capture_capture",
    })
    capture: Relation<Capture>;

    @Column({ type: "varchar", length: 36 })
    captureId: string;

    /** Zero-based content order of the linked capture in the review. */
    @Column({ type: "int" })
    position: number;
}
