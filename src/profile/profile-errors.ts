import { QueryFailedError } from "typeorm";

/** MySQL rejected the write because a unique key is taken: the profile's username or address. */
export function isDuplicateProfileKeyError(error: unknown): boolean {
    return (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string } | undefined)?.code ===
            "ER_DUP_ENTRY"
    );
}
