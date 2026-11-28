import {
    ForbiddenException,
    HttpException,
    Logger,
    NotFoundException,
} from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import { EntityNotFoundError } from "typeorm";
import { z } from "zod";
import { EUserRoles } from "../utils/constants";
import { registerTools } from "./mcp-registry";
import type {
    McpRegistryDeps,
    McpToolContext,
    McpToolDef,
} from "./mcp-registry";
import { fail, ok } from "./mcp-results";

const WRITE_NOTE =
    " This changes or publishes data on the user's GameNode account; confirm with the user first.";

type Registered = {
    config: {
        title: string;
        description: string;
        inputSchema: unknown;
        annotations: object;
    };
    handler: (input: any) => Promise<CallToolResult>;
};

const tool = (
    overrides: Partial<McpToolDef> & Pick<McpToolDef, "name">,
): McpToolDef => ({
    title: overrides.name,
    description: "Does a thing.",
    kind: "read",
    input: {},
    handler: jest.fn(async () => ok({})),
    ...overrides,
});

const deps = () =>
    ({
        authService: { getLockoutStates: jest.fn(async () => new Map()) },
        throttlerStorage: {
            increment: jest.fn(async () => ({
                totalHits: 1,
                timeToExpire: 60,
                isBlocked: false,
                timeToBlockExpire: 0,
            })),
        },
        auditLog: {
            insert: jest.fn(
                async (entry: {
                    id: string;
                    input: Record<string, unknown>;
                }) => ({
                    identifiers: [entry],
                    generatedMaps: [],
                    raw: [],
                }),
            ),
            update: jest.fn(async () => ({
                affected: 1,
                generatedMaps: [],
                raw: [],
            })),
        },
    }) satisfies McpRegistryDeps;

function register(
    defs: McpToolDef[],
    ctx: McpToolContext,
    registryDeps?: McpRegistryDeps,
) {
    const registered = new Map<string, Registered>();
    const server = {
        registerTool: (
            name: string,
            config: Registered["config"],
            handler: Registered["handler"],
        ) => {
            registered.set(name, { config, handler });
        },
    };
    registerTools(server as never, ctx, defs, registryDeps ?? deps());
    return registered;
}

describe("registerTools", () => {
    it("registers only the tools the user's roles allow", () => {
        const defs = [
            tool({ name: "get_game" }),
            tool({ name: "map_external_game", roles: [EUserRoles.ADMIN] }),
        ];
        expect([...register(defs, { userId: "u", roles: [] }).keys()]).toEqual([
            "get_game",
        ]);
        expect([
            ...register(defs, {
                userId: "u",
                roles: [EUserRoles.EDITOR],
            }).keys(),
        ]).toEqual(["get_game"]);
        expect([
            ...register(defs, {
                userId: "u",
                roles: [EUserRoles.ADMIN],
            }).keys(),
        ]).toEqual(["get_game", "map_external_game"]);
    });

    it("derives annotations from the kind and appends the write note", () => {
        const tools = register(
            [
                tool({ name: "get_game", description: "Reads." }),
                tool({
                    name: "create_post",
                    kind: "write",
                    description: "Writes.",
                }),
                tool({
                    name: "map_external_game",
                    kind: "destructive",
                    description: "Deletes.",
                }),
            ],
            { userId: "u", roles: [] },
        );
        expect(tools.get("get_game")!.config.annotations).toEqual({
            readOnlyHint: true,
        });
        expect(tools.get("get_game")!.config.description).toBe("Reads.");
        expect(tools.get("create_post")!.config.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: false,
        });
        expect(tools.get("create_post")!.config.description).toBe(
            `Writes.${WRITE_NOTE}`,
        );
        expect(tools.get("map_external_game")!.config.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: true,
        });
        expect(tools.get("map_external_game")!.config.description).toBe(
            `Deletes.${WRITE_NOTE}`,
        );
    });

    it("refuses writes for a restricted user without calling the handler", async () => {
        const write = jest.fn(async () => ok({}));
        const read = jest.fn(async () => ok({}));
        const registryDeps = deps();
        registryDeps.authService.getLockoutStates.mockResolvedValue(
            new Map([["u", { isSuspended: true, isBanned: false }]]),
        );
        const tools = register(
            [
                tool({ name: "create_post", kind: "write", handler: write }),
                tool({ name: "get_game", handler: read }),
            ],
            { userId: "u", roles: [] },
            registryDeps,
        );

        const blocked = await tools.get("create_post")!.handler({});
        expect(blocked.isError).toBe(true);
        expect(blocked.content[0]).toMatchObject({
            text: expect.stringContaining("restricted"),
        });
        expect(write).not.toHaveBeenCalled();

        expect(
            (await tools.get("get_game")!.handler({})).isError,
        ).toBeUndefined();
        expect(read).toHaveBeenCalled();
    });

    it("maps expected service errors to tool errors", async () => {
        const tools = register(
            [
                tool({
                    name: "get_game",
                    handler: jest.fn(async () => {
                        throw new EntityNotFoundError("Game", { id: 1 });
                    }),
                }),
                tool({
                    name: "list_collections",
                    handler: jest.fn(async () => {
                        throw new ForbiddenException("Collection is private");
                    }),
                }),
            ],
            { userId: "u", roles: [] },
        );
        expect(
            (await tools.get("get_game")!.handler({})).content[0],
        ).toMatchObject({
            text: "Not found.",
        });
        expect(
            (await tools.get("list_collections")!.handler({})).content[0],
        ).toMatchObject({ text: "Collection is private" });
    });

    it("rethrows unexpected errors", async () => {
        jest.spyOn(Logger.prototype, "error").mockImplementation(
            () => undefined,
        );
        const tools = register(
            [
                tool({
                    name: "get_game",
                    handler: jest.fn(async () => {
                        throw new HttpException("boom", 500);
                    }),
                }),
            ],
            { userId: "u", roles: [] },
        );
        await expect(tools.get("get_game")!.handler({})).rejects.toThrow(
            "boom",
        );
    });

    it("fails the 11th call in the window without invoking the handler", async () => {
        let hits = 0;
        const registryDeps = deps();
        registryDeps.throttlerStorage.increment.mockImplementation(async () => {
            hits += 1;
            return {
                totalHits: hits,
                timeToExpire: 60,
                isBlocked: hits > 10,
                timeToBlockExpire: 60,
            };
        });
        const handler = jest.fn(async () => ok({}));
        const tools = register(
            [
                tool({
                    name: "create_post",
                    kind: "write",
                    rateLimit: { limit: 10, ttlMs: 60_000 },
                    handler,
                }),
            ],
            { userId: "u", roles: [] },
            registryDeps,
        );

        for (let i = 0; i < 10; i++) {
            expect(
                (await tools.get("create_post")!.handler({})).isError,
            ).toBeUndefined();
        }
        const blocked = await tools.get("create_post")!.handler({});
        expect(blocked.isError).toBe(true);
        expect(blocked.content[0]).toMatchObject({
            text: expect.stringContaining("Rate limit exceeded"),
        });
        expect(handler).toHaveBeenCalledTimes(10);
        expect(registryDeps.throttlerStorage.increment).toHaveBeenCalledWith(
            "mcp:create_post:u",
            60_000,
            10,
            60_000,
            "mcp",
        );
    });

    it("records a staff write as applied with actor, client, target and redacted input", async () => {
        const registryDeps = deps();
        const tools = register(
            [
                tool({
                    name: "lock_out_user",
                    kind: "destructive",
                    roles: [EUserRoles.ADMIN],
                    target: (input) => input.user_id,
                    handler: jest.fn(async () => ok({ applied: true })),
                }),
            ],
            {
                userId: "admin",
                roles: [EUserRoles.ADMIN],
                clientId: "client-1",
            },
            registryDeps,
        );

        const result = await tools.get("lock_out_user")!.handler({
            user_id: "target-1",
            api_token: "secret-value",
            nested: { password: "p", keep: 1 },
        });

        expect(result.isError).toBeUndefined();
        const row = registryDeps.auditLog.insert.mock.calls[0][0];
        expect(row).toMatchObject({
            userId: "admin",
            clientId: "client-1",
            tool: "lock_out_user",
            target: "target-1",
            status: "pending",
        });
        expect(row.input).toEqual({
            user_id: "target-1",
            nested: { keep: 1 },
        });
        expect(registryDeps.auditLog.update).toHaveBeenCalledWith(
            { id: row.id },
            { status: "applied", error: null },
        );
    });

    it("records a handler error as failed", async () => {
        const registryDeps = deps();
        const tools = register(
            [
                tool({
                    name: "lock_out_user",
                    kind: "destructive",
                    roles: [EUserRoles.ADMIN],
                    handler: jest.fn(async () => fail("No such user.")),
                }),
            ],
            { userId: "admin", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        const result = await tools.get("lock_out_user")!.handler({});
        expect(result.isError).toBe(true);
        expect(registryDeps.auditLog.update).toHaveBeenCalledWith(
            { id: expect.any(String) },
            { status: "failed", error: "No such user." },
        );
    });

    it("records a lockout refusal as refused without calling the handler", async () => {
        const write = jest.fn(async () => ok({}));
        const registryDeps = deps();
        registryDeps.authService.getLockoutStates.mockResolvedValue(
            new Map([["admin", { isSuspended: true, isBanned: false }]]),
        );
        const tools = register(
            [
                tool({
                    name: "lock_out_user",
                    kind: "destructive",
                    roles: [EUserRoles.ADMIN],
                    handler: write,
                }),
            ],
            { userId: "admin", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        expect((await tools.get("lock_out_user")!.handler({})).isError).toBe(
            true,
        );
        expect(write).not.toHaveBeenCalled();
        expect(registryDeps.auditLog.update).toHaveBeenCalledWith(
            { id: expect.any(String) },
            { status: "refused", error: expect.stringContaining("restricted") },
        );
    });

    it("fails closed when the audit row cannot be inserted", async () => {
        jest.spyOn(Logger.prototype, "error").mockImplementation(
            () => undefined,
        );
        const handler = jest.fn(async () => ok({}));
        const registryDeps = deps();
        registryDeps.auditLog.insert.mockRejectedValue(new Error("db down"));
        const tools = register(
            [
                tool({
                    name: "lock_out_user",
                    kind: "destructive",
                    roles: [EUserRoles.ADMIN],
                    handler,
                }),
            ],
            { userId: "admin", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        const result = await tools.get("lock_out_user")!.handler({});
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringContaining("audit"),
        });
        expect(handler).not.toHaveBeenCalled();
    });

    it("truncates a 20 KB input to 8 KB of valid JSON", async () => {
        const registryDeps = deps();
        const tools = register(
            [
                tool({
                    name: "save_blog_translation",
                    kind: "write",
                    roles: [EUserRoles.ADMIN],
                    handler: jest.fn(async () => ok({})),
                }),
            ],
            { userId: "editor", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        await tools
            .get("save_blog_translation")!
            .handler({ content: "x".repeat(20 * 1024) });

        const input = registryDeps.auditLog.insert.mock.calls[0][0].input;
        const serialized = JSON.stringify(input);
        expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(8 * 1024);
        expect(() => JSON.parse(serialized)).not.toThrow();
        expect(input).toMatchObject({ truncated: true });
    });

    it("stores a base64 payload as its size and SHA-256 only", async () => {
        const registryDeps = deps();
        const bytes = Buffer.from("an image, in bytes");
        const payload = bytes.toString("base64");
        const tools = register(
            [
                tool({
                    name: "upload_blog_image",
                    kind: "write",
                    roles: [EUserRoles.ADMIN],
                    handler: jest.fn(async () => ok({})),
                }),
            ],
            { userId: "editor", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        await tools
            .get("upload_blog_image")!
            .handler({ data_base64: payload, description: "cover" });

        const input = registryDeps.auditLog.insert.mock.calls[0][0].input;
        expect(input).toEqual({
            data_base64: {
                bytes: bytes.length,
                sha256: createHash("sha256").update(bytes).digest("hex"),
            },
            description: "cover",
        });
        expect(JSON.stringify(input)).not.toContain(payload);
    });

    it("adds a confirm default and previews without calling the handler", async () => {
        const registryDeps = deps();
        const handler = jest.fn(async () => ok({ banned: true }));
        const preview = jest.fn(async () => ({
            user: "target-1",
            effect: "permanent ban",
        }));
        const tools = register(
            [
                tool({
                    name: "lock_out_user",
                    kind: "destructive",
                    roles: [EUserRoles.ADMIN],
                    input: { permanent: z.boolean().optional() },
                    confirm: (input) => input.permanent === true,
                    preview,
                    handler,
                }),
            ],
            { userId: "admin", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        const schema = tools.get("lock_out_user")!.config.inputSchema as {
            parse: (value: unknown) => unknown;
        };
        expect(schema.parse({ permanent: true })).toEqual({
            permanent: true,
            confirm: false,
        });

        const result = await tools.get("lock_out_user")!.handler({
            permanent: true,
        });
        expect(handler).not.toHaveBeenCalled();
        expect(preview).toHaveBeenCalledWith(
            expect.objectContaining({ userId: "admin" }),
            { permanent: true },
        );
        expect(
            JSON.parse(
                result.content[0]?.type === "text"
                    ? result.content[0].text
                    : "{}",
            ),
        ).toEqual({
            applied: false,
            preview: { user: "target-1", effect: "permanent ban" },
        });
        expect(registryDeps.auditLog.update).toHaveBeenCalledWith(
            { id: expect.any(String) },
            { status: "preview", error: null },
        );
    });

    it("runs the handler and audits applied when confirm is true", async () => {
        const registryDeps = deps();
        const handler = jest.fn(async () => ok({ banned: true }));
        const preview = jest.fn(async () => ({}));
        const tools = register(
            [
                tool({
                    name: "lock_out_user",
                    kind: "destructive",
                    roles: [EUserRoles.ADMIN],
                    confirm: (input) => input.permanent === true,
                    preview,
                    handler,
                }),
            ],
            { userId: "admin", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        const result = await tools.get("lock_out_user")!.handler({
            permanent: true,
            confirm: true,
        });
        expect(preview).not.toHaveBeenCalled();
        expect(handler).toHaveBeenCalledTimes(1);
        expect(result.isError).toBeUndefined();
        expect(registryDeps.auditLog.update).toHaveBeenCalledWith(
            { id: expect.any(String) },
            { status: "applied", error: null },
        );
    });

    it("awaits an async confirm and previews when it returns true", async () => {
        const registryDeps = deps();
        const handler = jest.fn(async () => ok({ banned: true }));
        const preview = jest.fn(async () => ({ effect: "permanent ban" }));
        const tools = register(
            [
                tool({
                    name: "lock_out_user",
                    kind: "destructive",
                    roles: [EUserRoles.ADMIN],
                    confirm: async () => true,
                    preview,
                    handler,
                }),
            ],
            { userId: "admin", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        const result = await tools.get("lock_out_user")!.handler({});
        expect(handler).not.toHaveBeenCalled();
        expect(preview).toHaveBeenCalledTimes(1);
        expect(result.isError).toBeUndefined();
        expect(result.structuredContent).toEqual({
            applied: false,
            preview: { effect: "permanent ban" },
        });
        expect(registryDeps.auditLog.update).toHaveBeenCalledWith(
            { id: expect.any(String) },
            { status: "preview", error: null },
        );
    });

    it("awaits an async confirm and runs the handler when it returns false", async () => {
        const registryDeps = deps();
        const handler = jest.fn(async () => ok({ banned: true }));
        const preview = jest.fn(async () => ({}));
        const tools = register(
            [
                tool({
                    name: "lock_out_user",
                    kind: "destructive",
                    roles: [EUserRoles.ADMIN],
                    confirm: async () => false,
                    preview,
                    handler,
                }),
            ],
            { userId: "admin", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        const result = await tools.get("lock_out_user")!.handler({});
        expect(preview).not.toHaveBeenCalled();
        expect(handler).toHaveBeenCalledTimes(1);
        expect(result.isError).toBeUndefined();
        expect(result.structuredContent).toEqual({ banned: true });
        expect(registryDeps.auditLog.update).toHaveBeenCalledWith(
            { id: expect.any(String) },
            { status: "applied", error: null },
        );
    });

    it("records an async confirm error as failed without calling the handler", async () => {
        const registryDeps = deps();
        const handler = jest.fn(async () => ok({}));
        const tools = register(
            [
                tool({
                    name: "lock_out_user",
                    kind: "destructive",
                    roles: [EUserRoles.ADMIN],
                    confirm: async () => {
                        throw new NotFoundException("No such user.");
                    },
                    handler,
                }),
            ],
            { userId: "admin", roles: [EUserRoles.ADMIN] },
            registryDeps,
        );

        const result = await tools.get("lock_out_user")!.handler({});
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({ text: "No such user." });
        expect(handler).not.toHaveBeenCalled();
        expect(registryDeps.auditLog.update).toHaveBeenCalledWith(
            { id: expect.any(String) },
            { status: "failed", error: "No such user." },
        );
    });

    it("refuses a write tool registered without deps", () => {
        const server = { registerTool: jest.fn() };
        expect(() =>
            registerTools(server as never, { userId: "u", roles: [] }, [
                tool({ name: "create_post", kind: "write" }),
            ]),
        ).toThrow("needs registry deps");
    });
});
