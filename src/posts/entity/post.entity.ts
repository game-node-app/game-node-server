import {
    Column,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    OneToOne,
    PrimaryGeneratedColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { BaseEntity } from "../../utils/db/base.entity";
import { Game } from "../../game/game-repository/entities/game.entity";
import { Profile } from "../../profile/entities/profile.entity";
import { StatisticsTarget } from "../../statistics/entity/statistics-target.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { CaptureResponseDto } from "../../captures/dto/capture.dto";

@Entity()
// SELECT id FROM post WHERE deletedAt IS NULL ORDER BY createdAt DESC, id DESC LIMIT 20;
@Index("IDX_post_deleted_created_id", [
    "deletedAt",
    "createdAt",
    "id",
])
// Same per author: profile posts and following feeds. Also supports the profile foreign key.
@Index("IDX_post_profile_deleted_created_id", [
    "profileUserId",
    "deletedAt",
    "createdAt",
    "id",
])
// SELECT * FROM post WHERE gameId = 1942 ORDER BY createdAt DESC LIMIT 20;
@Index(["gameId", "createdAt"])
@Index("UQ_post_statistics_target", ["statisticsTargetId"], { unique: true })
export class Post extends BaseEntity {
    @PrimaryGeneratedColumn("uuid")
    id: string;
    /**
     * The post HTML content
     */
    @Column({
        nullable: false,
        type: "longtext",
    })
    content: string;

    @ManyToOne(() => Profile, {
        nullable: false,
        onDelete: "CASCADE",
    })
    profile: Relation<Profile>;
    @Column()
    profileUserId: string;

    @ManyToOne(() => Game, {
        nullable: false,
    })
    game: Relation<Game>;
    @Column()
    gameId: number;

    @OneToOne(() => StatisticsTarget, { nullable: true, onDelete: "RESTRICT" })
    @JoinColumn({ name: "statisticsTargetId" })
    statisticsTarget: Relation<StatisticsTarget> | null;
    @Column({ type: "bigint", unsigned: true, nullable: true })
    statisticsTargetId: number | null;

    /** Author's total playtime for the game, in minutes, when the post was created. */
    @Column({ type: "int", nullable: true })
    playtimeMinutesAtPost: number | null;

    /** Public captures attached to the post, in position order. */
    @ApiPropertyOptional({
        type: () => [CaptureResponseDto],
        description: "Public captures attached to the post, in position order",
    })
    captures?: CaptureResponseDto[];
}
