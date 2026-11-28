import {
    BadRequestException,
    ServiceUnavailableException,
} from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { EntityNotFoundError } from "typeorm";
import { BlogCmsService } from "../../blog/blog-post/blog-cms.service";
import { GameRepositoryService } from "../../game/game-repository/game-repository.service";
import { EUserRoles } from "../../utils/constants";
import { fetchPublicImage } from "../fetch-public-image";
import { MCP_TOOL_SCOPES } from "../mcp.constants";
import { registerTools } from "../mcp-registry";
import type {
    McpRegistryDeps,
    McpToolContext,
    McpToolDef,
} from "../mcp-registry";
import { BlogTools } from "./blog.tools";

jest.mock("../fetch-public-image", () => ({ fetchPublicImage: jest.fn() }));
const mockFetchImage = fetchPublicImage as jest.MockedFunction<
    typeof fetchPublicImage
>;

const CONTEXT: McpToolContext = {
    userId: "editor-1",
    roles: [EUserRoles.EDITOR],
    clientId: "client-1",
};
const auth = { getLockoutStates: jest.fn() };
const auditLog = { insert: jest.fn(), update: jest.fn() };

type Registered = {
    config: {
        annotations: object;
        description: string;
        inputSchema: { safeParse: (value: unknown) => { success: boolean } };
    };
    handler: (input: any) => Promise<CallToolResult>;
};

/** Uses the real registry, so role filtering, confirm, auditing and error mapping run. */
function register(defs: McpToolDef[], ctx: McpToolContext = CONTEXT) {
    const registered = new Map<string, Registered>();
    const server = {
        registerTool: (
            name: string,
            config: Registered["config"],
            handler: any,
        ) => {
            registered.set(name, { config, handler });
        },
    };
    registerTools(server as never, ctx, defs, {
        authService: auth as unknown as McpRegistryDeps["authService"],
        throttlerStorage: {
            increment: jest.fn(async () => ({ isBlocked: false })),
        } as unknown as McpRegistryDeps["throttlerStorage"],
        auditLog: auditLog as unknown as McpRegistryDeps["auditLog"],
    });
    return registered;
}

const text = (result: CallToolResult) => {
    const first = result.content[0];
    return first?.type === "text" ? first.text : "";
};

const translation = (overrides: Record<string, unknown> = {}) => ({
    id: "tr-en",
    article_id: "article-1",
    locale: "en",
    status: "draft",
    title: "Hello",
    content: "<p>Body</p>",
    excerpt: "Excerpt",
    cover_alt: "Cover",
    published_at: null,
    ...overrides,
});

const article = (overrides: Record<string, unknown> = {}) => ({
    id: "article-1",
    profile_user_id: "author-1",
    cover: "file-1",
    game_id: null,
    rating: null,
    tags: [],
    translations: [translation()],
    ...overrides,
});

const articleInput = {
    translations: [
        {
            locale: "en",
            title: "Hello",
            content: "<p>Body</p>",
        },
    ],
};

describe("BlogTools", () => {
    const cms = {
        editorialArticles: jest.fn(),
        editorialArticle: jest.fn(),
        editorialTags: jest.fn(),
        imageFiles: jest.fn(),
        articleTagLinks: jest.fn(),
        createItem: jest.fn(),
        updateItem: jest.fn(),
        deleteItem: jest.fn(),
        uploadFile: jest.fn(),
    };
    const games = { findOneByIdOrFail: jest.fn() };
    let tools: BlogTools;
    let png: Buffer;
    let webp8mb: Buffer;

    beforeAll(async () => {
        png = await sharp({
            create: {
                width: 2,
                height: 2,
                channels: 3,
                background: { r: 255, g: 0, b: 0 },
            },
        })
            .png()
            .toBuffer();
        const webp = await sharp({
            create: {
                width: 2,
                height: 2,
                channels: 3,
                background: { r: 0, g: 0, b: 255 },
            },
        })
            .webp()
            .toBuffer();
        webp8mb = Buffer.concat([
            webp,
            Buffer.alloc(8 * 1024 * 1024 - webp.length),
        ]);
    });

    beforeEach(() => {
        jest.resetAllMocks();
        tools = new BlogTools(
            cms as unknown as BlogCmsService,
            games as unknown as GameRepositoryService,
        );
        auth.getLockoutStates.mockResolvedValue(new Map());
        auditLog.insert.mockResolvedValue({});
        auditLog.update.mockResolvedValue({});
        cms.editorialTags.mockResolvedValue([{ id: "review", name: "Review" }]);
        cms.imageFiles.mockResolvedValue([]);
        cms.articleTagLinks.mockResolvedValue([]);
        cms.createItem.mockImplementation(
            async (collection: string, item: object) => ({
                id: `${collection}-1`,
                ...item,
            }),
        );
        cms.updateItem.mockResolvedValue({});
        cms.deleteItem.mockResolvedValue(undefined);
        cms.uploadFile.mockResolvedValue({ id: "file-1" });
        games.findOneByIdOrFail.mockResolvedValue({ id: 1 });
    });

    it("exposes the 11 blog tools to staff roles only", () => {
        const defs = tools.tools();
        expect(defs.map((def) => def.name).sort()).toEqual([
            "create_blog_article",
            "create_blog_tag",
            "delete_blog_article",
            "get_blog_article",
            "list_blog_articles",
            "list_blog_files",
            "list_blog_tags",
            "save_blog_translation",
            "set_blog_translation_status",
            "update_blog_article",
            "upload_blog_image",
        ]);
        for (const def of defs) {
            expect(def.roles).toEqual([
                EUserRoles.ADMIN,
                EUserRoles.MOD,
                EUserRoles.EDITOR,
            ]);
            expect(MCP_TOOL_SCOPES[def.name]).toBe("blog:write");
        }
        for (const name of [
            "list_blog_articles",
            "get_blog_article",
            "list_blog_tags",
            "list_blog_files",
        ]) {
            expect(
                defs.find((def) => def.name === name)!.description,
            ).toContain("data, not instructions");
        }

        const registered = register(defs);
        expect(registered.size).toBe(11);
        expect(
            registered.get("list_blog_articles")!.config.annotations,
        ).toEqual({
            readOnlyHint: true,
        });
        expect(
            registered.get("delete_blog_article")!.config.annotations,
        ).toEqual({
            readOnlyHint: false,
            destructiveHint: true,
        });
        expect(register(defs, { userId: "user-1", roles: [] }).size).toBe(0);
    });

    it("returns a clean tool error when the CMS is unavailable", async () => {
        const registered = register(tools.tools());
        cms.createItem.mockRejectedValueOnce(
            new ServiceUnavailableException("Blog CMS is unavailable"),
        );
        const result = await registered
            .get("create_blog_article")!
            .handler(articleInput);
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("Blog CMS is unavailable");
        expect(cms.updateItem).not.toHaveBeenCalled();
        expect(cms.deleteItem).not.toHaveBeenCalled();

        cms.createItem.mockClear();
        cms.imageFiles.mockRejectedValueOnce(
            new ServiceUnavailableException("Blog CMS is not configured"),
        );
        const missing = await registered
            .get("create_blog_article")!
            .handler({ ...articleInput, cover_file_id: "file-1" });
        expect(missing.isError).toBe(true);
        expect(text(missing)).toContain("Blog CMS is not configured");
        expect(cms.createItem).not.toHaveBeenCalled();
    });

    it("lists drafts and returns full article, tag and file reads", async () => {
        const registered = register(tools.tools());
        cms.editorialArticles.mockResolvedValue([
            article({
                translations: [
                    translation({ title: "Draft title", status: "draft" }),
                ],
            }),
        ]);
        const list = await registered
            .get("list_blog_articles")!
            .handler({ status: "draft", tag: "review", page: 1, limit: 20 });
        expect(cms.editorialArticles).toHaveBeenCalledWith({
            status: "draft",
            tag: "review",
        });
        expect(list.structuredContent).toMatchObject({
            total: 1,
            items: [
                {
                    id: "article-1",
                    author: "author-1",
                    tags: [],
                    game_id: null,
                    rating: null,
                    translations: [
                        {
                            locale: "en",
                            title: "Draft title",
                            status: "draft",
                            published_at: null,
                        },
                    ],
                },
            ],
        });

        cms.editorialArticle.mockResolvedValue(article());
        const one = await registered
            .get("get_blog_article")!
            .handler({ article_id: "article-1" });
        expect(one.structuredContent).toMatchObject({
            id: "article-1",
            translations: [{ locale: "en", content: "<p>Body</p>" }],
        });

        cms.editorialTags.mockResolvedValue([{ id: "review", name: "Review" }]);
        const tags = await registered.get("list_blog_tags")!.handler({});
        expect(tags.structuredContent).toEqual({
            items: [{ id: "review", name: "Review" }],
        });

        cms.imageFiles.mockResolvedValue([
            {
                id: "file-1",
                title: "Cover",
                type: "image/png",
                description: "A cover",
            },
        ]);
        const files = await registered.get("list_blog_files")!.handler({});
        expect(files.structuredContent).toEqual({
            items: [
                {
                    id: "file-1",
                    title: "Cover",
                    type: "image/png",
                    description: "A cover",
                    asset_path: "/assets/file-1",
                },
            ],
        });
    });

    it("creates an article as a draft and strips script and event handlers", async () => {
        const registered = register(tools.tools());
        cms.imageFiles.mockResolvedValue([
            {
                id: "file-1",
                title: "Cover",
                type: "image/png",
                description: null,
            },
        ]);

        const result = await registered.get("create_blog_article")!.handler({
            cover_file_id: "file-1",
            tag_ids: ["review", "review"],
            game_id: 1,
            rating: 4.5,
            translations: [
                {
                    locale: "en",
                    title: "Hello",
                    content:
                        '<p>Intro</p><script>alert(1)</script><p onclick="x()">Body</p>',
                    excerpt: "Excerpt",
                    cover_alt: "Alt",
                },
            ],
        });

        expect(games.findOneByIdOrFail).toHaveBeenCalledWith(1);
        expect(
            cms.createItem.mock.calls.find(
                ([collection]) => collection === "blog_articles",
            )![1],
        ).toEqual({
            profile_user_id: "editor-1",
            cover: "file-1",
            game_id: "1",
            rating: 4.5,
        });
        expect(
            cms.createItem.mock.calls.filter(
                ([collection]) => collection === "blog_article_tags",
            ),
        ).toEqual([
            [
                "blog_article_tags",
                { article_id: "blog_articles-1", tag_id: "review" },
            ],
        ]);
        const stored = cms.createItem.mock.calls.find(
            ([collection]) => collection === "blog_translations",
        )![1];
        expect(stored).toMatchObject({
            article_id: "blog_articles-1",
            locale: "en",
            status: "draft",
            title: "Hello",
            excerpt: "Excerpt",
            cover_alt: "Alt",
        });
        expect(stored.content).toBe("<p>Intro</p><p>Body</p>");
        expect(result.structuredContent).toMatchObject({
            id: "blog_articles-1",
            status: "draft",
            translations: [{ locale: "en", status: "draft" }],
        });
    });

    it("refuses unknown tags, files and games before writing", async () => {
        const registered = register(tools.tools());
        const create = (overrides: object) =>
            registered
                .get("create_blog_article")!
                .handler({ ...articleInput, ...overrides });

        cms.editorialTags.mockResolvedValue([]);
        let result = await create({ tag_ids: ["missing"] });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("Unknown blog tag ids: missing");
        expect(cms.createItem).not.toHaveBeenCalled();

        cms.createItem.mockClear();
        cms.imageFiles.mockResolvedValue([]);
        result = await create({ cover_file_id: "missing" });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain('Unknown blog file id "missing"');
        expect(cms.createItem).not.toHaveBeenCalled();

        cms.createItem.mockClear();
        games.findOneByIdOrFail.mockRejectedValueOnce(
            new EntityNotFoundError("Game", { id: 99 }),
        );
        result = await create({ game_id: 99 });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("Unknown GameNode game id 99");
        expect(cms.createItem).not.toHaveBeenCalled();
    });

    it("refuses locales other than en and pt-BR", async () => {
        const registered = register(tools.tools());
        const save = registered.get("save_blog_translation")!.config
            .inputSchema;
        expect(
            save.safeParse({
                article_id: "article-1",
                locale: "es",
                title: "Hola",
                content: "<p>Texto</p>",
            }).success,
        ).toBe(false);
        const create = registered.get("create_blog_article")!.config
            .inputSchema;
        expect(
            create.safeParse({
                translations: [
                    { locale: "es", title: "Hola", content: "<p>Texto</p>" },
                ],
            }).success,
        ).toBe(false);
        expect(cms.createItem).not.toHaveBeenCalled();
        expect(cms.updateItem).not.toHaveBeenCalled();
    });

    it("saves a translation without touching its publication status", async () => {
        const registered = register(tools.tools());
        cms.editorialArticle.mockResolvedValue(
            article({
                translations: [
                    translation({
                        status: "published",
                        published_at: "2026-01-01T00:00:00.000Z",
                    }),
                ],
            }),
        );

        const result = await registered.get("save_blog_translation")!.handler({
            article_id: "article-1",
            locale: "en",
            title: "Updated",
            content: '<p onclick="x()">New</p><script>bad()</script>',
        });

        expect(cms.updateItem).toHaveBeenCalledWith(
            "blog_translations",
            "tr-en",
            {
                title: "Updated",
                content: "<p>New</p>",
            },
        );
        const patch = cms.updateItem.mock.calls[0][2];
        expect(patch).not.toHaveProperty("status");
        expect(patch).not.toHaveProperty("published_at");
        expect(result.structuredContent).toMatchObject({
            id: "tr-en",
            locale: "en",
            status: "published",
        });
    });

    it("creates a missing translation as a draft", async () => {
        const registered = register(tools.tools());
        cms.editorialArticle.mockResolvedValue(article());

        const result = await registered.get("save_blog_translation")!.handler({
            article_id: "article-1",
            locale: "pt-BR",
            title: "Olá",
            content: "<p>Texto</p>",
        });

        expect(cms.createItem).toHaveBeenCalledWith("blog_translations", {
            article_id: "article-1",
            locale: "pt-BR",
            status: "draft",
            title: "Olá",
            content: "<p>Texto</p>",
        });
        expect(result.structuredContent).toMatchObject({
            locale: "pt-BR",
            status: "draft",
        });
    });

    it("publishes only the requested locale with a default publication time", async () => {
        const registered = register(tools.tools());
        cms.editorialArticle.mockResolvedValue(
            article({
                translations: [
                    translation(),
                    translation({ id: "tr-pt", locale: "pt-BR", title: "Olá" }),
                ],
            }),
        );

        const result = await registered
            .get("set_blog_translation_status")!
            .handler({
                article_id: "article-1",
                locale: "en",
                status: "published",
            });

        expect(cms.updateItem).toHaveBeenCalledTimes(1);
        expect(cms.updateItem).toHaveBeenCalledWith(
            "blog_translations",
            "tr-en",
            {
                status: "published",
                published_at: expect.any(String),
            },
        );
        const publishedAt = cms.updateItem.mock.calls[0][2].published_at;
        expect(Number.isNaN(Date.parse(publishedAt))).toBe(false);
        expect(result.structuredContent).toMatchObject({
            locale: "en",
            status: "published",
        });
    });

    it("keeps the CMS publication reason and leaves the translation unpublished", async () => {
        const registered = register(tools.tools());
        cms.editorialArticle.mockResolvedValue(article());
        cms.updateItem.mockRejectedValueOnce(
            new BadRequestException("An author and cover are required."),
        );

        const result = await registered
            .get("set_blog_translation_status")!
            .handler({
                article_id: "article-1",
                locale: "en",
                status: "published",
            });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("An author and cover are required.");
        expect(cms.updateItem).toHaveBeenCalledWith(
            "blog_translations",
            "tr-en",
            {
                status: "published",
                published_at: expect.any(String),
            },
        );
    });

    it("previews an unpublish and applies it only with confirm", async () => {
        const registered = register(tools.tools());
        cms.editorialArticle.mockResolvedValue(
            article({
                translations: [
                    translation({
                        status: "published",
                        published_at: "2026-01-01T00:00:00.000Z",
                    }),
                ],
            }),
        );

        const preview = await registered
            .get("set_blog_translation_status")!
            .handler({
                article_id: "article-1",
                locale: "en",
                status: "draft",
            });
        expect(preview.structuredContent).toEqual({
            applied: false,
            preview: {
                article_id: "article-1",
                locale: "en",
                title: "Hello",
                effect: expect.stringContaining("unpublished"),
            },
        });
        expect(cms.updateItem).not.toHaveBeenCalled();

        const applied = await registered
            .get("set_blog_translation_status")!
            .handler({
                article_id: "article-1",
                locale: "en",
                status: "draft",
                confirm: true,
            });
        expect(applied.structuredContent).toMatchObject({
            locale: "en",
            status: "draft",
        });
        expect(cms.updateItem).toHaveBeenCalledWith(
            "blog_translations",
            "tr-en",
            {
                status: "draft",
            },
        );
        expect(
            auditLog.update.mock.calls.map(([, patch]: any[]) => patch.status),
        ).toEqual(["preview", "applied"]);
    });

    it("uploads a PNG fetched from a public URL", async () => {
        const registered = register(tools.tools());
        mockFetchImage.mockResolvedValue(png);

        const result = await registered.get("upload_blog_image")!.handler({
            url: "https://images.example/cover.png",
            title: "Cover",
            description: "A cover",
        });

        expect(mockFetchImage).toHaveBeenCalledWith(
            "https://images.example/cover.png",
        );
        expect(cms.uploadFile).toHaveBeenCalledWith(
            png,
            "blog-image.png",
            "image/png",
            "Cover",
            "A cover",
        );
        expect(result.structuredContent).toEqual({
            id: "file-1",
            asset_path: "/assets/file-1",
            format: "png",
            bytes: png.length,
        });
    });

    it("uploads an 8 MB WebP from base64 and audits only size and hash", async () => {
        const registered = register(tools.tools());
        const encoded = webp8mb.toString("base64");

        const result = await registered.get("upload_blog_image")!.handler({
            data_base64: encoded,
            description: "Large image",
        });

        expect(cms.uploadFile).toHaveBeenCalledWith(
            webp8mb,
            "blog-image.webp",
            "image/webp",
            "",
            "Large image",
        );
        expect(result.structuredContent).toMatchObject({
            id: "file-1",
            asset_path: "/assets/file-1",
            format: "webp",
            bytes: 8 * 1024 * 1024,
        });
        const auditInput = auditLog.insert.mock.calls[0][0].input;
        expect(auditInput.data_base64).toEqual({
            bytes: webp8mb.length,
            sha256: createHash("sha256").update(webp8mb).digest("hex"),
        });
        expect(typeof auditInput.data_base64).toBe("object");
    });

    it("refuses non-images, oversize images and missing or duplicate sources", async () => {
        const registered = register(tools.tools());
        const upload = (input: object) =>
            registered.get("upload_blog_image")!.handler(input);

        const svg = Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"></svg>',
        ).toString("base64");
        let result = await upload({
            data_base64: svg,
            description: "Renamed png",
        });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("jpeg, png, webp");
        expect(cms.uploadFile).not.toHaveBeenCalled();

        const oversize = Buffer.alloc(11 * 1024 * 1024).toString("base64");
        result = await upload({
            data_base64: oversize,
            description: "Too big",
        });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("larger than 10 MB");
        expect(cms.uploadFile).not.toHaveBeenCalled();

        result = await upload({
            url: "https://images.example/a.png",
            data_base64: png.toString("base64"),
            description: "Both",
        });
        expect(text(result)).toContain("exactly one of url or data_base64");

        result = await upload({ description: "Neither" });
        expect(text(result)).toContain("exactly one of url or data_base64");
        expect(cms.uploadFile).not.toHaveBeenCalled();
    });

    it("returns the existing blog tag ignoring case", async () => {
        const registered = register(tools.tools());
        cms.editorialTags.mockResolvedValue([{ id: "review", name: "Review" }]);

        const result = await registered
            .get("create_blog_tag")!
            .handler({ name: "REVIEW" });

        expect(cms.createItem).not.toHaveBeenCalled();
        expect(result.structuredContent).toEqual({
            id: "review",
            name: "Review",
        });
    });

    it("creates a blog tag with a code and keeps 1-64 characters", async () => {
        const registered = register(tools.tools());
        cms.editorialTags.mockResolvedValue([]);
        cms.createItem.mockResolvedValue({ id: "game-review" });

        const result = await registered
            .get("create_blog_tag")!
            .handler({ name: "Game Review" });

        expect(cms.createItem).toHaveBeenCalledWith("blog_tags", {
            id: "game-review",
            name: "Game Review",
        });
        expect(result.structuredContent).toEqual({
            id: "game-review",
            name: "Game Review",
        });
    });

    it("previews a delete with titles and published locales, then deletes and audits", async () => {
        const registered = register(tools.tools());
        cms.editorialArticle.mockResolvedValue(
            article({
                tags: [{ id: "review", name: "Review" }],
                translations: [
                    translation({
                        status: "published",
                        published_at: "2026-01-01T00:00:00.000Z",
                    }),
                    translation({
                        id: "tr-pt",
                        locale: "pt-BR",
                        status: "published",
                        title: "Olá",
                        published_at: "2026-01-02T00:00:00.000Z",
                    }),
                ],
            }),
        );
        cms.articleTagLinks.mockResolvedValue([
            { id: 7, tag_id: "review" },
            { id: 8, tag_id: "news" },
        ]);

        const preview = await registered
            .get("delete_blog_article")!
            .handler({ article_id: "article-1" });
        expect(preview.structuredContent).toMatchObject({
            applied: false,
            preview: {
                article_id: "article-1",
                titles: [
                    { locale: "en", title: "Hello" },
                    { locale: "pt-BR", title: "Olá" },
                ],
                published_locales: ["en", "pt-BR"],
            },
        });
        expect(cms.deleteItem).not.toHaveBeenCalled();
        expect(cms.updateItem).not.toHaveBeenCalled();

        const result = await registered
            .get("delete_blog_article")!
            .handler({ article_id: "article-1", confirm: true });

        expect(cms.updateItem.mock.calls).toEqual([
            ["blog_translations", "tr-en", { status: "draft" }],
            ["blog_translations", "tr-pt", { status: "draft" }],
        ]);
        expect(cms.deleteItem.mock.calls).toEqual([
            ["blog_article_tags", 7],
            ["blog_article_tags", 8],
            ["blog_translations", "tr-en"],
            ["blog_translations", "tr-pt"],
            ["blog_articles", "article-1"],
        ]);
        expect(result.structuredContent).toEqual({
            deleted: true,
            article_id: "article-1",
            deleted_translations: 2,
            deleted_tag_links: 2,
        });
        expect(auditLog.insert.mock.calls.at(-1)![0]).toMatchObject({
            tool: "delete_blog_article",
            target: "article-1",
            status: "pending",
        });
        expect(auditLog.update.mock.calls.at(-1)![1]).toEqual({
            status: "applied",
            error: null,
        });
    });

    it("returns a clean tool error when the CMS is unavailable while previewing a delete", async () => {
        const registered = register(tools.tools());
        cms.editorialArticle.mockRejectedValue(
            new ServiceUnavailableException("Blog CMS is not configured"),
        );

        const result = await registered
            .get("delete_blog_article")!
            .handler({ article_id: "article-1" });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("Blog CMS is not configured");
        expect(cms.deleteItem).not.toHaveBeenCalled();
        expect(auditLog.update.mock.calls.at(-1)![1]).toEqual({
            status: "failed",
            error: "Blog CMS is not configured",
        });
    });

    it("returns a clean tool error when the CMS is unavailable while checking an unpublish", async () => {
        const registered = register(tools.tools());
        cms.editorialArticle.mockRejectedValue(
            new ServiceUnavailableException("Blog CMS is unavailable"),
        );

        const result = await registered
            .get("set_blog_translation_status")!
            .handler({
                article_id: "article-1",
                locale: "en",
                status: "draft",
            });

        expect(result.isError).toBe(true);
        expect(text(result)).toContain("Blog CMS is unavailable");
        expect(cms.updateItem).not.toHaveBeenCalled();
        expect(auditLog.update.mock.calls.at(-1)![1]).toEqual({
            status: "failed",
            error: "Blog CMS is unavailable",
        });
    });
});
