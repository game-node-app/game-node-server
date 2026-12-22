import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";
import { Game } from "../../game/game-repository/entities/game.entity";
import {
    CaptureCropAspect,
    CaptureMoment,
    CaptureProcessingStatus,
    CaptureSource,
    CaptureVisibility,
} from "../captures.constants";
import type { ValueTransformer, Relation } from "typeorm";
import type { CaptureProcessingError } from "../captures.constants";

/** Crop applied to a capture when it is rendered, in source-image coordinates. */
export interface CaptureCropData {
    x: number;
    y: number;
    width: number;
    height: number;
    zoom: number;
    aspect: CaptureCropAspect;
}

/** `bigint` comes back as a string from MySQL; capture files fit in a JS number. */
const sizeBytesTransformer: ValueTransformer = {
    to: (value: number) => value,
    from: (value: string | number) => Number(value),
};

@Entity("capture")
// SELECT * FROM capture WHERE profileUserId = ? ORDER BY createdAt DESC
@Index("IDX_capture_profile_created", ["profileUserId", "createdAt"])
// SELECT * FROM capture WHERE profileUserId = ? AND visibility = ? ORDER BY createdAt DESC
@Index("IDX_capture_profile_vis_created", [
    "profileUserId",
    "visibility",
    "createdAt",
])
// SELECT * FROM capture WHERE profileUserId = ? ORDER BY likesCount DESC, createdAt DESC
@Index("IDX_capture_profile_likes", [
    "profileUserId",
    "likesCount",
    "createdAt",
])
// SELECT * FROM capture WHERE profileUserId = ? AND visibility = ? ORDER BY likesCount DESC, createdAt DESC
@Index("IDX_capture_profile_vis_likes", [
    "profileUserId",
    "visibility",
    "likesCount",
    "createdAt",
])
// SELECT * FROM capture WHERE profileUserId = ? AND gameId = ? ORDER BY createdAt DESC
@Index("IDX_capture_profile_game_created", [
    "profileUserId",
    "gameId",
    "createdAt",
])
// SELECT * FROM capture WHERE profileUserId = ? AND visibility = ? AND gameId = ? ORDER BY createdAt DESC
@Index("IDX_capture_profile_vis_game_created", [
    "profileUserId",
    "visibility",
    "gameId",
    "createdAt",
])
// SELECT SUM(sizeBytes), COUNT(*) FROM capture WHERE profileUserId = ? (index-only)
@Index("IDX_capture_profile_size", ["profileUserId", "sizeBytes"])
// SELECT * FROM capture WHERE gameId = ? ORDER BY createdAt DESC
@Index("IDX_capture_game_created", ["gameId", "createdAt"])
// Game page gallery: SELECT * FROM capture WHERE gameId = ? AND visibility = 'public' ORDER BY createdAt DESC
@Index("IDX_capture_game_vis_created", ["gameId", "visibility", "createdAt"])
// Game page "most liked": SELECT * FROM capture WHERE gameId = ? AND visibility = 'public' ORDER BY likesCount DESC, createdAt DESC
@Index("IDX_capture_game_vis_likes", [
    "gameId",
    "visibility",
    "likesCount",
    "createdAt",
])
// Processing sweeper: SELECT * FROM capture WHERE processingStatus = ? AND createdAt < ? ORDER BY createdAt ASC
@Index("IDX_capture_created_id_profile_vis", [
    "createdAt",
    "id",
    "profileUserId",
    "visibility",
])
// Combined feed: WHERE inLivePost = 0 AND visibility = 'public' AND processingStatus = 'ready' ORDER BY createdAt DESC, id DESC
@Index("IDX_capture_inlive_vis_created", [
    "inLivePost",
    "visibility",
    "processingStatus",
    "createdAt",
    "id",
])
// Captures feed: WHERE visibility = 'public' AND processingStatus = 'ready' ORDER BY createdAt DESC, id DESC
@Index("IDX_capture_vis_status_created", [
    "visibility",
    "processingStatus",
    "createdAt",
    "id",
])
// Following feeds: newest rows of one author, inLivePost and visibility (see following-feed-query.util.ts).
@Index("IDX_capture_profile_inlive_created", [
    "profileUserId",
    "inLivePost",
    "visibility",
    "processingStatus",
    "createdAt",
    "id",
])
// Dedupes provider imports; MySQL allows many NULL externalId rows (normal uploads).
@Index(
    "IDX_capture_profile_source_external",
    ["profileUserId", "source", "externalId"],
    { unique: true },
)
// Owner's processing/failed lists and the sweeper scan.
@Index("IDX_capture_profile_status_created", [
    "profileUserId",
    "processingStatus",
    "createdAt",
])
export class Capture {
    @PrimaryGeneratedColumn("uuid")
    id: string;

    @ManyToOne(() => Profile, { nullable: false, onDelete: "CASCADE" })
    @JoinColumn({
        name: "profileUserId",
        foreignKeyConstraintName: "FK_capture_profile",
    })
    profile: Relation<Profile>;

    /** Owner; same id as `profile.userId` and Better Auth's user id. */
    @Column({ type: "varchar", length: 36 })
    profileUserId: string;

    @ManyToOne(() => Game, { nullable: true, onDelete: "SET NULL" })
    @JoinColumn({
        name: "gameId",
        foreignKeyConstraintName: "FK_capture_game",
    })
    game: Relation<Game> | null;

    /** IGDB id (`game.id` is `bigint`); null when the capture is not linked to a game. */
    @Column({ type: "bigint", nullable: true })
    gameId: number | null;

    /** External platform id (e.g. PSN/Steam), when the source provides one. */
    @Column({ type: "int", nullable: true })
    platformId: number | null;

    /** Human-readable platform, e.g. "PC · Steam" or "PlayStation 5". */
    @Column({ type: "varchar", length: 64, nullable: true })
    platformLabel: string | null;

    /** Object key in the uploads bucket; null until the worker finishes processing. */
    @Column({ type: "varchar", length: 255, nullable: true })
    storageKey: string | null;

    /** Original upload staged for the worker; null once processed, failed or deleted. */
    @Column({ type: "varchar", length: 255, nullable: true })
    stagingStorageKey: string | null;

    @Column({
        type: "varchar",
        length: 16,
        default: CaptureProcessingStatus.READY,
    })
    processingStatus: CaptureProcessingStatus;

    /** Why processing failed; null while processing or when ready. */
    @Column({ type: "varchar", length: 64, nullable: true })
    processingError: CaptureProcessingError | null;

    /** Deferred showcase pin requested on upload; cleared once the worker pins the capture. */
    @Column({ type: "boolean", default: false })
    pinToShowcase: boolean;

    /** Object key of the link-preview JPEG; null until `capture-previews` backfills old rows. */
    @Column({ type: "varchar", length: 255, nullable: true })
    previewStorageKey: string | null;

    @Column({ type: "varchar", length: 255, nullable: true })
    originalFilename: string | null;

    /** Source format, normalized: `PNG`, `JPG`, `WebP` or `AVIF`. */
    @Column({ type: "varchar", length: 16 })
    originalFormat: string;

    /** MIME type of the stored rendition (always `image/webp` today). */
    @Column({ type: "varchar", length: 64 })
    mimeType: string;

    /** Stored file size in bytes. */
    @Column({
        type: "bigint",
        unsigned: true,
        transformer: sizeBytesTransformer,
    })
    sizeBytes: number;

    @Column({ type: "int" })
    width: number;

    @Column({ type: "int" })
    height: number;

    /** When the shot was taken, from EXIF or the source filename, when known. */
    @Column({ type: "datetime", nullable: true })
    capturedAt: Date | null;

    @Column({ type: "int", nullable: true })
    playtimeMinutesAtCapture: number | null;

    /** Where `playtimeMinutesAtCapture` came from (e.g. `steam`, `manual`). */
    @Column({ type: "varchar", length: 64, nullable: true })
    playtimeSource: string | null;

    @Column({ type: "varchar", length: 255, nullable: true })
    achievementName: string | null;

    @Column({ type: "int", nullable: true })
    achievementUnlockedOffsetMinutes: number | null;

    @Column({ type: "varchar", length: 280, nullable: true })
    caption: string | null;

    @Column({ type: "json" })
    moments: CaptureMoment[];

    @Column({ type: "json", nullable: true })
    crop: CaptureCropData | null;

    /** Six dominant `#RRGGBB` colors extracted on upload. */
    @Column({ type: "json" })
    palette: string[];

    @Column({ type: "boolean", default: false })
    isSpoiler: boolean;

    /**
     * True while at least one live (not soft-deleted) post links this capture; the
     * combined feed hides those captures. Denormalized from `post_capture` + `post.deletedAt`.
     * Invariant: only PostsService.create and PostsService.delete write it, in the same
     * transaction as the link or the soft delete and while holding the capture row lock.
     * A new path that deletes or restores a post must go through them, and a capture edit
     * must write only its own columns, because save() would write back a stale flag.
     */
    @Column({ type: "boolean", default: false })
    inLivePost: boolean;

    /** Story progress (minutes) that the capture spoils, when the owner sets one. */
    @Column({ type: "int", nullable: true })
    spoilerThresholdMinutes: number | null;

    /** Community spoiler votes; the UI blurs past `CAPTURE_COMMUNITY_SPOILER_FLAG_THRESHOLD`. */
    @Column({ type: "int", default: 0 })
    communitySpoilerFlags: number;

    @Column({
        type: "varchar",
        length: 16,
        default: CaptureVisibility.PUBLIC,
    })
    visibility: CaptureVisibility;

    /**
     * Visibility the capture has without its posts; null when no post changed it.
     * Set by an upload made for a post and by the post that publishes the capture;
     * deleting its last live post restores it, and an owner's own choice clears it.
     */
    @Column({ type: "varchar", length: 16, nullable: true })
    visibilityOutsidePost: CaptureVisibility | null;

    @Column({ type: "varchar", length: 32, default: CaptureSource.UPLOAD })
    source: CaptureSource;

    /** Provider id (e.g. a Steam `publishedfileid`) used to dedupe imports. */
    @Column({ type: "varchar", length: 64, nullable: true })
    externalId: string | null;

    /** Short explanation of how the game/playtime was detected, shown by the importer. */
    @Column({ type: "varchar", length: 160, nullable: true })
    detectionNote: string | null;

    @Column({ type: "int", default: 0 })
    likesCount: number;

    @Column({ type: "int", default: 0 })
    commentsCount: number;

    @Column({ type: "int", default: 0 })
    savesCount: number;

    @CreateDateColumn({ type: "datetime", precision: 6 })
    createdAt: Date;

    @UpdateDateColumn({ type: "datetime", precision: 6 })
    updatedAt: Date;
}
