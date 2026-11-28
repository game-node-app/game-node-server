import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    PrimaryGeneratedColumn,
} from "typeorm";

export type McpAuditStatus =
    | "pending"
    | "applied"
    | "failed"
    | "preview"
    | "refused";

/**
 * One row per staff write tool call that passed validation, written before the handler runs and
 * updated after it. No foreign key: the record outlives the account it names.
 */
@Entity("mcp_audit_log")
@Index("IDX_mcp_audit_log_user_created", ["userId", "createdAt"])
export class McpAuditLog {
    @PrimaryGeneratedColumn("uuid")
    id: string;
    @Column({ type: "varchar", length: 36 })
    userId: string;
    @Column({ type: "varchar", length: 255, nullable: true })
    clientId: string | null;
    @Column({ type: "varchar", length: 64 })
    tool: string;
    @Column({ type: "varchar", length: 255, nullable: true })
    target: string | null;
    /** Already redacted, size-capped and base64-replaced by the registry. */
    @Column({ type: "json" })
    input: object;
    @Column({ type: "varchar", length: 16 })
    status: McpAuditStatus;
    @Column({ type: "text", nullable: true })
    error: string | null;
    @CreateDateColumn()
    createdAt: Date;
}
