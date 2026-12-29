import { Column, Entity, Index } from "typeorm";
import { UserPlaytimeBase } from "./user-playtime-base.entity";

@Entity()
@Index("IDX_playtime_observation_window", [
    "profileUserId",
    "source",
    "platformId",
    "createdAt",
    "gameId",
    "totalPlaytimeSeconds",
])
@Index("IDX_playtime_observation_previous", [
    "profileUserId",
    "gameId",
    "source",
    "platformId",
    "createdAt",
    "id",
])
@Index("IDX_playtime_history_profile_period", ["profileUserId", "createdAt"])
export class UserPlaytimeHistory extends UserPlaytimeBase {
    // No FK: a removed game must not block; the value is only compared.
    @Column({ type: "bigint", nullable: true, default: null })
    observedGameId: number | null;
}
