import { Column, Entity, JoinColumn, OneToOne, PrimaryColumn } from "typeorm";
import type { Relation } from "typeorm";
import { Profile } from "../../profile/entities/profile.entity";

/** One row per profile that changed a preference; a missing row means the defaults. */
@Entity("content_translation_preference")
export class ContentTranslationPreference {
    @PrimaryColumn({ type: "varchar", length: 36 })
    userId: string;

    @OneToOne(() => Profile, { nullable: false, onDelete: "CASCADE" })
    @JoinColumn({
        name: "userId",
        referencedColumnName: "userId",
        foreignKeyConstraintName: "FK_content_translation_preference_profile",
    })
    profile: Relation<Profile>;

    @Column({ type: "boolean", default: true })
    autoTranslate: boolean;

    @Column({ type: "json" })
    keepOriginal: string[];
}
