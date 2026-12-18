import {
    Column,
    Entity,
    Index,
    PrimaryGeneratedColumn,
    Unique,
    UpdateDateColumn,
} from "typeorm";

/**
 * Physical counter exposed by a provider for a logical stream (one platform/title
 * record). Each alias keeps its own last observed raw total so alternating
 * platforms only contribute their new increments.
 */
@Entity("user_playtime_stream_alias")
@Unique("UQ_playtime_stream_alias_identity", ["streamId", "aliasKey"])
@Index("IDX_playtime_stream_alias_stream_platform", ["streamId", "platformId"])
export class UserPlaytimeStreamAlias {
    @PrimaryGeneratedColumn()
    id: number;

    @Column()
    streamId: number;

    @Column()
    platformId: number;

    @Column({ type: "varchar", length: 255 })
    aliasKey: string;

    @Column({ default: 0 })
    totalPlaytimeSeconds: number;

    /** Raw total up to which this alias's increments have already been accounted. */
    @Column({ default: 0 })
    checkpointPlaytimeSeconds: number;

    @Column({ type: "datetime", nullable: true })
    firstPlayedDate: Date | null;

    @Column({ type: "datetime", nullable: true })
    lastPlayedDate: Date | null;

    @UpdateDateColumn()
    updatedAt: Date;
}
