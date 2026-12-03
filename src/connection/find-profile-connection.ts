import { Repository } from "typeorm";
import { EConnectionType } from "./connections.constants";
import { UserConnection } from "./entity/user-connection.entity";

/**
 * The profile's connection of `type`, only while it still links `sourceUserId`.
 * Several profiles may link the same provider account, so credential lookups go by
 * profile: each profile then uses, refreshes and marks only its own row.
 */
export async function findProfileConnection(
    repository: Repository<UserConnection>,
    type: EConnectionType,
    profileUserId: string,
    sourceUserId: string,
): Promise<UserConnection | null> {
    const connection = await repository.findOne({
        where: { type, profileUserId },
    });
    return connection?.sourceUserId === sourceUserId ? connection : null;
}
