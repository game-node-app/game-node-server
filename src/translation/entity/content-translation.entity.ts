import {
    Column,
    CreateDateColumn,
    Entity,
    ManyToOne,
    PrimaryGeneratedColumn,
    Unique,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { ActivityComment } from "../../comment/entity/activity-comment.entity";
import { PostComment } from "../../comment/entity/post-comment.entity";
import { ReviewComment } from "../../comment/entity/review-comment.entity";
import { Collection } from "../../collections/entities/collection.entity";
import { CaptureAlbumItem } from "../../captures/entities/capture-album-item.entity";
import { CaptureAlbum } from "../../captures/entities/capture-album.entity";
import { CaptureComment } from "../../captures/entities/capture-comment.entity";
import { Capture } from "../../captures/entities/capture.entity";
import { Post } from "../../posts/entity/post.entity";
import { Profile } from "../../profile/entities/profile.entity";
import { Review } from "../../reviews/entities/review.entity";
import { ContentTranslationSourceType } from "../translation.registry";
import type { SupportedLocale } from "../translation.registry";

/**
 * One stored translation of one user-written content row.
 * Exactly one of the nullable source FKs is set; the migration enforces it.
 */
@Entity()
@Unique(["reviewId", "targetLocale"])
@Unique(["postId", "targetLocale"])
@Unique(["reviewCommentId", "targetLocale"])
@Unique(["activityCommentId", "targetLocale"])
@Unique(["postCommentId", "targetLocale"])
@Unique(["profileUserId", "targetLocale"])
@Unique(["collectionId", "targetLocale"])
@Unique(["captureId", "targetLocale"])
@Unique(["captureCommentId", "targetLocale"])
@Unique(["captureAlbumId", "targetLocale"])
@Unique(["captureAlbumItemId", "targetLocale"])
export class ContentTranslation {
    @PrimaryGeneratedColumn("uuid")
    id: string;

    @Column({ type: "varchar", length: 32 })
    sourceType: ContentTranslationSourceType;

    @ManyToOne(() => Review, { nullable: true, onDelete: "CASCADE" })
    review: Relation<Review> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    reviewId: string | null;

    @ManyToOne(() => Post, { nullable: true, onDelete: "CASCADE" })
    post: Relation<Post> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    postId: string | null;

    @ManyToOne(() => ReviewComment, { nullable: true, onDelete: "CASCADE" })
    reviewComment: Relation<ReviewComment> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    reviewCommentId: string | null;

    @ManyToOne(() => ActivityComment, { nullable: true, onDelete: "CASCADE" })
    activityComment: Relation<ActivityComment> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    activityCommentId: string | null;

    @ManyToOne(() => PostComment, { nullable: true, onDelete: "CASCADE" })
    postComment: Relation<PostComment> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    postCommentId: string | null;

    @ManyToOne(() => Profile, { nullable: true, onDelete: "CASCADE" })
    profile: Relation<Profile> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    profileUserId: string | null;

    @ManyToOne(() => Collection, { nullable: true, onDelete: "CASCADE" })
    collection: Relation<Collection> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    collectionId: string | null;

    @ManyToOne(() => Capture, { nullable: true, onDelete: "CASCADE" })
    capture: Relation<Capture> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    captureId: string | null;

    @ManyToOne(() => CaptureComment, { nullable: true, onDelete: "CASCADE" })
    captureComment: Relation<CaptureComment> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    captureCommentId: string | null;

    @ManyToOne(() => CaptureAlbum, { nullable: true, onDelete: "CASCADE" })
    captureAlbum: Relation<CaptureAlbum> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    captureAlbumId: string | null;

    @ManyToOne(() => CaptureAlbumItem, { nullable: true, onDelete: "CASCADE" })
    captureAlbumItem: Relation<CaptureAlbumItem> | null;
    @Column({ type: "varchar", length: 36, nullable: true })
    captureAlbumItemId: string | null;

    @Column({ type: "varchar", length: 8 })
    targetLocale: SupportedLocale;

    /** Detected BCP-47 code of the source text. */
    @Column({ type: "varchar", length: 16 })
    sourceLanguage: string;

    /** SHA-256 hex of the exact source text. */
    @Column({ type: "char", length: 64 })
    sourceChecksum: string;

    @Column({ type: "longtext" })
    content: string;

    @Column({ type: "varchar", length: 128 })
    model: string;

    /**
     * Set when translation of `sourceChecksum` permanently failed after all job
     * attempts. The row then carries empty `content` so the sweep skips it until
     * the source text changes.
     */
    @Column({ type: "datetime", precision: 6, nullable: true })
    failedAt: Date | null;

    @Column({ type: "varchar", length: 255, nullable: true })
    failureReason: string | null;

    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;
}
