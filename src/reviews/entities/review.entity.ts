import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    OneToOne,
    Index,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { Profile } from "../../profile/entities/profile.entity";
import { Game } from "../../game/game-repository/entities/game.entity";
import { CollectionEntry } from "../../collections/collections-entries/entities/collection-entry.entity";
import { StatisticsTarget } from "../../statistics/entity/statistics-target.entity";
import {
    CaptureResponseDto,
    ReviewCaptureStatusDto,
} from "../../captures/dto/capture.dto";

@Entity()
@Index("UQ_review_statistics_target", ["statisticsTargetId"], { unique: true })
export class Review {
    @PrimaryGeneratedColumn("uuid")
    id: string;
    @Column({ nullable: true, type: "longtext" })
    content: string | null;
    @Column({ nullable: false, type: "float" })
    rating: number;
    @ManyToOne(() => Game, {
        nullable: false,
        onDelete: "CASCADE",
    })
    game: Relation<Game>;
    @Column({ nullable: false })
    gameId: number;
    @ManyToOne(() => Profile, {
        nullable: false,
        onDelete: "CASCADE",
    })
    profile: Relation<Profile>;
    @Column({
        nullable: false,
        type: "varchar",
        length: 36,
    })
    profileUserId: string;

    @OneToOne(() => CollectionEntry, {
        nullable: false,
        onDelete: "CASCADE",
    })
    @JoinColumn()
    collectionEntry: Relation<CollectionEntry>;
    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;

    @OneToOne(() => StatisticsTarget, { nullable: true, onDelete: "RESTRICT" })
    @JoinColumn({ name: "statisticsTargetId" })
    statisticsTarget: Relation<StatisticsTarget> | null;
    @Column({ type: "bigint", unsigned: true, nullable: true })
    statisticsTargetId: number | null;

    /** Attached for readers: captures referenced in the review content, in order. */
    @ApiPropertyOptional({
        type: () => [CaptureResponseDto],
        description:
            "Ready captures referenced in the review content, in content order",
    })
    captures?: CaptureResponseDto[];

    /** Linked captures still processing or failed, rendered as placeholders. */
    @ApiPropertyOptional({
        type: () => [ReviewCaptureStatusDto],
        description:
            "Captures referenced in the review content whose processing is not ready yet",
    })
    captureStatuses?: ReviewCaptureStatusDto[];
}
