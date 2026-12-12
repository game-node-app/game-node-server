import type { MigrationInterface, QueryRunner } from "typeorm";

/** The MCP staff write audit log; additive, and rollback drops it. */
export class AddMcpAuditLog1796400000000 implements MigrationInterface {
    async up(runner: QueryRunner): Promise<void> {
        await runner.query(
            "CREATE TABLE IF NOT EXISTS `mcp_audit_log` (`id` char(36) NOT NULL, `userId` varchar(36) NOT NULL, `clientId` varchar(255) NULL DEFAULT NULL, `tool` varchar(64) NOT NULL, `target` varchar(255) NULL DEFAULT NULL, `input` json NOT NULL, `status` varchar(16) NOT NULL, `error` text NULL DEFAULT NULL, `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6), PRIMARY KEY (`id`), KEY `IDX_mcp_audit_log_user_created` (`userId`, `createdAt`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
        );
    }

    async down(runner: QueryRunner): Promise<void> {
        await runner.query("DROP TABLE IF EXISTS `mcp_audit_log`");
    }
}
