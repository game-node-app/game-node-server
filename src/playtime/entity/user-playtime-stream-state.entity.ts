import {
    Column,
    Entity,
    Index,
    PrimaryGeneratedColumn,
    Unique,
    UpdateDateColumn,
} from "typeorm";
import { UserPlaytimeSource } from "../playtime.constants";

/**
 * Logical provider playtime counter. Its game/platform can move when mappings or
 * preferred devices change without creating a new counter.
 */
@Entity("user_playtime_stream_state")
@Unique("UQ_playtime_stream_identity", ["profileUserId", "source", "streamKey"])
@Index("IDX_playtime_stream_user_source", ["profileUserId", "source"])
export class UserPlaytimeStreamState {
    @PrimaryGeneratedColumn()
    id: number;

    @Column()
    profileUserId: string;

    @Column({ type: String })
    source: UserPlaytimeSource;

    @Column({ type: "varchar", length: 255 })
    streamKey: string;

    @Column()
    gameId: number;

    @Column()
    platformId: number;

    @Column({ default: 0 })
    totalPlaytimeSeconds: number;

    @Column({ type: "datetime", nullable: true })
    firstPlayedDate: Date | null;

    @Column({ type: "datetime", nullable: true })
    lastPlayedDate: Date | null;

    @UpdateDateColumn()
    updatedAt: Date;
}
