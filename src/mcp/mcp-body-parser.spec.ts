import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ConfigService } from "@nestjs/config";
import express from "express";
import type { NextFunction } from "express";
import request from "supertest";
import { MCP_PATH } from "./mcp.constants";
import { createMcpBodyParser, jsonExceptMcp } from "./mcp-body-parser";

jest.setTimeout(30000);

const MB = 1024 * 1024;
const KID = "test";
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
});
const key = publicKey.export({ format: "jwk" });
key.kid = KID;

const base64url = (value: string | Buffer) =>
    Buffer.from(value).toString("base64url");

function signToken(claims: Record<string, unknown>, signingKey = privateKey) {
    const header = base64url(
        JSON.stringify({ alg: "RS256", typ: "JWT", kid: KID }),
    );
    const payload = base64url(JSON.stringify(claims));
    const signature = sign(
        "sha256",
        Buffer.from(`${header}.${payload}`),
        signingKey,
    ).toString("base64url");
    return `${header}.${payload}.${signature}`;
}

/** Mirrors `upload_blog_image` taking its bytes as base64 in a JSON-RPC call. */
const mcpUpload = (bytes: number) => ({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
        name: "upload_blog_image",
        arguments: { data_base64: "A".repeat(bytes) },
    },
});

describe("MCP body parser", () => {
    let server: Server;
    let config: ConfigService;
    let api: string;

    const validToken = () =>
        signToken({
            sub: "user-1",
            azp: "client-1",
            iss: `${api}/v1/auth`,
            aud: `${api}/v1/mcp`,
            exp: Math.floor(Date.now() / 1000) + 60,
        });

    beforeAll(async () => {
        const app = express();
        app.get("/v1/auth/jwks", (_req, res) => {
            res.json({ keys: [key] });
        });

        // The same middleware pair main.ts mounts on the real app.
        config = new ConfigService();
        app.use(jsonExceptMcp);
        app.use(createMcpBodyParser(config));
        app.post(MCP_PATH, (req, res) => {
            res.json({
                bytes: req.body?.params?.arguments?.data_base64?.length ?? null,
            });
        });
        app.post("/v1/reviews", (_req, res) => {
            res.status(201).json({});
        });
        app.all(MCP_PATH, (_req, res) => {
            res.status(405).set("Allow", "POST").end();
        });
        app.use(
            (
                error: { status?: number },
                _req: express.Request,
                res: express.Response,
                // Express only treats a 4-argument middleware as an error handler.
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                _next: NextFunction,
            ) => {
                res.status(error.status ?? 500).end();
            },
        );

        server = app.listen(0, "127.0.0.1");
        await once(server, "listening");
        const { port } = server.address() as AddressInfo;
        api = `http://127.0.0.1:${port}`;
        config.set("DOMAIN_API", api);
        config.set("SERVER_PORT", port);
    });

    afterAll(
        () => new Promise<void>((resolve) => server.close(() => resolve())),
    );

    it("rejects a 10 MB body without a valid token before parsing it", async () => {
        const body = mcpUpload(10 * MB);
        // A parsed body would fail the 1 MB limit with 413, so 401 proves the gate ran first.
        const missing = await request(server).post(MCP_PATH).send(body);
        expect(missing.status).toBe(401);
        expect(missing.headers["www-authenticate"]).toContain("Bearer");

        const invalid = await request(server)
            .post(MCP_PATH)
            .set("Authorization", "Bearer not-a-token")
            .send(body);
        expect(invalid.status).toBe(401);
        expect(invalid.headers["www-authenticate"]).toContain("Bearer");
    });

    it("parses an 8 MB base64 body for a valid token", async () => {
        const { body } = await request(server)
            .post(MCP_PATH)
            .set("Authorization", `Bearer ${validToken()}`)
            .send(mcpUpload(8 * MB))
            .expect(200);
        expect(body).toEqual({ bytes: 8 * MB });
    });

    it("keeps the 1 MB limit on other routes", async () => {
        await request(server)
            .post("/v1/reviews")
            .send({ content: "A".repeat(2 * MB) })
            .expect(413);
    });

    it("passes non-POST requests to the 405 handler", async () => {
        await request(server).get(MCP_PATH).expect(405).expect("Allow", "POST");
    });
});
