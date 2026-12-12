/** Shared so specs that mock profile-video-media can still construct the real error type. */
export type ProfileVideoErrorCode =
    | "rejected_source"
    | "conversion_failed"
    | "output_too_large";

export class ProfileVideoError extends Error {
    constructor(
        readonly code: ProfileVideoErrorCode,
        message: string = code,
    ) {
        super(message);
        this.name = "ProfileVideoError";
    }
}
