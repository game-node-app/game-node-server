import { Logger } from "@nestjs/common";
import type { McpServer } from "@modelcontextprotocol/server";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { ThrottlerStorage } from "@nestjs/throttler";
import type { Repository } from "typeorm";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { AuthService } from "../auth/auth.service";
import type { EUserRoles } from "../utils/constants";
import type {
    McpAuditLog,
    McpAuditStatus,
} from "./entities/mcp-audit-log.entity";
import { MCP_TOOL_SCOPES } from "./mcp.constants";
import { assertCanWrite, fail, ok, run } from "./mcp-results";

export interface McpToolContext {
    userId: string;
    roles: EUserRoles[];
    clientId?: string;
}

export interface McpToolsProvider {
    tools(): McpToolDef[];
}

export const MCP_TOOL_PROVIDERS = Symbol("MCP_TOOL_PROVIDERS");

export interface McpToolDef {
    name: keyof typeof MCP_TOOL_SCOPES;
    title: string;
    description: string;
    kind: "read" | "write" | "destructive";
    roles?: EUserRoles[];
    input: z.ZodRawShape;
    rateLimit?: { limit: number; ttlMs: number };
    /** True when this exact call needs `confirm: true`; the registry adds that field to the schema. */
    confirm?: (input: any, ctx: McpToolContext) => boolean | Promise<boolean>;
    preview?: (ctx: McpToolContext, input: any) => Promise<unknown>;
    target?: (input: any, ctx: McpToolContext) => string | undefined;
    // The zod schema is the runtime boundary; per-tool input types live in the handler.
    handler: (ctx: McpToolContext, input: any) => Promise<CallToolResult>;
}

export interface McpRegistryDeps {
    authService: Pick<AuthService, "getLockoutStates">;
    throttlerStorage: Pick<ThrottlerStorage, "increment">;
    auditLog: Pick<Repository<McpAuditLog>, "insert" | "update">;
}

const WRITE_NOTE =
    " This changes or publishes data on the user's GameNode account; confirm with the user first.";

const AUDIT_INPUT_MAX_BYTES = 8 * 1024;
const SECRET_KEY = /token|secret|password/i;
const logger = new Logger("McpRegistry");

/** Binary payloads are kept as size and hash; the bytes never reach the audit table. */
function dataFingerprint(base64: string) {
    const bytes = Buffer.from(base64, "base64");
    return {
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
    };
}

function redact(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(redact);
    if (value === null || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (SECRET_KEY.test(key)) continue;
        out[key] =
            key === "data_base64" && typeof entry === "string"
                ? dataFingerprint(entry)
                : redact(entry);
    }
    return out;
}

const truncated = (prefix: string) => ({ truncated: true, input: prefix });

/** Secrets removed and under 8 KB. Cutting the serialized form would store invalid JSON, so it wraps the prefix. */
export function auditInput(input: unknown): Record<string, unknown> {
    const redacted = redact(input) as Record<string, unknown>;
    const json = JSON.stringify(redacted);
    if (Buffer.byteLength(json) <= AUDIT_INPUT_MAX_BYTES) return redacted;

    const overhead = Buffer.byteLength(JSON.stringify(truncated("")));
    let prefix = json.slice(0, AUDIT_INPUT_MAX_BYTES - overhead);
    // Escaping (quotes, control characters) can grow the wrapper, so trim until the whole thing fits.
    for (;;) {
        const overflow =
            Buffer.byteLength(JSON.stringify(truncated(prefix))) -
            AUDIT_INPUT_MAX_BYTES;
        if (overflow <= 0 || prefix.length === 0) break;
        prefix = prefix.slice(0, prefix.length - Math.ceil(overflow / 6));
    }
    return truncated(prefix);
}

function resultText(result: CallToolResult) {
    const first = result.content[0];
    return first?.type === "text" ? first.text : undefined;
}

/**
 * Registers the tools the user's roles allow. Cross-cutting rules (annotations, write lockout,
 * rate limits, confirmation and the staff write audit) live here, not in each tool.
 */
export function registerTools(
    server: McpServer,
    ctx: McpToolContext,
    defs: McpToolDef[],
    deps?: McpRegistryDeps,
) {
    const allowed = defs.filter(
        (def) =>
            !def.roles || def.roles.some((role) => ctx.roles.includes(role)),
    );

    for (const def of allowed) {
        if (!deps && (def.kind !== "read" || def.rateLimit)) {
            throw new Error(`MCP tool ${def.name} needs registry deps.`);
        }

        const staffWrite = !!def.roles && def.kind !== "read";

        server.registerTool(
            def.name,
            {
                title: def.title,
                description:
                    def.kind === "read"
                        ? def.description
                        : def.description + WRITE_NOTE,
                inputSchema: def.confirm
                    ? z.object({
                          ...def.input,
                          confirm: z.boolean().default(false),
                      })
                    : z.object(def.input),
                annotations:
                    def.kind === "read"
                        ? { readOnlyHint: true }
                        : {
                              readOnlyHint: false,
                              destructiveHint: def.kind === "destructive",
                          },
            },
            async (input: any) => {
                let auditId: string | undefined;
                if (staffWrite) {
                    auditId = randomUUID();
                    try {
                        await deps!.auditLog.insert({
                            id: auditId,
                            userId: ctx.userId,
                            clientId: ctx.clientId ?? null,
                            tool: def.name,
                            target: def.target?.(input, ctx) ?? null,
                            input: auditInput(input),
                            status: "pending",
                        });
                    } catch (error) {
                        // Fail closed: without the row the staff write must not happen.
                        logger.error(error);
                        return fail(
                            `Could not record the audit entry for ${def.name}, so nothing was changed.`,
                        );
                    }
                }

                const record = async (
                    status: McpAuditStatus,
                    error?: string,
                ) => {
                    if (!auditId) return;
                    try {
                        await deps!.auditLog.update(
                            { id: auditId },
                            { status, error: error ?? null },
                        );
                    } catch (updateError) {
                        // The action already happened; a failed update only loses its outcome.
                        logger.error(updateError);
                    }
                };

                if (def.kind !== "read") {
                    const blocked = await assertCanWrite(
                        deps!.authService,
                        ctx.userId,
                    );
                    if (blocked) {
                        await record("refused", resultText(blocked));
                        return blocked;
                    }
                }
                if (def.rateLimit) {
                    const { limit, ttlMs } = def.rateLimit;
                    const { isBlocked } =
                        await deps!.throttlerStorage.increment(
                            `mcp:${def.name}:${ctx.userId}`,
                            ttlMs,
                            limit,
                            ttlMs,
                            "mcp",
                        );
                    if (isBlocked) {
                        const limited = fail(
                            `Rate limit exceeded for ${def.name}: at most ${limit} calls every ${Math.round(ttlMs / 1000)} seconds.`,
                        );
                        await record("refused", resultText(limited));
                        return limited;
                    }
                }
                if (def.confirm && input.confirm !== true) {
                    let needsConfirm = false;
                    let previewed: CallToolResult;
                    try {
                        previewed = await run(async () => {
                            needsConfirm = await def.confirm!(input, ctx);
                            if (!needsConfirm) return ok({});
                            return ok({
                                applied: false,
                                preview: def.preview
                                    ? await def.preview(ctx, input)
                                    : undefined,
                            });
                        });
                    } catch (error) {
                        await record(
                            "failed",
                            error instanceof Error
                                ? error.message
                                : String(error),
                        );
                        throw error;
                    }
                    if (previewed.isError) {
                        await record("failed", resultText(previewed));
                        return previewed;
                    }
                    if (needsConfirm) {
                        await record("preview");
                        return previewed;
                    }
                }

                let result: CallToolResult;
                try {
                    result = await run(() => def.handler(ctx, input));
                } catch (error) {
                    await record(
                        "failed",
                        error instanceof Error ? error.message : String(error),
                    );
                    throw error;
                }
                await record(
                    result.isError ? "failed" : "applied",
                    result.isError ? resultText(result) : undefined,
                );
                return result;
            },
        );
    }
}
