import { Column, CreateDateColumn, Entity, PrimaryColumn } from "typeorm";

/**
 * A game the user hid from the picker ("Agora não") until `snoozedUntil`.
 * Expired rows are ignored by the queries, so no cleanup job is needed.
 */
@Entity()
export class PickerSnooze {
    @PrimaryColumn({
        nullable: false,
        type: "varchar",
        length: 36,
    })
    userId: string;

    @PrimaryColumn({
        type: "bigint",
    })
    gameId: number;

    @Column({
        nullable: false,
        type: "datetime",
    })
    snoozedUntil: Date;

    @CreateDateColumn()
    createdAt: Date;
}
