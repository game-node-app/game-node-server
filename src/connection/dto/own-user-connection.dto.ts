import { ApiPropertyOptional } from "@nestjs/swagger";
import { UserConnectionDto } from "./user-connection.dto";
import {
    PLAYER_SYNC_OUTCOMES,
    type PlayerSyncOutcome,
} from "../../sync/player-data/entity/player-connection-sync.entity";

export class OwnUserConnectionDto extends UserConnectionDto {
    @ApiPropertyOptional({ type: Number })
    unprocessedCount?: number;

    @ApiPropertyOptional({ type: String, format: "date-time", nullable: true })
    lastSyncedAt?: string | null;

    @ApiPropertyOptional({ enum: PLAYER_SYNC_OUTCOMES })
    lastSyncOutcome?: PlayerSyncOutcome;
}
