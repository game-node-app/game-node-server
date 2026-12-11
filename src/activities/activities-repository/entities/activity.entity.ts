import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    OneToOne,
    PrimaryGeneratedColumn,
    Unique,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { ActivityType } from "../../activities-queue/activities-queue.constants";
import { Profile } from "../../../profile/entities/profile.entity";
import { CollectionEntry } from "../../../collections/collections-entries/entities/collection-entry.entity";
import { Review } from "../../../reviews/entities/review.entity";
import { UserFollow } from "../../../follow/entity/user-follow.entity";
import { Collection } from "../../../collections/entities/collection.entity";
import { Post } from "../../../posts/entity/post.entity";
import { ObtainedGameAchievementActivity } from "../../../game/game-achievement/entity/obtained-game-achievement-activity.entity";
import { StatisticsTarget } from "../../../statistics/entity/statistics-target.entity";
import { ObtainedAchievement } from "../../../achievements/entities/obtained-achievement.entity";

@Entity()
@Unique(["profile", "collectionEntry", "collection"])
@Unique(["profile", "userFollow"])
@Unique(["profile", "review"])
@Unique(["profile", "post"])
@Unique(["profile", "obtainedGameAchievementActivity"])
@Unique(["profile", "obtainedAchievement"])
@Index(["createdAt", "id"])
@Index("IDX_activity_type_created_id", ["type", "createdAt", "id"])
@Index("IDX_activity_profile_created", ["profileUserId", "createdAt"])
@Index("UQ_activity_statistics_target", ["statisticsTargetId"], {
    unique: true,
})
export class Activity {
    @PrimaryGeneratedColumn("uuid")
    id: string;
    @Column({
        type: String,
        nullable: false,
    })
    type: ActivityType;
    /**
     * The associated profile with this Activity (e.g. user who performed an action)
     */
    @ManyToOne(() => Profile, {
        nullable: false,
        onDelete: "CASCADE",
    })
    profile: Relation<Profile>;
    @Column({ nullable: false })
    profileUserId: string;
    @ManyToOne(() => CollectionEntry, {
        nullable: true,
        onDelete: "CASCADE",
    })
    collectionEntry: Relation<CollectionEntry> | null;
    @Column({
        nullable: true,
    })
    collectionEntryId: string | null;
    @ManyToOne(() => Collection, {
        nullable: true,
        onDelete: "CASCADE",
    })
    collection: Relation<Collection> | null;
    @Column({
        nullable: true,
    })
    collectionId: string | null;
    @ManyToOne(() => Review, {
        nullable: true,
        onDelete: "CASCADE",
    })
    review: Relation<Review> | null;
    @Column({
        nullable: true,
    })
    reviewId: string | null;
    @ManyToOne(() => UserFollow, {
        nullable: true,
        onDelete: "CASCADE",
    })
    userFollow: Relation<UserFollow> | null;
    @Column({
        nullable: true,
    })
    userFollowId: number | null;
    @ManyToOne(() => Post, {
        nullable: true,
        onDelete: "CASCADE",
    })
    post: Relation<Post> | null;
    @Column({
        nullable: true,
    })
    postId: string | null;
    @ManyToOne(() => ObtainedGameAchievementActivity, {
        nullable: true,
        onDelete: "CASCADE",
    })
    obtainedGameAchievementActivity: Relation<ObtainedGameAchievementActivity> | null;
    @Column({
        nullable: true,
    })
    obtainedGameAchievementActivityId: number | null;
    @ManyToOne(() => ObtainedAchievement, {
        nullable: true,
        onDelete: "CASCADE",
    })
    obtainedAchievement: Relation<ObtainedAchievement> | null;
    @Column({
        nullable: true,
    })
    obtainedAchievementId: number | null;
    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;

    @OneToOne(() => StatisticsTarget, { nullable: true, onDelete: "RESTRICT" })
    @JoinColumn({ name: "statisticsTargetId" })
    statisticsTarget: Relation<StatisticsTarget> | null;
    @Column({ type: "bigint", unsigned: true, nullable: true })
    statisticsTargetId: number | null;
}
