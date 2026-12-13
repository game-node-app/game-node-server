import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    OneToOne,
    PrimaryColumn,
    UpdateDateColumn,
} from "typeorm";
import type { Relation } from "typeorm";
import { ApiProperty } from "@nestjs/swagger";
import { ProfileAvatar } from "./profile-avatar.entity";
import { ProfileBanner } from "./profile-banner.entity";
import { CustomCoverMode } from "../../game/game-cover/game-cover.constants";
import { LibraryVisibility } from "../../libraries/library-visibility.constants";

/**
 * Profiles represent a user in the community scope. Unlike 'Library', they should be used by tables representing
 * interactions with the GameNode community (e.g. a user like). <br>
 * Library's, Profile's and Better Auth's user ids are interchangeable.
 */
@Entity()
@Index("IDX_profile_library_visibility", ["libraryVisibility"])
@Index("IDX_profile_slug", ["slug"], { unique: true })
export class Profile {
    /**
     * Shareable string ID
     *
     * Same as the Better Auth user id.
     */
    @PrimaryColumn({
        nullable: false,
        length: 36,
        type: "varchar",
    })
    userId: string;
    @Column({ nullable: false, unique: true, length: 20 })
    username: string;
    /**
     * Public profile address (`gamenode.app/:slug`). Null when the username has no latin characters,
     * and unique so two usernames cannot share an address. Wider than the username because NFKD
     * expansion and the `-2` backfill suffix add characters.
     */
    @Column({ nullable: true, type: "varchar", length: 255 })
    slug: string | null;
    @Column({
        nullable: true,
        type: "varchar",
        length: 240,
    })
    bio: string;
    @OneToOne(() => ProfileAvatar, {
        nullable: true,
    })
    @JoinColumn()
    avatar: Relation<ProfileAvatar> | null;
    @OneToOne(() => ProfileBanner, {
        nullable: true,
    })
    @JoinColumn()
    banner: Relation<ProfileBanner> | null;

    @Column({
        type: "timestamp",
        nullable: true,
    })
    usernameLastUpdatedAt: Date | null;

    @ApiProperty({ enum: CustomCoverMode })
    @Column({
        type: "varchar",
        length: 16,
        default: CustomCoverMode.Any,
    })
    customCoverMode: CustomCoverMode;

    @ApiProperty({ enum: LibraryVisibility })
    @Column({
        type: "varchar",
        length: 16,
        default: LibraryVisibility.Public,
    })
    libraryVisibility: LibraryVisibility;

    /** Equipped Guild cosmetic keys; permanent unlocks, independent of supporter status. */
    @Column({ type: "varchar", length: 64, nullable: true, default: null })
    guildTitleKey: string | null;

    @Column({ type: "varchar", length: 64, nullable: true, default: null })
    guildFrameKey: string | null;

    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;
}
