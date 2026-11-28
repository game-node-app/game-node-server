import type {
    NextFunction,
    Request as ExpressRequest,
    Response as ExpressResponse,
} from "express";
import { json } from "express";
import type { ConfigService } from "@nestjs/config";
import { createMcpProtectedRequestHandler } from "@better-auth/mcp";
import { fromNodeHeaders } from "better-auth/node";
import { MCP_PATH } from "./mcp.constants";

export type McpTokenClaims = { sub: string; azp?: string };

const json1mb = json({ limit: "1mb" });
const json14mb = json({ limit: "14mb" });

/** Express matches `/v1/mcp/` too, and both parsers must agree on what the endpoint is. */
const isMcpPath = (path: string) => path.replace(/\/+$/, "") === MCP_PATH;

/**
 * Verifies an MCP access token with the same Better Auth handler the controller uses. `denied` is the
 * RFC 9728 challenge to send when no claims came back. Scopes are checked by the controller, per tool call.
 */
export async function verifyMcpAccessToken(
    configService: ConfigService,
    headers: ExpressRequest["headers"],
    requiredScopes: string[] = [],
): Promise<{ claims?: McpTokenClaims; denied: globalThis.Response }> {
    let claims: McpTokenClaims | undefined;
    const denied = await createMcpProtectedRequestHandler(
        {
            issuer: `${configService.getOrThrow<string>("DOMAIN_API")}/v1/auth`,
            audience: `${configService.getOrThrow<string>("DOMAIN_API")}${MCP_PATH}`,
            requiredScopes,
            jwtVerifyOptions: { requiredClaims: ["azp", "sub", "exp"] },
            // Loopback, not DOMAIN_API: verifying a token shouldn't leave the process's own host.
            jwksUrl: `http://127.0.0.1:${configService.get("SERVER_PORT") ?? 5000}/v1/auth/jwks`,
        },
        (_request, verified) => {
            claims = verified as McpTokenClaims;
            return new Response(null, { status: 204 });
        },
    )(
        new Request(`${configService.getOrThrow("DOMAIN_API")}${MCP_PATH}`, {
            method: "POST",
            headers: fromNodeHeaders(headers),
        }),
    );
    return { claims, denied };
}

/** The global 1 MB parser; `/v1/mcp` gets its own larger one, gated on the token. */
export function jsonExceptMcp(
    req: ExpressRequest,
    res: ExpressResponse,
    next: NextFunction,
) {
    if (isMcpPath(req.path)) return next();
    json1mb(req, res, next);
}

/**
 * Parses the 14 MB MCP body only after the bearer token is verified, so an unauthenticated client can't make
 * the API buffer one. Other methods keep the controller's 405.
 */
export function createMcpBodyParser(configService: ConfigService) {
    return async (
        req: ExpressRequest,
        res: ExpressResponse,
        next: NextFunction,
    ) => {
        if (req.method !== "POST" || !isMcpPath(req.path)) return next();
        const { claims, denied } = await verifyMcpAccessToken(
            configService,
            req.headers,
        );
        if (!claims) {
            res.status(denied.status);
            denied.headers.forEach((value, key) => res.setHeader(key, value));
            res.send(await denied.text());
            return;
        }
        json14mb(req, res, next);
    };
}
