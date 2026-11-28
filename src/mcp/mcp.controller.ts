import {
    All,
    Controller,
    HttpCode,
    Inject,
    Post,
    Req,
    Res,
} from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { ThrottlerStorage } from "@nestjs/throttler";
import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { Repository } from "typeorm";
import type {
    Request as ExpressRequest,
    Response as ExpressResponse,
} from "express";
import { AuthService } from "../auth/auth.service";
import { EUserRoles } from "../utils/constants";
import { MCP_TOOL_SCOPES } from "./mcp.constants";
import { verifyMcpAccessToken } from "./mcp-body-parser";
import { McpAuditLog } from "./entities/mcp-audit-log.entity";
import { MCP_TOOL_PROVIDERS, registerTools } from "./mcp-registry";
import type { McpToolContext, McpToolsProvider } from "./mcp-registry";

/**
 * Stateless Streamable HTTP MCP endpoint at /v1/mcp, authenticated with the OAuth access tokens issued by
 * Better Auth's mcp() plugin (never with sessions).
 */
@Controller("mcp")
@ApiExcludeController()
export class McpController {
    constructor(
        private readonly configService: ConfigService,
        private readonly authService: AuthService,
        @Inject(MCP_TOOL_PROVIDERS)
        private readonly toolProviders: McpToolsProvider[],
        @Inject(ThrottlerStorage)
        private readonly throttlerStorage: ThrottlerStorage,
        @InjectRepository(McpAuditLog)
        private readonly auditLog: Repository<McpAuditLog>,
    ) {}

    @Post()
    @HttpCode(200)
    async handle(@Req() req: ExpressRequest, @Res() res: ExpressResponse) {
        // Scopes are checked here, per tool call, so a 403 insufficient_scope lets clients step up.
        const messages: { method?: string; params?: { name?: string } }[] =
            Array.isArray(req.body) ? req.body : [req.body];
        const requiredScopes = messages
            .filter((message) => message?.method === "tools/call")
            .map(
                (message) =>
                    Object.entries(MCP_TOOL_SCOPES).find(
                        ([name]) => name === message.params?.name,
                    )?.[1],
            )
            .filter((scope) => scope !== undefined);

        const { claims, denied } = await verifyMcpAccessToken(
            this.configService,
            req.headers,
            requiredScopes,
        );

        if (!claims) {
            res.status(denied.status);
            denied.headers.forEach((value, key) => res.setHeader(key, value));
            res.send(await denied.text());
            return;
        }

        // Read on every request, so revoking a role takes effect before the token expires.
        const roles = (await this.authService.getUserRoles(
            claims.sub,
        )) as EUserRoles[];
        const server = this.createServer({
            userId: claims.sub,
            roles,
            clientId: claims.azp,
        });
        const transport = new NodeStreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
        });
        res.on("close", () => {
            void transport.close();
            void server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    }

    /** One fresh server per request; role gating happens at registration. */
    createServer(ctx: McpToolContext) {
        const server = new McpServer({ name: "gamenode", version: "1.0.0" });
        registerTools(
            server,
            ctx,
            this.toolProviders.flatMap((provider) => provider.tools()),
            {
                authService: this.authService,
                throttlerStorage: this.throttlerStorage,
                auditLog: this.auditLog,
            },
        );
        return server;
    }

    // Stateless: there is no session to stream to or terminate. Declared after POST, which keeps priority.
    @All()
    notAllowed(@Res() res: ExpressResponse) {
        res.status(405).set("Allow", "POST").end();
    }
}
