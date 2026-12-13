import { CollectionEntryStatus } from "../collections/collections-entries/collections-entries.constants";

export enum OnboardingStatus {
    NOT_STARTED = "not_started",
    IN_PROGRESS = "in_progress",
    SKIPPED = "skipped",
    COMPLETED = "completed",
}

export enum OnboardingStep {
    WELCOME = "welcome",
    IDENTITY = "identity",
    STORES = "stores",
    GAMES = "games",
    PREFERENCES = "preferences",
    DONE = "done",
}

export enum OnboardingFocusMode {
    TRACK = "track",
    BACKLOG = "backlog",
    COMMUNITY = "community",
}

/**
 * The inaugural milestone, seeded with the `manual` metric by the AddUserOnboarding migration.
 */
export const FIRST_SHELF_ACHIEVEMENT_ID = "first-shelf";
export const FIRST_SHELF_REQUIRED_GAMES = 5;

/**
 * The IGDB id of the PC platform, used when a game has none of the user's preferred platforms.
 */
export const PC_PLATFORM_ID = 6;

/**
 * Statuses the onboarding picks may set; the rest of CollectionEntryStatus stays untouched.
 */
export const ONBOARDING_PICK_STATUSES = [
    CollectionEntryStatus.PLAYING,
    CollectionEntryStatus.FINISHED,
    CollectionEntryStatus.PLANNED,
] as const;

/**
 * Only the two statuses the flow itself writes; `completed` comes from POST /complete.
 */
export const ONBOARDING_WRITABLE_STATUSES = [
    OnboardingStatus.IN_PROGRESS,
    OnboardingStatus.SKIPPED,
] as const;
